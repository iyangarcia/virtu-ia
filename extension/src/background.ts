import { isImportant, seenAll } from "../../shared/digest.ts";
import { isWarming, warmTextCache } from "../../shared/mcp/extract.ts";
import { LATEST_RELEASE_API } from "../../shared/release.ts";
import { isUpload, type Resource, type Snapshot, UPLOAD_SECTION } from "../../shared/types.ts";
import { changeLink, connectorUrl, initAgent, startAgent } from "./agent/index.ts";
import { AGENT_KEYS } from "./agent/state.ts";
import { type BridgeDeps, DEV_BRIDGE_KEY, devBridgeOn, sendToBridge } from "./bridge.ts";
import { campusTabOrder } from "./campus-tabs.ts";
import { knownFiles } from "./download.ts";
import { STORE_BUILD } from "./flavor.ts";
import { DEFAULT_SETTINGS, getSettings, type Message, type Reply, type Settings, settingsFrom, type SyncState, TOO_BIG_KEY, type TooBigNotice } from "./messages.ts";
import { idbStore } from "./store/idb.ts";
import { fullReadDue, LAST_READ_KEY, type LastRead } from "./sync-mode.ts";
import { badge, SYNC_ERRORS } from "./ui/status.ts";
import { shouldCheck, UPDATE_KEYS, updateFromRelease } from "./ui/update.ts";

const CAMPUS_TAB_PATTERNS = ["https://*.campusvirtual.uniovi.es/*", "https://campusvirtual.uniovi.es/*"];

async function setState(patch: Partial<SyncState>) {
  const { syncState } = await chrome.storage.local.get("syncState");
  const next = { ...(syncState as SyncState | undefined), ...patch } as SyncState;
  await chrome.storage.local.set({ syncState: next });
  // A sync starts (from the panel, the campus page or the 6-hour timer): a too-large notice the
  // student has already seen goes away; files found from now on start a new one.
  if (next.running && !(syncState as SyncState | undefined)?.running) await changeNotice((n) => (n?.seen ? null : undefined));
  await refreshBadge();
}

/** The icon's badge from the sync state and the too-large notice (ui/status.ts badge). */
async function refreshBadge() {
  const got = await chrome.storage.local.get(["syncState", TOO_BIG_KEY]);
  const b = badge(got.syncState as SyncState | undefined, got[TOO_BIG_KEY] as TooBigNotice | undefined);
  await chrome.action.setBadgeText({ text: b.text });
  await chrome.action.setBadgeBackgroundColor({ color: b.color });
  await chrome.action.setBadgeTextColor({ color: b.textColor });
}

// ---------------------------------------------------------------- too-large notice (SPEC 4.4)

// Changes to the notice run one after another, so two files found together are both kept.
let noticeQueue: Promise<unknown> = Promise.resolve();
function changeNotice(change: (n: TooBigNotice | undefined) => TooBigNotice | null | undefined): Promise<void> {
  const run = noticeQueue.then(async () => {
    const got = await chrome.storage.local.get(TOO_BIG_KEY);
    const next = change(got[TOO_BIG_KEY] as TooBigNotice | undefined);
    if (next === undefined) return;
    if (next === null) await chrome.storage.local.remove(TOO_BIG_KEY);
    else await chrome.storage.local.set({ [TOO_BIG_KEY]: next });
    await refreshBadge();
  });
  noticeQueue = run.catch(() => undefined);
  return run;
}

/** A campus file was over the limit: add it (a notice already seen starts a new list) and light the red dot. */
function addTooBig(name: string, limitMB: number): Promise<void> {
  return changeNotice((n) => {
    const names = n && !n.seen && n.limitMB === limitMB ? n.names : [];
    return { names: names.includes(name) ? names : [...names, name], limitMB, seen: false };
  });
}

const CUT_SHORT_TEXT = "La sincronización no se terminó porque se cerró el campus. Se completará la próxima vez que lo abras.";

/**
 * The sync runs inside the campus tab: when that tab closes or reloads (or Chrome closes) its end
 * message never arrives and `running` would stay true forever, blocking every later sync.
 * Without `tabId`, any running sync counts as cut short (browser start).
 */
