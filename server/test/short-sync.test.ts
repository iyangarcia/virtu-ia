// The short read (SPEC 3.1): the campus says what changed since the last sync, and only that is read again.
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ForumPost, Resource, Snapshot } from "../../shared/types.ts";
import { changesSince, finishedRead, FULL_READ_EVERY_MS, fullReadDue, wantsFullRead } from "../../extension/src/sync-mode.ts";

// Non-literal imports keep the extension's DOM types out of the server tsconfig.
const src = "../../extension/src";
const { collect } = await import(`${src}/collector.ts`);
const { MoodleClient, MoodleError } = await import(`${src}/moodle.ts`);
const fixture = "./fixtures/campus/routes.mjs";
const { ws } = await import(fixture);

const DAY = 24 * 3600_000;
const NOW = 1_800_000_000_000;

test("full or short read: first sync and updates read everything; the button reads short; the automatic sync reads all every 3 days", () => {
  const last = { startedAt: NOW - DAY, fullAt: NOW - 4 * DAY, version: "0.5.0" };
  assert.equal(wantsFullRead(undefined, "0.5.0", false, NOW), true, "first sync");
  assert.equal(wantsFullRead({ ...last, version: "0.4.0" }, "0.5.0", false, NOW), true, "after an update");
  assert.equal(wantsFullRead(last, "0.5.0", false, NOW), false, "«Actualizar ahora» does the short read");
  assert.equal(wantsFullRead(last, "0.5.0", true, NOW), true, "automatic sync, 4 days after the full read");
  assert.equal(wantsFullRead({ ...last, fullAt: NOW - DAY }, "0.5.0", true, NOW), false, "automatic sync, 1 day after");
  assert.equal(fullReadDue({ ...last, fullAt: NOW - FULL_READ_EVERY_MS }, "0.5.0", NOW), true);
  assert.equal(fullReadDue({ ...last, fullAt: NOW - FULL_READ_EVERY_MS + 1 }, "0.5.0", NOW), false);
});

test("a finished sync is remembered; the next one asks from an hour before it started", () => {
  const last = { startedAt: NOW - DAY, fullAt: NOW - 2 * DAY, version: "0.5.0" };
  assert.deepEqual(finishedRead(last, NOW, false, "0.5.0"), { startedAt: NOW, fullAt: NOW - 2 * DAY, version: "0.5.0" });
  assert.deepEqual(finishedRead(last, NOW, true, "0.5.0"), { startedAt: NOW, fullAt: NOW, version: "0.5.0" });
  assert.deepEqual(finishedRead(undefined, NOW, false, "0.5.0"), { startedAt: NOW, fullAt: NOW, version: "0.5.0" });
  assert.equal(changesSince(last), (NOW - DAY - 3600_000) / 1000);
});

// ---------------------------------------------------------------- collect() with a fake campus

const COURSE = 7;
const res = (r: Partial<Resource> & Pick<Resource, "key" | "cmid" | "modname">): Resource =>
  ({ courseId: COURSE, section: "Antigua", name: "Apuntes", url: `https://campus.test/x/${r.key}`, ...r });
const post = (id: number, discussionId: number): ForumPost =>
  ({ id, discussionId, courseId: COURSE, forumName: "Nombre antiguo", subject: `Aviso ${id}`, author: "Participante", created: 1, message: "antes", url: `u${id}` });

/** What the last sync read: a page (40) with a file, another page (41), a folder (30) and two debates (500, 501). */
const previousSnapshot: Snapshot = {
  syncedAt: 1, siteUrl: "https://campus.test",
  courses: [{ id: COURSE, shortname: "DCI", fullname: "Derecho Civil I", url: "https://campus.test/course/view.php?id=7" }],
  resources: [
    res({ key: "40:link", cmid: 40, modname: "page", filename: "Apuntes.txt" }),
    res({ key: "40:file:/mod_page/content/3/tema1.pdf", cmid: 40, modname: "activity-file", filename: "tema1.pdf" }),
    res({ key: "41:link", cmid: 41, modname: "page", name: "Prácticas", filename: "Prácticas.txt" }),
    res({ key: "30:/a.pdf", cmid: 30, modname: "folder", name: "Carpeta", filename: "a.pdf" }),
    // A section file with the same number as a module: never taken for module 40.
    res({ key: "section40:/guia.pdf", cmid: 40, modname: "section-file", filename: "guia.pdf" }),
  ],
  posts: [post(1, 500), post(2, 501)],
  assignments: [], events: [], warnings: [],
};

