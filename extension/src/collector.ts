import type { Assignment, CalendarEvent, Course, ForumPost, GradeItem, Resource, Snapshot, Teacher } from "../../shared/types.ts";
import { activityTextPath, elementText, linkedFiles, linkTarget, mainRegion, pdfAnnotatorFile, textFilename, wantsText, withoutOwnSubmission } from "./activity.ts";
import { htmlToText, MoodleClient, MoodleError } from "./moodle.ts";
import { hideClassmateNames, type ParsedTeacher, type RawPost, userIdOf } from "./forum-authors.ts";
import { parseGradeReport, parseMyGroups, parseTeachers } from "./people.ts";
import { isCampusFile } from "./readable.ts";

export interface CollectOptions {
  /** "inprogress" (default) or "all" (includes past/future courses). */
  courseScope: "inprogress" | "all";
  /** Fetch replies for discussions active within this many days. */
  replyWindowDays: number;
  onProgress: (msg: string) => void;
  /** Read the student's own grades (Settings.syncGrades). */
  grades?: boolean;
  /** Full text of an activity or course page (stored as a text file once the snapshot is saved). */
  onText?: (r: Resource & { filename: string }, text: string) => void;
  /**
   * Short read (SPEC 3.1): the last complete sync and when it started. Each course asks the campus what changed
   * since then; activities, folders and debates that didn't change keep what that sync read. Absent: read everything.
   */
  previous?: PreviousRead;
  /**
   * Full read with an earlier sync to start from: ask the campus what changed since then (Unix seconds), only to know
   * which files it replaced (SPEC 7.13). A short read asks from `previous.since`.
   */
  changesSince?: number;
  /** A campus file whose saved copy may be outdated: its header is checked before the downloads (SPEC 7.13). */
  onCheck?: (key: string) => void;
}

export interface PreviousRead {
  /** Unix seconds: the campus is asked what changed after this. */
  since: number;
  snapshot: Snapshot;
}

/** What the campus says changed in a course (core_course_get_updates_since). */
interface Changes {
  /** Course modules (activities, files, folders, forums) with any change. */
  cmids: Set<number>;
  /** Debates with new or edited messages. */
  discussions: Set<number>;
  /** Modules whose files changed: a loose file, a folder's files, an activity's attachments. */
  fileCmids: Set<number>;
  /** A forum changed without saying which debates: read the course's forums as before. */
  allDiscussions: boolean;
}

/** A course in a short read: what changed, and what the last sync read from it. */
interface Reuse {
  changes: Changes;
  resources: Resource[];
  posts: ForumPost[];
}

type OnText = NonNullable<CollectOptions["onText"]>;

interface ForumRef {
  courseId: number;
  /** Forum instance id (the `f=` in view.php?f=), which the forum web services take. */
  instance: number;
  name: string;
}