async function markCutShort(tabId?: number) {
  const { syncState } = await chrome.storage.local.get("syncState");
  const state = syncState as SyncState | undefined;
  if (!state?.running || (tabId !== undefined && state.tabId !== tabId)) return;
  await setState({ running: false, error: true, text: CUT_SHORT_TEXT });
}

chrome.tabs.onRemoved.addListener((tabId) => void markCutShort(tabId));

// Dev bridge (bridge.ts): off unless chrome.storage.local.devBridge === true.
const bridgeDeps: BridgeDeps = {
  isOn: async () => devBridgeOn(await chrome.storage.local.get(DEV_BRIDGE_KEY)),
  fetch: (input, init) => fetch(input, init),
};

// ---------------------------------------------------------------- snapshot handling

/**
 * Stores the snapshot locally (chrome.storage for the panel, IndexedDB for the AI), notifies about
 * new posts, then, for developers who switched it on, delivers it to the local dev bridge.
 */
// Storing a sync and deleting the grades take turns, so neither writes back an older copy over the other.
let snapshotTurn: Promise<unknown> = Promise.resolve();
function inTurn(job: () => Promise<void>): Promise<void> {
  const run = snapshotTurn.then(job, job);
  snapshotTurn = run.catch(() => undefined);
  return run;
}

const onSnapshot = (collected: Snapshot) => inTurn(() => storeSnapshot(collected));

async function storeSnapshot(collected: Snapshot) {
  // Grades switched off while this sync was running: they are not stored (SPEC 4.3).
  const snapshot = (await getSettings()).syncGrades ? collected : withoutGrades(collected);
  await idbStore.saveSnapshot(snapshot);
  const { snapshot: prev, seen } = (await chrome.storage.local.get(["snapshot", "seen"])) as { snapshot?: Snapshot; seen?: unknown };
  await chrome.storage.local.set({
    snapshot,
    ...((await bridgeDeps.isOn()) ? { pendingBridge: true } : {}),
    // First sync ever: treat everything as seen, otherwise the panel opens with 300 "new" items.
    ...(seen ? {} : { seen: seenAll(snapshot) }),
  });
  if (prev) await notifyNewPosts(prev, snapshot);
  await flushBridge();
}

function withoutGrades(s: Snapshot): Snapshot {
  const { grades: _, ...rest } = s;
  return rest;
}

/** «Dejar que mi IA vea mis notas» is off: the grades already stored go now, not at the next sync (SPEC 4.3). */
async function dropGrades() {
  const saved = await idbStore.snapshot(); // the copy the AI reads
  if (saved?.grades) await idbStore.saveSnapshot(withoutGrades(saved));
  const { snapshot } = (await chrome.storage.local.get("snapshot")) as { snapshot?: Snapshot }; // the panel's copy
  if (!snapshot?.grades) return;
  await chrome.storage.local.set({ snapshot: withoutGrades(snapshot), ...((await bridgeDeps.isOn()) ? { pendingBridge: true } : {}) });
  await flushBridge();
}

async function flushBridge() {
  const { pendingBridge, snapshot } = (await chrome.storage.local.get(["pendingBridge", "snapshot"])) as {
    pendingBridge?: boolean;
    snapshot?: Snapshot;
  };
  if (!pendingBridge || !snapshot) return;
  try {
    const body = JSON.stringify(snapshot);
    if (await sendToBridge(bridgeDeps, "/api/snapshot", { method: "POST", headers: { "Content-Type": "application/json" }, body })) {
      await chrome.storage.local.set({ pendingBridge: false });
    }
  } catch {
    // Dev server not running; retried by the alarm.
  }
}