type Changes = Array<{ contextlevel: string; id: number; updates: Array<{ name: string; itemids?: number[] }> }> | "error";

/** short: a short read; full: a full read with an earlier sync to ask from; first: the first sync on this version. */
async function shortRead(t: TestContext, changes: Changes, mode: "short" | "full" | "first" = "short") {
  const globals = globalThis as Record<string, unknown>;
  globals.Element = class {};
  globals.DOMParser = class {
    parseFromString(text: string) {
      return { body: { textContent: text }, querySelectorAll: () => [] };
    }
  };
  t.after(() => { delete globals.Element; delete globals.DOMParser; });

  const client = new MoodleClient({ wwwroot: "https://campus.test", sesskey: "x" });
  const pages: string[] = [];
  const fetchedDiscussions: number[] = [];
  let askedChanges = false;
  client.call = async (method: string, args: Record<string, unknown>) => {
    if (method === "core_course_get_updates_since") {
      askedChanges = true;
      assert.deepEqual(args, { courseid: COURSE, since: 1000 });
      if (changes === "error") throw new MoodleError("Error reading from database", "dmlreadexception");
      return { instances: changes, warnings: [] };
    }
    if (method === "mod_forum_get_discussion_posts") {
      const d = Number(args.discussionid);
      fetchedDiscussions.push(d);
      return { posts: [{ id: d * 10, subject: "Nuevo", message: "después", timecreated: 2, author: { fullname: "Profesora" } }] };
    }
    if (method === "core_courseformat_get_state") return JSON.stringify({ section: [], cm: [] });
    return ws[method];
  };
  const link = (href: string, text = "") => ({ href: `https://campus.test${href}`, textContent: text, closest: () => null });
  const rows = [
    { section: "Tema 1", a: link("/mod/page/view.php?id=40", "Apuntes") },
    { section: "", a: link("/mod/page/view.php?id=41", "Prácticas") },
    { section: "", a: link("/mod/folder/view.php?id=30", "Carpeta") },
    { section: "", a: link("/mod/resource/view.php?id=50", "Tema 2") },
  ].map(({ section, a }) => ({ querySelector: (s: string) => (s === "td" ? { textContent: section } : a) }));
  client.page = async (path: string) => {
    pages.push(path);
    const { pathname } = new URL(path, client.wwwroot);
    const all = (s: string): unknown[] => {
      if (pathname === "/course/resources.php" && s.includes("tbody tr")) return rows;
      if (pathname === "/mod/forum/index.php" && s.includes("view.php?f=")) return [link("/mod/forum/view.php?f=5", "Novedades")];
      if (pathname === "/mod/forum/view.php" && s.includes("discuss.php?d=")) return [link("/mod/forum/discuss.php?d=500"), link("/mod/forum/discuss.php?d=501")];
      if (pathname === "/mod/folder/view.php" && s.includes("pluginfile")) return [link("/pluginfile.php/9/mod_folder/content/2/a.pdf")];
      if (pathname === "/course/view.php" && s.includes("/course/section/")) return [link("/pluginfile.php/9/course/section/77/guia.pdf")];
      return [];
    };
    const body = { textContent: pathname === "/mod/page/view.php" ? `Texto de ${path}` : "", querySelector: () => null, querySelectorAll: () => [], cloneNode() { return this; }, ownerDocument: { baseURI: client.wwwroot } };
    return { body, querySelector: () => null, querySelectorAll: all };
  };

  const texts: string[] = [];
  const checks: string[] = [];
  const snapshot: Snapshot = await collect(client, {
    courseScope: "inprogress", replyWindowDays: 7, onProgress: () => undefined,
    onText: (r: Resource) => texts.push(r.key),
    onCheck: (key: string) => checks.push(key),
    ...(mode === "short" ? { previous: { since: 1000, snapshot: previousSnapshot } } : mode === "full" ? { changesSince: 1000 } : {}),
  });
  return { snapshot, pages, fetchedDiscussions, texts, checks: checks.sort(), askedChanges, resources: new Map(snapshot.resources.map((r) => [r.key, r])) };
}