const now = () => Math.floor(Date.now() / 1000);

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function collect(client: MoodleClient, opts: CollectOptions): Promise<Snapshot> {
  const warnings = new Set<string>();
  const warn = (scope: string, err: unknown) => {
    // A disabled web service is reported once per function, not once per course/forum.
    const msg =
      err instanceof MoodleError && err.errorcode === "servicenotavailable"
        ? err.message
        : `${scope}: ${err instanceof Error ? err.message : String(err)}`;
    if (!warnings.has(msg)) console.warn("[uniovi]", msg);
    warnings.add(msg);
  };

  opts.onProgress("Buscando tus asignaturas…");
  const courses = await getCourses(client, opts.courseScope, warn);

  const resources: Resource[] = [];
  const forumsByCourse: Array<{ forums: ForumRef[]; reuse?: Reuse }> = [];
  let done = 0;
  const since = opts.previous?.since ?? opts.changesSince;
  await mapLimit(courses, 3, async (course) => {
    const changes = since === undefined ? undefined : await getChanges(client, course, since);
    const reuse = reuseFor(course, changes, opts.previous);
    const r = await getCourseContents(client, course, warn, opts.onText ?? (() => undefined), reuse);
    resources.push(...r.resources);
    for (const res of r.resources) if (mayBeReplaced(res, changes, !opts.previous)) opts.onCheck?.(res.key);
    if (r.forums.length) forumsByCourse.push({ forums: r.forums, ...(reuse ? { reuse } : {}) });
    opts.onProgress(`Asignaturas ${++done} de ${courses.length}`);
  });

  opts.onProgress("Leyendo foros…");
  const posts: RawPost[] = [];
  const forumCount = forumsByCourse.reduce((n, { forums }) => n + forums.length, 0);
  done = 0;
  // Moodle remembers the group per course. A second forum must not see a temporary selection.
  await mapLimit(forumsByCourse, 3, async ({ forums, reuse }) => {
    // Short read, no debate changed in this course: its messages are the ones the last sync read.
    if (reuse && !reuse.changes.allDiscussions && !reuse.changes.discussions.size) {
      posts.push(...reuse.posts);
      done += forums.length;
      return;
    }
    for (const forum of forums) {
      posts.push(...(await getForumPosts(client, forum, warn, reuse)));
      opts.onProgress(`Foros ${++done} de ${forumCount}: ${forum.name}`);
    }
  });

  opts.onProgress("Leyendo tareas y calendario…");
  // Uniovi has mod_assign_get_assignments turned off, so it is never called: assignment due dates
  // come from the calendar, and each assignment's text from its page (readActivities).
  const assignments: Assignment[] = [];
  const events = await getEvents(client, warn);

  opts.onProgress("Leyendo notas y profesores…");
  const grades: GradeItem[] = [];
  const teachers: ParsedTeacher[] = [];
  const myGroups: Record<number, string[]> = {};
  await mapLimit(courses, 3, async (course) => {
    if (opts.grades) grades.push(...(await getGrades(client, course, warn)));
    teachers.push(...(await getTeachers(client, course, warn)));
    const groups = await getMyGroups(client, course, warn);
    if (groups.length) myGroups[course.id] = groups;
  });

  return {
    syncedAt: now(),
    siteUrl: client.wwwroot,
    courses,
    resources,
    // Read after the forums: only now is it known which authors are teachers (SPEC 2.2).
    posts: hideClassmateNames(posts, teachers),
    assignments,
    events,
    ...(opts.grades ? { grades } : {}),
    teachers: teachers.map(({ userId: _userId, ...t }): Teacher => t),
    myGroups,
    warnings: [...warnings],
  };
}

type Warn = (scope: string, err: unknown) => void;

// ---------------------------------------------------------------- courses

async function getCourses(client: MoodleClient, scope: "inprogress" | "all", warn: Warn): Promise<Course[]> {
  try {
    const data = await client.call<{ courses: Array<{ id: number; shortname: string; fullname: string; viewurl: string }> }>(
      "core_course_get_enrolled_courses_by_timeline_classification",
      { classification: scope, limit: 0, offset: 0, sort: "fullname" },
    );
    return data.courses.map((c) => ({
      id: c.id,
      shortname: c.shortname,
      fullname: htmlToText(c.fullname),
      url: c.viewurl,
    }));
  } catch (err) {
    if (err instanceof MoodleError && err.errorcode === "servicerequireslogin") throw err;
    warn("courses (WS)", err);
  }
  // Fallback: course links in the navigation / dashboard.
  const doc = await client.page("/my/courses.php");
  const seen = new Map<number, Course>();
  doc.querySelectorAll<HTMLAnchorElement>('a[href*="/course/view.php?id="]').forEach((a) => {
    const id = Number(new URL(a.href, client.wwwroot).searchParams.get("id"));
    const name = a.textContent?.trim() ?? "";
    if (id > 1 && name && !seen.has(id)) {
      seen.set(id, { id, shortname: name, fullname: name, url: client.absolute(`/course/view.php?id=${id}`) });
    }
  });
  return [...seen.values()];
}

// ---------------------------------------------------------------- short read (SPEC 3.1)

/** A course the last sync read, in a short read, with what changed since then. Otherwise (or if the campus can't say) undefined. */
function reuseFor(course: Course, changes: Changes | undefined, previous: PreviousRead | undefined): Reuse | undefined {
  if (!changes || !previous?.snapshot.courses.some((c) => c.id === course.id)) return undefined;
  return {
    changes,
    resources: previous.snapshot.resources.filter((r) => r.courseId === course.id),
    posts: previous.snapshot.posts.filter((p) => p.courseId === course.id),
  };
}