async function notifyNewPosts(prev: Snapshot, next: Snapshot) {
  if (!(await getSettings()).notify) return;
  const known = new Set(prev.posts.map((p) => p.id));
  const fresh = next.posts.filter((p) => !known.has(p.id)).sort((a, b) => b.created - a.created);
  if (!fresh.length) return;
  const course = (id: number) => next.courses.find((c) => c.id === id)?.fullname ?? "";

  const important = fresh.filter(isImportant);
  for (const p of important.slice(0, 3)) {
    chrome.notifications.create(`post:${p.id}`, {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: p.subject || "Nuevo aviso",
      message: p.message.replace(/\s+/g, " ").slice(0, 200),
      contextMessage: course(p.courseId),
      priority: 2,
      requireInteraction: true,
    });
  }
  const rest = fresh.length - Math.min(important.length, 3);
  if (rest > 0) {
    const others = fresh.filter((p) => !important.slice(0, 3).includes(p));
    chrome.notifications.create("posts:new", {
      type: "basic",
      iconUrl: "icons/icon128.png",
      title: `${rest} ${rest === 1 ? "mensaje nuevo" : "mensajes nuevos"} en VirtuIA`,
      message: others.slice(0, 3).map((p) => `• ${p.subject}`).join("\n"),
    });
  }
}

// ---------------------------------------------------------------- update notice

const UPDATE_ALARM = "update-check";

/**
 * The unpacked extension can't auto-update: at most once a day, ask GitHub for the latest release
 * and store `update` when it is newer than this version (removed when it isn't). Failures are silent.
 * `force` (dev/test, via devLatestReleaseApi) skips the daily throttle. Never in the store build:
 * the Chrome Web Store updates it.
 */
async function checkForUpdate(force = false) {
  if (STORE_BUILD) return;
  const got = await chrome.storage.local.get([UPDATE_KEYS.checkedAt, UPDATE_KEYS.devApi]);
  const now = Date.now();
  if (!force && !shouldCheck(got[UPDATE_KEYS.checkedAt], now)) return;
  await chrome.storage.local.set({ [UPDATE_KEYS.checkedAt]: now });
  const dev = got[UPDATE_KEYS.devApi];
  const api = typeof dev === "string" && /^https?:\/\//.test(dev) ? dev : LATEST_RELEASE_API;
  try {
    const res = await fetch(api, { headers: { Accept: "application/vnd.github+json" }, cache: "no-store" });
    if (!res.ok) return;
    const update = updateFromRelease(await res.json(), chrome.runtime.getManifest().version);
    if (update) await chrome.storage.local.set({ [UPDATE_KEYS.update]: update });
    else await chrome.storage.local.remove(UPDATE_KEYS.update);
  } catch {
    // Offline or GitHub unreachable: try again tomorrow.
  }
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  // A new «Tamaño máximo de archivo»: the notice is out of date; the next sync tries those files again.
  if (changes.settings) {
    // Settings never saved yet mean the default limit, so saving another option first changes nothing here.
    const before = (changes.settings.oldValue as Partial<Settings> | undefined)?.maxFileMB ?? DEFAULT_SETTINGS.maxFileMB;
    const after = (changes.settings.newValue as Partial<Settings> | undefined)?.maxFileMB ?? DEFAULT_SETTINGS.maxFileMB;
    if (before !== after) void changeNotice((n) => (n ? null : undefined));
    if (!settingsFrom(changes.settings.newValue).syncGrades) void inTurn(dropGrades);
  }
  if (UPDATE_KEYS.devApi in changes && changes[UPDATE_KEYS.devApi]!.newValue) void checkForUpdate(true);
  if (DEV_BRIDGE_KEY in changes) {
    void ensureAlarms();
    // Switched on: deliver the snapshot already stored. (Files reach the bridge as they are downloaded.)
    if (changes[DEV_BRIDGE_KEY]!.newValue === true) void chrome.storage.local.set({ pendingBridge: true }).then(flushBridge);
  }
});

chrome.notifications.onClicked.addListener(async (id) => {
  const { snapshot } = (await chrome.storage.local.get("snapshot")) as { snapshot?: Snapshot };
  if (!snapshot) return;
  const postId = /^post:(\d+)$/.exec(id)?.[1];
  const url = postId ? snapshot.posts.find((p) => p.id === Number(postId))?.url : `${snapshot.siteUrl}/my/`;
  if (url) await chrome.tabs.create({ url });
  chrome.notifications.clear(id);
});