test("short read: only the changed activity and the debate with new messages are read; the rest keeps what the last sync read", async (t) => {
  const { snapshot, pages, fetchedDiscussions, texts, resources } = await shortRead(t, [
    { contextlevel: "module", id: 41, updates: [{ name: "configuration" }] },
    { contextlevel: "module", id: 60, updates: [{ name: "discussions", itemids: [501] }] },
  ]);
  assert.ok(pages.includes("/mod/page/view.php?id=41&forceview=1"), "the changed page is read");
  assert.ok(!pages.some((p) => p.startsWith("/mod/page/view.php?id=40")), "the unchanged page is not");
  assert.ok(!pages.some((p) => p.startsWith("/mod/folder/")), "the unchanged folder is not");
  assert.deepEqual(texts, ["41:link"]);
  assert.deepEqual(fetchedDiscussions, [501]);

  // Kept from the last sync, in the section the course lists them in today.
  assert.equal(resources.get("40:link")?.section, "Tema 1");
  assert.equal(resources.get("40:file:/mod_page/content/3/tema1.pdf")?.section, "Tema 1");
  assert.equal(resources.get("30:/a.pdf")?.section, "Tema 1");
  assert.equal(resources.has("section40:/guia.pdf"), false, "a section file is not part of module 40");
  assert.deepEqual(snapshot.posts.map((p) => [p.id, p.forumName, p.message]), [[1, "Novedades", "antes"], [5010, "Novedades", "después"]]);
  assert.deepEqual(snapshot.warnings, []);
});

test("short read: a course without debate changes doesn't open its forums", async (t) => {
  const { snapshot, pages, fetchedDiscussions } = await shortRead(t, []);
  assert.ok(!pages.some((p) => p.startsWith("/mod/forum/view.php")));
  assert.deepEqual(fetchedDiscussions, []);
  assert.deepEqual(snapshot.posts.map((p) => p.id), [1, 2]);
});

test("short read: a forum change without debate ids reads the course's debates as before", async (t) => {
  const { fetchedDiscussions } = await shortRead(t, [{ contextlevel: "module", id: 60, updates: [{ name: "discussions" }] }]);
  assert.deepEqual(fetchedDiscussions, [500, 501]);
});

test("short read: if the campus can't say what changed in a course, the course is read in full, without a warning", async (t) => {
  const { snapshot, pages, fetchedDiscussions, texts } = await shortRead(t, "error");
  assert.ok(pages.includes("/mod/page/view.php?id=40&forceview=1"));
  assert.ok(pages.includes("/mod/folder/view.php?id=30"));
  assert.deepEqual(texts, ["40:link", "41:link"]);
  assert.deepEqual(fetchedDiscussions, [500, 501]);
  assert.deepEqual(snapshot.warnings, []);
});

// ---------------------------------------------------------------- replaced files (SPEC 7.13): which headers are checked

test("short read: only the files of modules the campus says changed are checked; never section files", async (t) => {
  const { checks } = await shortRead(t, [
    { contextlevel: "module", id: 50, updates: [{ name: "contentfiles" }] },
    { contextlevel: "module", id: 30, updates: [{ name: "configuration" }, { name: "contentfiles", itemids: [7] }] },
    { contextlevel: "module", id: 41, updates: [{ name: "configuration" }] },
  ]);
  assert.deepEqual(checks, ["30:/a.pdf", "50:/"]);
});

test("full read: section files and the files the campus says changed; the other loose files are not", async (t) => {
  const { checks, askedChanges } = await shortRead(t, [{ contextlevel: "module", id: 30, updates: [{ name: "contentfiles" }] }], "full");
  assert.equal(askedChanges, true);
  assert.deepEqual(checks, ["30:/a.pdf", "section77:/guia.pdf"]);
});

test("full read in a course whose change list fails, or the first sync on this version: every campus file is checked", async (t) => {
  const failed = await shortRead(t, "error", "full");
  assert.deepEqual(failed.checks, ["30:/a.pdf", "50:/", "section77:/guia.pdf"]);
  const first = await shortRead(t, [], "first");
  assert.equal(first.askedChanges, false);
  assert.deepEqual(first.checks, ["30:/a.pdf", "50:/", "section77:/guia.pdf"]);
});