async function getChanges(client: MoodleClient, course: Course, since: number): Promise<Changes | undefined> {
  try {
    const data = await client.call<{ instances: Array<{ contextlevel: string; id: number; updates: Array<{ name: string; itemids?: number[] }> }> }>(
      "core_course_get_updates_since",
      { courseid: course.id, since },
    );
    const changes: Changes = { cmids: new Set(), discussions: new Set(), allDiscussions: false, fileCmids: new Set() };
    for (const instance of data.instances) {
      if (instance.contextlevel !== "module") continue;
      changes.cmids.add(instance.id);
      for (const update of instance.updates) {
        // "contentfiles", "introfiles", "introattachmentfiles"...: the campus doesn't say which file or when.
        if (update.name.endsWith("files")) changes.fileCmids.add(instance.id);
        if (update.name !== "discussions") continue;
        if (!update.itemids?.length) changes.allDiscussions = true;
        for (const d of update.itemids ?? []) changes.discussions.add(d);
      }
    }
    return changes;
  } catch (err) {
    // Some courses make the campus fail here (a database error at Uniovi): that course is read in full, as before.
    // Not a warning: nothing is missing.
    console.warn("[uniovi] changes", course.shortname, err);
    return undefined;
  }
}

/**
 * Should the header of this campus file be checked (SPEC 7.13)? When the campus says its module's files changed, and in
 * a full read also when it can't say: files in a section's description (not a module), and every file of a course
 * without a change list (it failed there, or there is no earlier sync to start from).
 */
function mayBeReplaced(r: Resource, changes: Changes | undefined, full: boolean): boolean {
  if (!isCampusFile(r)) return false;
  const section = r.modname === "section-file"; // its cmid is the section's id
  if (!section && changes?.fileCmids.has(r.cmid)) return true;
  return full && (section || !changes);
}

/** What the last sync read from an activity (its text resource and the files linked from it), if it didn't change since. */
function unchangedActivity(reuse: Reuse | undefined, cmid: number): Resource[] {
  if (!reuse || reuse.changes.cmids.has(cmid)) return [];
  return reuse.resources.filter((r) => r.key === `${cmid}:link` || r.key.startsWith(`${cmid}:file:`));
}

/** The files the last sync found in a folder, if it didn't change since. */
function unchangedFolder(reuse: Reuse | undefined, cmid: number): Resource[] {
  if (!reuse || reuse.changes.cmids.has(cmid)) return [];
  return reuse.resources.filter((r) => r.modname === "folder" && r.cmid === cmid);
}

// ---------------------------------------------------------------- course contents

interface SectionTitles {
  byCmid: Map<number, string>;
  byId: Map<number, string>;
}

/** Onetopic can leave the headings empty. Use the course state only to label items found in HTML. */
async function getSectionTitles(client: MoodleClient, course: Course, warn: Warn): Promise<SectionTitles> {
  const byCmid = new Map<number, string>();
  const byId = new Map<number, string>();
  try {
    const raw = await client.call<string>("core_courseformat_get_state", { courseid: course.id });
    const state: {
      section: Array<{ id: number; number: number; title: string }>;
      cm: Array<{ id: number; sectionnumber: number; sectionid?: number }>;
    } = JSON.parse(raw);
    const byNumber = new Map<number, string>();
    for (const s of state.section) {
      const title = s.title?.trim();
      if (!title) continue;
      byId.set(Number(s.id), title);
      byNumber.set(Number(s.number), title);
    }
    for (const cm of state.cm) {
      const title = byNumber.get(Number(cm.sectionnumber)) ?? byId.get(Number(cm.sectionid));
      if (title) byCmid.set(Number(cm.id), title);
    }
  } catch (err) {
    // JSON.parse errors can include a fragment of the course state in the warning.
    warn(`sections ${course.shortname} (WS)`, err instanceof SyntaxError ? "Respuesta no válida" : err);
  }
  return { byCmid, byId };
}

function sectionFromHtml(link: Element): string {
  const section = link.closest('li.section, [data-for="section"]');
  return section?.getAttribute("data-sectionname")?.trim() || section?.querySelector(".sectionname")?.textContent?.trim() || "";
}