// ---------------------------------------------------------------- file ingest

/** Stores one downloaded file in IndexedDB, then, if the developer switched it on, copies it to the dev bridge. */
async function ingestFile(resource: Resource, filename: string, contentType: string, bytes: Uint8Array, source: { fileUrl?: string; etag?: string } = {}) {
  let course = UPLOAD_SECTION; // the student's own files ("Mis apuntes" → «Añadir archivo») belong to no course
  if (!isUpload(resource)) {
    const snapshot = (await idbStore.snapshot()) ?? ((await chrome.storage.local.get("snapshot")).snapshot as Snapshot | undefined);
    course = snapshot?.courses.find((c) => c.id === resource.courseId)?.shortname ?? String(resource.courseId);
  }
  await idbStore.putFile({ ...resource, filename }, course, contentType, bytes, source);
  scheduleWarm();
  // Developers with `npm run serve` running also get the file on disk. Never required.
  await sendToBridge(bridgeDeps, `/api/files?key=${encodeURIComponent(resource.key)}`, {
    method: "PUT",
    headers: { "Content-Type": contentType, "X-Resource": encodeURIComponent(JSON.stringify({ ...resource, filename })) },
    body: bytes as Uint8Array<ArrayBuffer>,
  }).catch(() => undefined);
}

let warmTimer: ReturnType<typeof setTimeout> | undefined;

/** Extracts text of newly stored files a few seconds after the last upload, one at a time. */
function scheduleWarm(delayMs = 3000) {
  clearTimeout(warmTimer);
  warmTimer = setTimeout(() => void warmAll(), delayMs);
}

async function warmAll() {
  // A run already in progress only knows the files it started with: wait for it, then go again.
  if (isWarming(idbStore)) await warmTextCache(idbStore, []);
  await warmTextCache(idbStore, Object.values(await idbStore.index()));
}

// ---------------------------------------------------------------- sync triggering

/**
 * Tabs opened before the extension was installed/updated have no content script, and
 * sendMessage fails with "Receiving end does not exist". Inject it then and retry once.
 */
async function sendRunSync(tabId: number, auto: boolean): Promise<Reply | undefined> {
  const msg = { type: "run-sync", auto } satisfies Message;
  try {
    return (await chrome.tabs.sendMessage(tabId, msg)) as Reply | undefined;
  } catch {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    return (await chrome.tabs.sendMessage(tabId, msg)) as Reply | undefined;
  }
}

/** `auto`: the automatic sync (it does the full read every 3 days); «Actualizar ahora» does the short one (SPEC 3.1). */
async function triggerSync(tabId?: number, auto = false): Promise<void> {
  const tabs = tabId !== undefined ? [{ id: tabId }] : await campusTabs();
  if (!tabs.length) throw new Error(SYNC_ERRORS.noCampus);
  let error: string = SYNC_ERRORS.tab;
  for (const tab of tabs) {
    const reply = await sendRunSync(tab.id, auto).catch((e: unknown) => {
      console.warn("[uniovi] run-sync", e);
      return undefined;
    });
    if (reply?.ok) {
      await setState({ running: true, text: "Empezando…", error: false, tabId: tab.id });
      return;
    }
    // The campus tab's own reasons are plain Spanish (content.ts). Already updating: stop. Not logged in there
    // (the login page, an old tab): another campus tab may be.
    if (reply && !reply.ok) {
      if (reply.error === SYNC_ERRORS.running) throw new Error(reply.error);
      error = reply.error;
    }
  }
  throw new Error(error);
}

/** Campus pages (files opened from the campus left out), the one the student is looking at first. */
async function campusTabs() {
  const [tabs, [active]] = await Promise.all([
    chrome.tabs.query({ url: CAMPUS_TAB_PATTERNS }),
    chrome.tabs.query({ active: true, lastFocusedWindow: true }),
  ]);
  return campusTabOrder(tabs, active?.id);
}

