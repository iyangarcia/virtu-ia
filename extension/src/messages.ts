import type { Resource, Snapshot } from "../../shared/types.ts";
import { type Settings, settingsFrom } from "./settings.ts";
import { SYNC_ERRORS } from "./ui/status.ts";

// Messages between the extension pages (side panel home.html, welcome.html) / content script / background service worker.
// Only the background worker talks to the local dev bridge (127.0.0.1), and only when devBridge is
// set (bridge.ts): content scripts are subject to the page's network restrictions, the worker is not.
//
// chrome.storage.local keys: snapshot (latest Snapshot), seen (Seen, for "new since last
// visit"), devBridge + pendingBridge (developers only: snapshot not yet delivered to the dev bridge), syncState, tooBig (TooBigNotice), settings, update + updateCheckedAt (ui/update.ts), and the
// agent's keys (agent, aiConnection, agentState, agentStats, devRelayUrl; see agent/state.ts).
// The student's files and the snapshot the AI reads live in IndexedDB (store/idb.ts).

export type Message =
  | { type: "connector-url" | "change-link" } // welcome page only, serialized by the background
  | { type: "snapshot-collected"; snapshot: Snapshot } // content -> background: store, notify, deliver
  | { type: "upload-file"; resource: Resource; filename: string; contentType: string; base64: string; fileUrl?: string; etag?: string } // content -> background: store in IndexedDB (+ dev bridge if on); also the side panel («Añadir archivo») -> background for the student's own files (isUpload)
  | { type: "delete-upload"; key: string } // side panel -> background: delete one of the student's own files (key `upload:…` only)
  | { type: "upload-text"; resource: Resource & { filename: string }; text: string } // content -> background: an activity's or course page's text as a .txt file; replies true if it changed
  | { type: "known-files" } // content -> background: Record<key, KnownFile> (download.ts) of stored + deliberately skipped files
  | { type: "skip-file"; resource: Resource; reason: "type" | "size" } // content -> background: not a readable type (don't fetch again) or too large (again only if the limit goes up; shown in the panel)
  | { type: "too-big-seen" } // side panel -> background: the student has seen the too-large notice, turn the red dot off
  | { type: "start-sync" } // side panel -> background
  | { type: "file-checked"; key: string; fileUrl: string; etag?: string; replaced: boolean } // content -> background: a saved file's header was checked (SPEC 7.13)
  | { type: "run-sync"; auto?: boolean } // background -> content script; auto: the automatic sync, not «Actualizar ahora»
  | { type: "page-ready" } // content script -> background (may trigger auto-sync)
  | { type: "progress"; text: string; running: boolean; error?: boolean };

export type Reply<T = unknown> = { ok: true; data: T } | { ok: false; error: string };

export type { AgentState, AgentStateName, AgentStats } from "./agent/state.ts";

export { DEFAULT_SETTINGS, FIXED_SETTINGS, type Settings, settingsFrom } from "./settings.ts";

export async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get("settings");
  return settingsFrom(settings);
}

export interface SyncState {
  running: boolean;
  text: string;
  error?: boolean;
  lastSync?: number;
  /** The campus tab doing the sync: if it closes or reloads while running, the sync was cut short. */
  tabId?: number;
}

/** chrome.storage.local `tooBig`: campus files left as links for being over the size limit (SPEC 4.4). */
export const TOO_BIG_KEY = "tooBig";
export interface TooBigNotice {
  /** File names, in the order found. */
  names: string[];
  /** «Tamaño máximo de archivo» when they were found. */
  limitMB: number;
  /** The student has opened the panel since: no red dot on the icon. */
  seen: boolean;
}

export async function send<T>(msg: Message): Promise<T> {
  // Chrome's own errors here ("Could not establish connection…") are English: the student reads ours.
  const reply = (await chrome.runtime.sendMessage(msg).catch((e: unknown) => console.warn("[uniovi] send", e))) as Reply<T> | undefined;
  if (!reply) throw new Error(SYNC_ERRORS.extension);
  if (!reply.ok) throw new Error(reply.error);
  return reply.data;
}