async function getCourseContents(
  client: MoodleClient,
  course: Course,
  warn: Warn,
  onText: OnText,
  reuse?: Reuse,
): Promise<{ resources: Resource[]; forums: ForumRef[] }> {
  const resources: Resource[] = [];
  const activities: Resource[] = [];
  const forums: ForumRef[] = [];
  const titles = await getSectionTitles(client, course, warn);

  // From the campus pages: Uniovi has core_course_get_contents turned off, so it is never called.
  // Don't parse /course/view.php: formats like Onetopic (used at Uniovi) render only the
  // current tab. The per-course index pages list every activity regardless of format.
  try {
    const doc = await client.page(`/course/resources.php?id=${course.id}`);
    let tableSection = "";
    for (const tr of doc.querySelectorAll<HTMLTableRowElement>("table.generaltable tbody tr")) {
      // The section name is only printed on the first row of each section group.
      const sectionText = tr.querySelector("td")?.textContent?.trim();
      if (sectionText) tableSection = sectionText;
      const a = tr.querySelector<HTMLAnchorElement>('a[href*="/mod/"][href*="view.php?id="]');
      const m = a && /\/mod\/(\w+)\/view\.php\?id=(\d+)/.exec(a.href);
      if (!a || !m) continue;
      const modname = m[1]!;
      const cmid = Number(m[2]);
      const section = titles.byCmid.get(cmid) ?? tableSection;
      const name = a.textContent?.trim() ?? "";
      if (modname === "folder") {
        const kept = unchangedFolder(reuse, cmid);
        if (kept.length) resources.push(...kept.map((r) => ({ ...r, section, name })));
        else resources.push(...(await scrapeFolder(client, course, cmid, name, section, warn)));
        continue;
      }
      if (wantsText(modname)) {
        activities.push(activityResource(client, course, cmid, modname, name, section));
        continue;
      }
      resources.push({
        key: modname === "resource" ? `${cmid}:/` : `${cmid}:link`,
        cmid,
        courseId: course.id,
        section,
        name,
        modname,
        // redirect=1 makes view.php answer with a redirect to the pluginfile.php file.
        url: modname === "resource" ? client.absolute(`/mod/resource/view.php?id=${cmid}&redirect=1`) : a.href,
      });
    }
  } catch (err) {
    warn(`resources ${course.shortname} (HTML)`, err);
  }
  const pages = await scrapeCoursePages(client, course, titles, warn, onText);
  resources.push(...pages.files);
  // resources.php lists only resource-type modules (files, folders, pages, links, books): quizzes,
  // assignments, lessons... are found on the section pages.
  const known = new Set(activities.map((a) => a.cmid));
  for (const a of pages.activities) {
    if (known.has(a.cmid) || !wantsText(a.modname)) continue;
    known.add(a.cmid);
    activities.push(a);
  }
  resources.push(...(await readActivities(client, course, activities, warn, onText, reuse)));
  try {
    const doc = await client.page(`/mod/forum/index.php?id=${course.id}`);
    const seen = new Set<number>();
    // Hrefs here are relative ("view.php?f=12"): match loosely, then check the resolved URL.
    doc.querySelectorAll<HTMLAnchorElement>('table.generaltable a[href*="view.php?f="]').forEach((a) => {
      const url = new URL(a.href);
      if (!url.pathname.endsWith("/mod/forum/view.php")) return;
      const instance = Number(url.searchParams.get("f"));
      if (instance && !seen.has(instance)) {
        seen.add(instance);
        forums.push({ courseId: course.id, instance, name: a.textContent?.trim() ?? "" });
      }
    });
  } catch (err) {
    warn(`forums ${course.shortname} (HTML)`, err);
  }
  return { resources, forums };
}

/** An activity (not a file, not a forum) as a snapshot resource; its text is read by readActivities. */
function activityResource(client: MoodleClient, course: Course, cmid: number, modname: string, name: string, section: string): Resource {
  return { key: `${cmid}:link`, cmid, courseId: course.id, section, name, modname, url: client.absolute(`/mod/${modname}/view.php?id=${cmid}`) };
}

/**
 * Reads each activity's page: its full text goes to onText, files linked from it become resources.
 * A link activity's `url` becomes its target. Returns the activities plus those files.
 */