/**
 * The automatic sync runs 6 hours after the last one, or as soon as the full read is due (SPEC 3.1): a student who
 * always presses «Actualizar ahora», which only does the short read, still gets everything read again every 3 days.
 */
async function autoSyncDue(state: SyncState | undefined, settings: Settings): Promise<boolean> {
  if (!state?.lastSync || Date.now() - state.lastSync > settings.autoSyncHours * 3600_000) return true;
  const { [LAST_READ_KEY]: lastRead } = (await chrome.storage.local.get(LAST_READ_KEY)) as { [LAST_READ_KEY]?: LastRead };
  return fullReadDue(lastRead, chrome.runtime.getManifest().version);
}

/** Sent by one of the extension's own pages (not a content script in a campus tab). */
const fromExtensionPage = (sender: chrome.runtime.MessageSender) => sender.id === chrome.runtime.id && !!sender.url?.startsWith(chrome.runtime.getURL(""));

async function handle(msg: Message, sender: chrome.runtime.MessageSender): Promise<unknown> {
  switch (msg.type) {
    case "connector-url":
    case "change-link":
      if (!fromExtensionPage(sender)) throw new Error("No permitido");
      return msg.type === "change-link" ? changeLink() : connectorUrl();
    case "snapshot-collected":
      await onSnapshot(msg.snapshot);
      return null;

    case "upload-file":
      // The student's own files come only from the extension's pages (the side panel's «Mis apuntes»), never from a campus tab.
      {
        const upload = isUpload(msg.resource);
        if (upload !== msg.resource.key.startsWith("upload:") || (upload && !fromExtensionPage(sender))) throw new Error("No permitido");
      }
      await ingestFile(msg.resource, msg.filename, msg.contentType, Uint8Array.from(atob(msg.base64), (c) => c.charCodeAt(0)), {
        ...(msg.fileUrl ? { fileUrl: msg.fileUrl } : {}),
        ...(msg.etag ? { etag: msg.etag } : {}),
      });
      return null;

    case "file-checked":
      // Only campus files are checked; the student's own files never come from the campus.
      if (msg.key.startsWith("upload:")) throw new Error("No permitido");
      await idbStore.recordCheck(msg.key, msg);
      return null;

    case "upload-text": {
      // Every sync reads every activity again: store only what changed, so the text cache stays warm.
      const bytes = new TextEncoder().encode(msg.text);
      if (await idbStore.sameBytes(msg.resource.key, bytes)) return false;
      await ingestFile(msg.resource, msg.resource.filename, "text/plain", bytes);
      return true;
    }

    case "delete-upload":
      // Only the student's own files: a campus file would just come back with the next sync.
      if (!msg.key.startsWith("upload:") || !fromExtensionPage(sender)) throw new Error("Solo se pueden borrar los archivos que añadiste tú");
      await idbStore.deleteFile(msg.key);
      return null;

    case "known-files": {
      // Skipped files (unreadable, too large) count as known, so the content script doesn't fetch them
      // again; too large ones only until the limit goes up.
      const maxBytes = (await getSettings()).maxFileMB * 1024 * 1024;
      return knownFiles(await idbStore.knownFiles(), await idbStore.skippedFiles(), await idbStore.tooBigFiles(), maxBytes);
    }

    case "skip-file": {
      if (msg.reason !== "size") {
        await idbStore.markSkipped(msg.resource);
        return null;
      }
      const { maxFileMB } = await getSettings();
      await idbStore.markTooBig(msg.resource, maxFileMB * 1024 * 1024);
      await addTooBig(msg.resource.filename ?? msg.resource.name, maxFileMB);
      return null;
    }

    case "too-big-seen":
      if (!fromExtensionPage(sender)) throw new Error("No permitido");
      await changeNotice((n) => (n && !n.seen ? { ...n, seen: true } : undefined));
      return null;

    case "start-sync":
      await triggerSync();
      return null;

    case "progress":
      await setState({
        running: msg.running,
        text: msg.text,
        error: msg.error ?? false,
        ...(!msg.running && !msg.error ? { lastSync: Date.now() } : {}),
        // Also covers syncs started from the campus panel's button, which skip triggerSync.
        ...(sender.tab?.id !== undefined ? { tabId: sender.tab.id } : {}),
      });
      return null;

    case "page-ready": {
      // A new page in the tab that was syncing: that sync died with the old page.
      if (sender.tab?.id !== undefined) await markCutShort(sender.tab.id);
      const settings = await getSettings();
      const { syncState } = await chrome.storage.local.get("syncState");
      const state = syncState as SyncState | undefined;
      if (settings.autoSync && (await autoSyncDue(state, settings)) && !state?.running && sender.tab?.id !== undefined) {
        await triggerSync(sender.tab.id, true).catch((e) => console.warn("[uniovi] auto-sync", e));
      }
      return null;
    }

    case "run-sync":
      return null; // handled by content script
  }
}

