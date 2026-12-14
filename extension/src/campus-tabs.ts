// Which campus tab «Actualizar ahora» (and the 6-hour alarm) asks to sync. The sync runs inside a campus page and
// uses its session; a file opened from the campus (an exam PDF, an HTML page) is a campus address without a session.

export interface CampusTab {
  id?: number;
  url?: string;
  lastAccessed?: number;
}

/** A campus page that can hold the session: anything but a file served from the campus. */
export function isCampusPage(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return !new URL(url).pathname.startsWith("/pluginfile.php/");
  } catch {
    return false;
  }
}

/** Campus pages to try, in order: the one the student is looking at, then the most recently used. */
export function campusTabOrder<T extends CampusTab>(tabs: T[], activeId?: number): Array<T & { id: number }> {
  return tabs
    .filter((t): t is T & { id: number } => t.id !== undefined && isCampusPage(t.url))
    .sort((a, b) => Number(b.id === activeId) - Number(a.id === activeId) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
}