async function readActivities(
  client: MoodleClient,
  course: Course,
  activities: Resource[],
  warn: Warn,
  onText: OnText,
  reuse?: Reuse,
): Promise<Resource[]> {
  const out: Resource[] = [];
  const host = new URL(client.wwwroot).host;
  for (const a of activities) {
    // Short read: an activity the campus doesn't list as changed keeps its stored text and files (only its section can move).
    const kept = unchangedActivity(reuse, a.cmid);
    if (kept.length) {
      out.push(...kept.map((r) => ({ ...r, section: a.section })));
      continue;
    }
    try {
      const path = activityTextPath(a.modname, a.cmid);
      if (a.modname === "pdfannotator") {
        // Only the PDF is a material. The viewer can contain classmates' questions.
        const file = pdfAnnotatorFile(await client.page(path), a);
        if (file) out.push(file);
        continue;
      }
      const r: Resource & { filename: string } = { ...a, filename: textFilename(a.name) };
      out.push(r);
      const doc = await client.page(path);
      if (a.modname === "url") r.url = linkTarget(doc) ?? r.url;
      // An assignment page also shows the student's own submission: only its status and file names are kept (SPEC 2.2).
      const { region, summary } = withoutOwnSubmission(mainRegion(doc));
      out.push(...linkedFiles(region, { cmid: a.cmid, courseId: course.id, section: a.section, name: a.name }));
      const text = [elementText(region, host), summary].filter(Boolean).join("\n\n");
      if (text) onText(r, text);
    } catch (err) {
      warn(`${a.modname} ${course.shortname}`, err);
    }
  }
  return out;
}

/**
 * The course page and every section tab of it (Onetopic renders one section per page):
 * - its text (section summaries and labels: syllabus, teachers, rules), stored as one text file;
 * - files linked from section descriptions (pluginfile.php/<ctx>/course/section/<id>/<file>). Some
 *   courses (e.g. CPM at Uniovi) publish everything this way, so resources.php is empty;
 * - every activity linked there, since resources.php leaves out quizzes, assignments and the like.
 */
async function scrapeCoursePages(
  client: MoodleClient,
  course: Course,
  titles: SectionTitles,
  warn: Warn,
  onText: OnText,
): Promise<{ files: Resource[]; activities: Resource[] }> {
  const byKey = new Map<string, Resource>();
  const activities = new Map<number, Resource>();
  const texts: string[] = [];
  const host = new URL(client.wwwroot).host;
  const collectFrom = (doc: Document) => {
    const region = mainRegion(doc);
    const text = elementText(region, host);
    if (text && !texts.includes(text)) texts.push(text);
    for (const a of region.querySelectorAll<HTMLAnchorElement>('a[href*="/mod/"][href*="view.php?id="]')) {
      const m = /\/mod\/(\w+)\/view\.php\?id=(\d+)/.exec(a.href);
      if (!m) continue;
      const cmid = Number(m[2]);
      if (activities.has(cmid)) continue;
      const section = titles.byCmid.get(cmid) ?? sectionFromHtml(a);
      // The activity name without the type label ("Tarea", "Cuestionario") Moodle adds for screen readers.
      const nameEl = a.querySelector(".instancename") ?? a;
      const name = [...nameEl.childNodes]
        .filter((n) => !(n instanceof Element && n.matches(".accesshide, .sr-only, .visually-hidden")))
        .map((n) => n.textContent)
        .join("")
        .replace(/\s+/g, " ")
        .trim();
      if (name) activities.set(cmid, activityResource(client, course, cmid, m[1]!, name, section));
    }
    for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href*="/pluginfile.php/"][href*="/course/section/"]')) {
      const url = new URL(a.href);
      url.searchParams.delete("forcedownload");
      const m = /\/course\/section\/(\d+)\/(.+)$/.exec(url.pathname);
      if (!m) continue;
      const key = `section${m[1]}:/${decodeURIComponent(m[2]!)}`;
      if (byKey.has(key)) continue;
      const filename = decodeURIComponent(url.pathname.split("/").pop() ?? "file").normalize("NFC");
      // Links are often bare "Castellano" / "English" inside a line like "Presentación: Castellano / English".
      const line = (a.closest("li, p, td, div")?.textContent ?? "").replace(/\s+/g, " ").trim();
      const label = line.split(/[:.]/)[0]!.trim().slice(0, 80);
      const linkText = a.textContent?.trim() ?? "";
      const sectionId = Number(m[1]);
      byKey.set(key, {
        key,
        cmid: sectionId,
        courseId: course.id,
        section: titles.byId.get(sectionId) ?? sectionFromHtml(a),
        name: label && label !== linkText ? `${label} (${linkText})` : linkText || filename,
        modname: "section-file",
        url: url.toString(),
        filename,
      });
    }
  };
  try {
    const doc = await client.page(`/course/view.php?id=${course.id}`);
    collectFrom(doc);
    const tabs = new Set<string>();
    doc.querySelectorAll<HTMLAnchorElement>('a[href*="course/view.php?id="][href*="section="]').forEach((a) => {
      const u = new URL(a.href);
      if (Number(u.searchParams.get("id")) === course.id && u.searchParams.get("section")) tabs.add(u.searchParams.get("section")!);
    });
    for (const s of [...tabs].slice(0, 40)) collectFrom(await client.page(`/course/view.php?id=${course.id}&section=${s}`));
  } catch (err) {
    warn(`section files ${course.shortname}`, err);
  }
  if (texts.length) {
    const name = `Página de la asignatura ${course.shortname}`;
    const page = { key: `course${course.id}:page`, cmid: 0, courseId: course.id, section: "", name, modname: "coursepage", url: course.url, filename: textFilename(name) };
    byKey.set(page.key, page);
    onText(page, texts.join("\n\n"));
  }
  return { files: [...byKey.values()], activities: [...activities.values()] };
}

