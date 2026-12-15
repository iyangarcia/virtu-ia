import type { Resource, Snapshot } from "../../shared/types.ts";
import { collect, type PreviousRead } from "./collector.ts";
import {
  checkCampusFile,
  decideResponse,
  FAILED_FILES_KEY,
  isFileAddress,
  type KnownFile,
  needsDownload,
  readLimited,
  retryOnPageOpen,
  tooBigBeforeFetch,
} from "./download.ts";
import { getSettings, send, type Message, type Reply } from "./messages.ts";
import { MoodleClient, MoodleError, readPageConfig } from "./moodle.ts";
import { changesSince, finishedRead, LAST_READ_KEY, type LastRead, wantsFullRead } from "./sync-mode.ts";
import { SYNC_ERRORS, syncErrorText } from "./ui/status.ts";

let running = false;

function progress(text: string, isRunning = true, error = false) {
  void chrome.runtime.sendMessage({ type: "progress", text, running: isRunning, error } satisfies Message);
}

chrome.runtime.onMessage.addListener((msg: Message, _sender, sendResponse: (r: Reply) => void) => {
  if (msg.type !== "run-sync") return false;
  if (running) {
    sendResponse({ ok: false, error: SYNC_ERRORS.running });
    return false;
  }
  if (!readPageConfig()) {
    sendResponse({ ok: false, error: SYNC_ERRORS.login });
    return false;
  }
  sendResponse({ ok: true, data: null });
  void runSync(msg.auto ?? false);
  return false;
});

// Only act on Moodle pages where the user is logged in.
if (readPageConfig()) {
  void chrome.runtime.sendMessage({ type: "page-ready" } satisfies Message);
  // Files the last sync didn't reach (it was cut short) go now; files that failed wait for the next sync.
  setTimeout(() => void (running ? undefined : uploadPendingFiles(false).catch((e) => console.warn("[uniovi] files", e))), 3000);
}

async function runSync(auto: boolean) {
  if (running) return;
  running = true;
  try {
    const cfg = readPageConfig();
    if (!cfg) throw new MoodleError("no sesskey on this page", "sesskey");
    const settings = await getSettings();
    // Short read unless a full one is due (SPEC 3.1): it starts from the last sync that finished.
    const startedAt = Date.now();
    const version = chrome.runtime.getManifest().version;
    const stored = (await chrome.storage.local.get([LAST_READ_KEY, "snapshot"])) as { [LAST_READ_KEY]?: LastRead; snapshot?: Snapshot };
    const last = stored[LAST_READ_KEY];
    const full = !last || !stored.snapshot || wantsFullRead(last, version, auto, startedAt);
    const previous: PreviousRead | undefined = full ? undefined : { since: changesSince(last), snapshot: stored.snapshot! };
    // Campus files whose saved copy may be outdated (SPEC 7.13): checked once the snapshot is stored.
    const checks = new Set<string>();
    const texts: Array<{ resource: Resource & { filename: string }; text: string }> = [];
    const snapshot = await collect(new MoodleClient(cfg), {
      courseScope: settings.courseScope,
      grades: settings.syncGrades,
      replyWindowDays: settings.replyWindowDays,
      onProgress: (t) => progress(t),
      onText: (resource, text) => texts.push({ resource, text }),
      ...(previous ? { previous } : {}),
      // A full read also asks what changed since the last sync, to know which files were replaced.
      ...(full && last ? { changesSince: changesSince(last) } : {}),
      onCheck: (key) => checks.add(key),
    });
    // Stored in the extension (chrome.storage for the panel, IndexedDB for the AI).
    await send({ type: "snapshot-collected", snapshot });
    // Pages, links, quizzes, assignments and the course pages: stored as text, only when changed.
    let changedTexts = 0;
    for (const [i, t] of texts.entries()) {
      progress(`Guardando páginas ${i + 1} de ${texts.length}`);
      if (await send<boolean>({ type: "upload-text", ...t })) changedTexts++;
    }
    await checkFiles(snapshot, checks);
    const files = await uploadPendingFiles(true);
    // Only now is this sync finished: a cut-short one leaves the next short read asking from the previous start.
    await chrome.storage.local.set({ [LAST_READ_KEY]: finishedRead(last, startedAt, full, version) });
    const summary =
      `${snapshot.courses.length} asignaturas, ${snapshot.resources.length} materiales, ${snapshot.posts.length} mensajes` +
      (files.uploaded + changedTexts ? ` · ${files.uploaded + changedTexts} archivos nuevos` : "") +
      (files.failed ? ` (${files.failed} fallidos)` : "");
    progress(summary, false);
  } catch (err) {
    // The student reads a plain sentence; the technical detail stays in the console.
    console.warn("[uniovi] sync", err);
    progress(syncErrorText(err), false, true);
  } finally {
    running = false;
  }
}