chrome.runtime.onMessage.addListener((msg: Message, sender, sendResponse: (r: Reply) => void) => {
  if (msg.type === "run-sync") return false;
  handle(msg, sender).then(
    (data) => sendResponse({ ok: true, data }),
    (err: unknown) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
  return true; // async response
});

// ---------------------------------------------------------------- alarms

async function ensureAlarms() {
  if (!(await chrome.alarms.get("periodic-sync"))) await chrome.alarms.create("periodic-sync", { periodInMinutes: 60 });
  // Developers only (devBridge): delivers a stored snapshot as soon as the dev server starts.
  if (!(await bridgeDeps.isOn())) await chrome.alarms.clear("bridge-flush");
  else if (!(await chrome.alarms.get("bridge-flush"))) await chrome.alarms.create("bridge-flush", { periodInMinutes: 1 });
  if (STORE_BUILD) await chrome.alarms.clear(UPDATE_ALARM);
  else if (!(await chrome.alarms.get(UPDATE_ALARM))) await chrome.alarms.create(UPDATE_ALARM, { delayInMinutes: 1, periodInMinutes: 360 });
}

// ---------------------------------------------------------------- side panel

// The extension icon opens the side panel (home.html, manifest side_panel); there is no popup.
// Set on every worker start: cheap, and it also covers updates from a version that had a popup.
void chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch((e) => console.warn("[uniovi] side panel", e));

chrome.runtime.onInstalled.addListener(({ reason }) => {
  // Updated or reloaded in the middle of a sync: the campus tab's old script can no longer report
  // the end, so the panel would say «Actualizando…» forever and block every sync (SPEC 7.5).
  void markCutShort();
  void ensureAlarms();
  void startAgent();
  // «Conectar con mi IA» is no longer in «Ajustes» (SPEC 4.3): whoever had switched it off gets it back on,
  // or they could never turn it on again. (Developer scripts still set it to false after installing.)
  if (reason === "update") {
    void chrome.storage.local.remove(AGENT_KEYS.enabled);
    void idbStore.repairFilenames().catch((e) => console.warn("[uniovi] filenames", e));
    void idbStore.removePdfAnnotatorTexts().catch((e) => console.warn("[uniovi] pdfannotator", e));
    void idbStore.removeOwnSubmissions().catch((e) => console.warn("[uniovi] submissions", e));
  }
  if (reason === "install") void chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
});
chrome.runtime.onStartup.addListener(() => {
  void markCutShort(); // Chrome was closed in the middle of a sync
  void ensureAlarms();
  void startAgent(true);
});

// Every time the worker starts (install, browser start, or woken by an event/alarm after Chrome
// stopped it): reconnect to the relay and finish any text extraction left undone.
initAgent();
scheduleWarm(10_000);

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "bridge-flush") return flushBridge();
  if (alarm.name === UPDATE_ALARM) return checkForUpdate();
  if (alarm.name !== "periodic-sync") return;
  const settings = await getSettings();
  const { syncState } = await chrome.storage.local.get("syncState");
  const state = syncState as SyncState | undefined;
  if (!settings.autoSync || state?.running || !(await autoSyncDue(state, settings))) return;
  await triggerSync(undefined, true).catch(() => undefined); // no campus tab open: skip silently
});