async function scrapeFolder(
  client: MoodleClient,
  course: Course,
  cmid: number,
  name: string,
  section: string,
  warn: Warn,
): Promise<Resource[]> {
  try {
    const doc = await client.page(`/mod/folder/view.php?id=${cmid}`);
    const byKey = new Map<string, Resource>();
    for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href*="/pluginfile.php/"]')) {
      const url = new URL(a.href);
      url.searchParams.delete("forcedownload");
      const filename = decodeURIComponent(url.pathname.split("/").pop() ?? "file");
      // .../pluginfile.php/<ctx>/mod_folder/content/<rev>/<sub/dirs>/<file>: key on the path
      // inside the folder, so same-named files in different subfolders stay distinct.
      const inner = /\/mod_folder\/content\/\d+(\/.*)$/.exec(url.pathname)?.[1];
      const key = `${cmid}:${inner ? decodeURIComponent(inner) : `/${filename}`}`;
      if (byKey.has(key)) continue; // the same file can be linked twice (icon + name)
      byKey.set(key, {
        key,
        cmid,
        courseId: course.id,
        section,
        name,
        modname: "folder",
        url: url.toString(),
        filename: filename.normalize("NFC"),
      });
    }
    return [...byKey.values()];
  } catch (err) {
    warn(`folder ${cmid}`, err);
    return [];
  }
}

// ---------------------------------------------------------------- forums

/** Read one group's pages in order. The map keeps first-seen order when last-post times are missing. */
async function readDiscussionPages(client: MoodleClient, path: string, doc: Document, ids: Map<number, number>) {
  const view = new URL(client.absolute(path));
  let page = 0;
  while (true) {
    for (const a of doc.querySelectorAll<HTMLAnchorElement>('a[href*="discuss.php?d="]')) {
      const d = Number(new URL(a.href).searchParams.get("d"));
      if (!d) continue;
      // Moodle also shows the creation time. The modified time may have only a Unix timestamp until JS runs.
      const time = a.closest("tr")?.querySelector('time[id^="time-modified-"], .lastpost time, a[href*="discuss.php?d="] time');
      const modified = Number(time?.getAttribute("data-timestamp")) * 1000 || Date.parse(time?.getAttribute("datetime") ?? "");
      ids.set(d, Math.max(ids.get(d) ?? 0, modified || 0));
    }

    // Pagers can repeat, link backwards and use a course module id instead of f. Keep our forum and group.
    let next: { key: string; number: number } | undefined;
    for (const a of doc.querySelectorAll<HTMLAnchorElement>(".pagination a[href], nav a[href]")) {
      const link = new URL(a.href);
      if (link.origin !== view.origin || link.pathname !== view.pathname) continue;
      const params = link.searchParams;
      if (params.has("f") && params.get("f") !== view.searchParams.get("f")) continue;
      if (params.has("group") && params.get("group") !== view.searchParams.get("group")) continue;
      const key = params.has("p") ? "p" : "page";
      const number = Number(params.get(key));
      if (Number.isSafeInteger(number) && number > page && (!next || number < next.number)) next = { key, number };
    }
    if (!next) return;
    page = next.number;
    doc = await client.page(`${path}&${next.key}=${page}`);
  }
}

