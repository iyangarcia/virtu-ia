// Full read or short read (SPEC 3.1). A short read asks the campus what changed since the last sync and reads only that;
// every 3 days the automatic sync reads everything again, to be safe.

/** chrome.storage.local `lastRead`: the last sync that finished. */
export const LAST_READ_KEY = "lastRead";

export interface LastRead {
  /** When that sync started (ms). The next short read asks the campus what changed since then. */
  startedAt: number;
  /** When the last full read started (ms). */
  fullAt: number;
  /** Extension version that read it: after an update everything is read again, with the new code. */
  version: string;
}

export const FULL_READ_EVERY_MS = 3 * 24 * 3600_000;

/** Time for a full read: the first sync, after an update, or 3 days after the last one. */
export function fullReadDue(last: LastRead | undefined, version: string, now = Date.now()): boolean {
  return !last || last.version !== version || now - last.fullAt >= FULL_READ_EVERY_MS;
}

/**
 * «Actualizar ahora» (auto = false) does the short read straight away. The automatic sync does the full read when it is
 * due. The first sync and the first after an update are always full: there is nothing (valid) to start from.
 */
export function wantsFullRead(last: LastRead | undefined, version: string, auto: boolean, now = Date.now()): boolean {
  if (!last || last.version !== version) return true;
  return auto && fullReadDue(last, version, now);
}

/** What to remember once a sync that started at `startedAt` has finished. */
export function finishedRead(last: LastRead | undefined, startedAt: number, full: boolean, version: string): LastRead {
  return { startedAt, fullAt: full || !last ? startedAt : last.fullAt, version };
}

/** Unix seconds to ask the campus from: an hour before the last sync started, so a computer clock a little off misses nothing. */
export function changesSince(last: LastRead): number {
  return Math.floor((last.startedAt - 3600_000) / 1000);
}