/**
 * Downloads new/changed readable files into the extension's storage (via the background). Needs
 * the campus tab (same-origin fetch with the session cookie). Archives, binaries, media and files
 * over the size limit are not downloaded: they stay campus links in the snapshot (see download.ts).
 * `duringSync`: a sync tries every pending file again and shows progress; opening a campus page
 * leaves out the files that already failed (see retryOnPageOpen).
 */
async function uploadPendingFiles(duringSync: boolean): Promise<{ uploaded: number; failed: number }> {
  const settings = await getSettings();
  if (!settings.downloadFiles) return { uploaded: 0, failed: 0 };
  const known = await send<Record<string, KnownFile>>({ type: "known-files" });
  const { snapshot } = (await chrome.storage.local.get("snapshot")) as { snapshot?: Snapshot };
  if (!snapshot) return { uploaded: 0, failed: 0 };
  const maxBytes = settings.maxFileMB * 1024 * 1024;
  // Over the limit by the size the campus gives: never fetched, but recorded so the panel says so.
  for (const r of snapshot.resources.filter((r) => tooBigBeforeFetch(r, known, maxBytes))) {
    await send({ type: "skip-file", resource: r, reason: "size" });
  }
  const stored = (await chrome.storage.local.get(FAILED_FILES_KEY)) as { [FAILED_FILES_KEY]?: Record<string, string> };
  const failedBefore = duringSync ? {} : (stored[FAILED_FILES_KEY] ?? {});
  const failedNow: Record<string, string> = { ...failedBefore };
  const todo = snapshot.resources.filter((r) => needsDownload(r, known, maxBytes) && retryOnPageOpen(r, failedBefore));
  let uploaded = 0;
  let failed = 0;
  for (const [i, r] of todo.entries()) {
    if (duringSync) progress(`Guardando archivos ${i + 1} de ${todo.length}: ${r.filename ?? r.name}`);
    try {
      if (await uploadFile(r, maxBytes, known[r.key])) uploaded++;
    } catch (err) {
      failed++;
      failedNow[r.key] = r.url;
      console.warn("[uniovi] file", r.url, err);
    }
  }
  await chrome.storage.local.set({ [FAILED_FILES_KEY]: failedNow });
  return { uploaded, failed };
}

/**
 * Asks the campus for the header of each file that may have been replaced (SPEC 7.13), one at a time, without
 * downloading it. A replaced one is marked, and the downloads that follow fetch it again.
 */
async function checkFiles(snapshot: Snapshot, keys: Set<string>): Promise<void> {
  if (!keys.size || !(await getSettings()).downloadFiles) return;
  const known = await send<Record<string, KnownFile>>({ type: "known-files" });
  // Only copies actually saved (skipped and too large files have no URL here).
  const todo = snapshot.resources.filter((r) => keys.has(r.key) && known[r.key]?.url !== undefined);
  const head = (url: string) => fetch(url, { method: "HEAD", credentials: "same-origin" });
  for (const [i, r] of todo.entries()) {
    progress(`Comprobando archivos ${i + 1} de ${todo.length}`);
    const k = known[r.key]!;
    try {
      const check = await checkCampusFile(r, k, head);
      if (check && (check.replaced || check.fileUrl !== k.fileUrl || (check.etag && !k.etag))) await send({ type: "file-checked", key: r.key, ...check });
    } catch (err) {
      console.warn("[uniovi] check", r.url, err);
    }
  }
}

/** Returns false when the file is not stored: not a readable type or too large (recorded; too large is shown in the panel). */
async function uploadFile(r: Resource, maxBytes: number, k: KnownFile | undefined): Promise<boolean> {
  // A replaced copy comes from the file's own address, which the check just confirmed: no visit to its campus page.
  const res = await fetch(k?.outdated && k.fileUrl ? k.fileUrl : r.url, { credentials: "same-origin" });
  const d = decideResponse(r, res, maxBytes);
  if (d.action !== "store") {
    await res.body?.cancel().catch(() => undefined);
    if (d.action === "fail") throw new Error(d.error);
    await send({ type: "skip-file", resource: { ...r, filename: d.filename }, reason: d.reason });
    return false;
  }
  // No (or a wrong) Content-Length: stop the download as soon as it passes the limit.
  const bytes = await readLimited(res.body, maxBytes);
  if (!bytes) {
    await send({ type: "skip-file", resource: { ...r, filename: d.filename }, reason: "size" });
    return false;
  }
  const etag = res.headers.get("etag");
  await send({
    type: "upload-file",
    resource: r,
    filename: d.filename,
    contentType: d.contentType,
    base64: toBase64(bytes),
    ...(isFileAddress(res.url) ? { fileUrl: res.url } : {}),
    ...(etag ? { etag } : {}),
  });
  return true;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}