async function getForumPosts(client: MoodleClient, forum: ForumRef, warn: Warn, reuse?: Reuse): Promise<RawPost[]> {
  const posts: RawPost[] = [];
  const ids = new Map<number, number>();
  // Discussion list from the forum page (Uniovi has mod_forum_get_forum_discussions turned off,
  // so it is never called), then every post of each discussion.
  try {
    const path = `/mod/forum/view.php?f=${forum.instance}`;
    const doc = await client.page(path);
    const select = doc.querySelector<HTMLSelectElement>('select[name="group"]');
    if (select?.options.length) {
      const original = select.value;
      const groupPath = (value: string) => `${path}&group=${encodeURIComponent(value)}`;
      let needsRestore = false;
      try {
        const values = [...new Set([...select.options].map((o) => o.value))];
        // Visible groups: «Todos los participantes» (value 0) already lists every discussion, in one request.
        for (const group of values.includes("0") ? ["0"] : values) {
          const url = groupPath(group);
          needsRestore = true; // Even a failed request may have switched the session's group.
          const first = await client.page(url);
          needsRestore = group !== original;
          await readDiscussionPages(client, url, first, ids);
        }
      } finally {
        if (needsRestore) await client.page(groupPath(original));
      }
    } else {
      await readDiscussionPages(client, path, doc, ids);
    }
  } catch (err) {
    warn(`forum ${forum.name} (HTML)`, err);
  }
  const discussions = [...ids];
  if (discussions.every(([, time]) => time)) discussions.sort((a, b) => b[1] - a[1]);
  for (const [d] of discussions.slice(0, 50)) {
    // Short read: a debate without new messages keeps the ones the last sync read.
    const kept = reuse && !reuse.changes.allDiscussions && !reuse.changes.discussions.has(d) ? reuse.posts.filter((p) => p.discussionId === d) : [];
    if (kept.length) posts.push(...kept.map((p) => ({ ...p, forumName: forum.name })));
    else posts.push(...(await getDiscussionPosts(client, forum, d, warn)));
  }
  return posts;
}

/** All posts of a discussion (optionally minus one already collected): WS first, then the discuss.php page. */
async function getDiscussionPosts(
  client: MoodleClient,
  forum: ForumRef,
  discussionId: number,
  warn: Warn,
  excludeId?: number,
): Promise<RawPost[]> {
  const url = (p: number) => client.absolute(`/mod/forum/discuss.php?d=${discussionId}#p${p}`);
  const base = { discussionId, courseId: forum.courseId, forumName: forum.name };
  try {
    const data = await client.call<{
      posts: Array<{ id: number; subject: string; message: string; timecreated: number; author: { id?: number; fullname: string } }>;
    }>("mod_forum_get_discussion_posts", { discussionid: discussionId, sortby: "created", sortdirection: "ASC" });
    return data.posts
      .filter((p) => p.id !== excludeId)
      .map((p) => ({
        ...base,
        id: p.id,
        subject: htmlToText(p.subject),
        author: p.author.fullname,
        ...(p.author.id ? { authorId: p.author.id } : {}),
        created: p.timecreated,
        message: htmlToText(p.message),
        url: url(p.id),
      }));
  } catch (err) {
    warn(`discussion d=${discussionId} (WS)`, err);
  }

  try {
    const page = await client.page(`/mod/forum/discuss.php?d=${discussionId}`);
    // In Moodle 4.x a post matches both [data-region="post"] and an inner .forumpost, and
    // threaded replies are nested inside their parent: dedupe by id, first match wins.
    const byId = new Map<number, RawPost>();
    page.querySelectorAll<HTMLElement>("[data-post-id]").forEach((el) => {
      const id = Number(el.getAttribute("data-post-id"));
      if (!id || id === excludeId || byId.has(id)) return;
      const subject = el.querySelector('[data-region-content="forum-post-core-subject"], .subject')?.textContent?.trim() ?? "";
      const authorLink = [...el.querySelectorAll('a[href*="/user/view.php"]')].find((a) => a.textContent?.trim());
      const author = authorLink?.textContent?.trim() ?? "";
      const authorId = userIdOf(authorLink?.getAttribute("href"));
      const time = el.querySelector("time")?.getAttribute("datetime");
      const content = el.querySelector(".post-content-container, .posting");
      byId.set(id, {
        ...base,
        id,
        subject,
        author,
        ...(authorId ? { authorId } : {}),
        created: time ? Math.floor(Date.parse(time) / 1000) : 0,
        message: content ? htmlToText(content.innerHTML) : "",
        url: url(id),
      });
    });
    return [...byId.values()];
  } catch (err) {
    warn(`discussion d=${discussionId} (HTML)`, err);
    return [];
  }
}

// ---------------------------------------------------------------- grades, teachers, groups

async function getGrades(client: MoodleClient, course: Course, warn: Warn): Promise<GradeItem[]> {
  try {
    return parseGradeReport(await client.page(`/grade/report/user/index.php?id=${course.id}`), course.id);
  } catch (err) {
    // The campus returns 404 when the teacher has disabled grades.
    if (err instanceof MoodleError && err.status === 404) return [];
    warn(`grades ${course.shortname}`, err);
    return [];
  }
}

/** Teacher roles only (3 = Profesor, 4 = Profesor sin permiso de edición); parseTeachers drops anyone else. */
async function getTeachers(client: MoodleClient, course: Course, warn: Warn): Promise<ParsedTeacher[]> {
  const byName = new Map<string, ParsedTeacher>();
  for (const roleid of [3, 4]) {
    try {
      const doc = await client.page(`/user/index.php?id=${course.id}&roleid=${roleid}&perpage=5000`);
      for (const t of parseTeachers(doc, course.id)) if (!byName.has(t.name)) byName.set(t.name, t);
    } catch (err) {
      warn(`teachers ${course.shortname}`, err);
    }
  }
  return [...byName.values()];
}

async function getMyGroups(client: MoodleClient, course: Course, warn: Warn): Promise<string[]> {
  try {
    return parseMyGroups(await client.page(`/user/view.php?course=${course.id}`));
  } catch (err) {
    warn(`groups ${course.shortname}`, err);
    return [];
  }
}

// ---------------------------------------------------------------- calendar

interface WsEvent {
  id: number;
  name: string;
  description?: string;
  eventtype: string;
  modulename?: string;
  timestart: number;
  timesort?: number;
  course?: { id: number };
  courseid?: number;
  url?: string;
}

async function getEvents(client: MoodleClient, warn: Warn): Promise<CalendarEvent[]> {
  const byId = new Map<number, CalendarEvent>();
  const add = (e: WsEvent) =>
    byId.set(e.id, {
      id: e.id,
      courseId: e.course?.id ?? e.courseid,
      name: htmlToText(e.name),
      type: e.eventtype,
      module: e.modulename || undefined,
      time: e.timesort ?? e.timestart,
      description: htmlToText(e.description ?? ""),
      url: e.url,
    });

  try {
    const data = await client.call<{ events: WsEvent[] }>("core_calendar_get_action_events_by_timesort", {
      timesortfrom: now() - 14 * 86400,
      timesortto: now() + 365 * 86400,
      limitnum: 50,
    });
    data.events.forEach(add);
  } catch (err) {
    warn("calendar action events", err);
  }
  try {
    const data = await client.call<{ events: WsEvent[] }>("core_calendar_get_calendar_upcoming_view", {
      courseid: 1,
      categoryid: 0,
    });
    data.events.forEach(add);
  } catch (err) {
    warn("calendar upcoming", err);
  }
  return [...byId.values()].sort((a, b) => a.time - b.time);
}
