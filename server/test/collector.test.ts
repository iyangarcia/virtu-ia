import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { Resource, Snapshot } from "../../shared/types.ts";
import { needsDownload } from "../../extension/src/download.ts";

// Non-literal imports keep the extension's DOM types out of the server tsconfig.
const src = "../../extension/src";
const { collect } = await import(`${src}/collector.ts`);
const { MoodleClient } = await import(`${src}/moodle.ts`);
const fixture = "./fixtures/campus/routes.mjs";
const { ws } = await import(fixture);

// Minimal DOM for course links. The title container comes before the heading in document order.
function courseLink(path: string, attribute = "", heading = "", controls = "") {
  const section = {
    getAttribute: (name: string) => name === "data-sectionname" ? attribute : null,
    querySelector(selector: string) {
      if (selector.includes("section_title")) return { textContent: controls };
      return selector === ".sectionname" && heading ? { textContent: heading } : null;
    },
  };
  return {
    href: `https://campus.test${path}`,
    textContent: "Material",
    childNodes: [{ textContent: "Material" }],
    querySelector: () => null,
    closest: (selector: string) => selector.includes("section") ? section : null,
  };
}

async function collectSections(t: TestContext, state: "ok" | "unavailable" | "invalid" = "ok") {
  const topics = courseLink("/mod/assign/view.php?id=31", " PLANIFICACIÓN ", "Otro título", "Seleccionar sección PLANIFICACIÓN Colapsar Expandir Colapsar todo");
  const heading = courseLink("/mod/quiz/view.php?id=32", "", " Prácticas ", "Select section Prácticas Collapse Expand");
  const empty = courseLink("/mod/quiz/view.php?id=33", "", "", "Select section Collapse Expand");
  const tab = courseLink("/course/view.php?id=7&section=1");
  const onetopic = courseLink("/mod/quiz/view.php?id=21");
  // Section id 21 and cmid 21 deliberately refer to different sections.
  const file = courseLink("/pluginfile.php/999/course/section/21/guia.pdf", "", "Otra sección");
  const rows = [13, 14].map((id, i) => ({
    querySelector: (selector: string) => selector === "td" ? { textContent: i ? "" : "Tabla" } : courseLink(`/mod/resource/view.php?id=${id}`),
  }));
  const globals = globalThis as Record<string, unknown>;
  globals.Element = class {};
  globals.DOMParser = class {
    parseFromString(path: string) {
      const main = path === "/course/view.php?id=7";
      const second = path === "/course/view.php?id=7&section=1";
      const body = {
        textContent: path,
        querySelector: () => null,
        cloneNode: () => ({ textContent: path, querySelectorAll: () => [] }),
        querySelectorAll: (selector: string) => selector.includes("/mod/") ? (main ? [topics, heading, empty] : second ? [onetopic] : []) : [],
      };
      return {
        body, querySelector: () => null, createElement: () => ({}), head: { prepend() {} },
        querySelectorAll(selector: string) {
          if (main && selector.includes("course/view.php")) return [tab];
          if (second && selector.includes("/course/section/")) return [file];
          if (path === "/course/resources.php?id=7" && selector.includes("tbody tr")) return rows;
          return [];
        },
      };
    }
  };
  t.after(() => { delete globals.DOMParser; delete globals.Element; });
  const requests: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: { body: string }) => {
    const { pathname, search, searchParams } = new URL(url);
    const method = searchParams.get("info");
    if (!method) return new Response(pathname + search);
    if (method === "core_courseformat_get_state") {
      requests.push(JSON.parse(init.body)[0].args);
      if (state === "unavailable") return Response.json([{ error: true, exception: { errorcode: "servicenotavailable" } }]);
      if (state === "invalid") return Response.json([{ error: false, data: "contenido del curso" }]);
    }
    return Response.json([{ error: false, data: ws[method] }]);
  });
  const client = new MoodleClient({ wwwroot: "https://campus.test", sesskey: "x" });
  const snapshot: Snapshot = await collect(client, { courseScope: "inprogress", replyWindowDays: 7, onProgress: () => undefined });
  assert.deepEqual(requests, [{ courseid: 7 }]);
  return { sections: new Map(snapshot.resources.map((r) => [r.key, r.section])), warnings: snapshot.warnings };
}

test("course state labels Onetopic links, section files by id and resources.php rows without discovering activities", async (t) => {
  const { sections, warnings } = await collectSections(t);
  assert.deepEqual(warnings, []);
  assert.equal(sections.get("21:link"), "Tema 1");
  assert.equal(sections.get("section21:/guia.pdf"), "General");
  assert.equal(sections.get("13:/"), "General");
  assert.equal(sections.get("14:/"), "Tabla", "an unmapped row inherits the table heading");
  assert.equal(sections.get("31:link"), "PLANIFICACIÓN");
  assert.equal(sections.has("22:link"), false, "state alone does not add an assignment");
});

test("unavailable course state warns and uses data-sectionname, then .sectionname, never header controls", async (t) => {
  const { sections, warnings } = await collectSections(t, "unavailable");
  assert.deepEqual(warnings, ["core_courseformat_get_state: not available on this site"]);
  assert.equal(sections.get("31:link"), "PLANIFICACIÓN");
  assert.equal(sections.get("32:link"), "Prácticas");
  assert.equal(sections.get("33:link"), "");
  assert.equal(sections.get("21:link"), "");
  assert.equal(sections.get("section21:/guia.pdf"), "Otra sección");
  assert.equal(sections.get("13:/"), "Tabla");
});

test("malformed course state falls back to HTML without exposing the response in warnings", async (t) => {
  const { sections, warnings } = await collectSections(t, "invalid");
  assert.deepEqual(warnings, ["sections DCI (WS): Respuesta no válida"]);
  assert.equal(sections.get("31:link"), "PLANIFICACIÓN");
  assert.equal(sections.get("section21:/guia.pdf"), "Otra sección");
});

test("PDF annotators found on the course page yield only the teacher's PDF, never viewer text", async (t) => {
  const client = new MoodleClient({ wwwroot: "https://campus.test", sesskey: "x" });
  const name = "GUÍA DOCENTE 2026-2027";
  const scripts: Record<string, string> = {
    31: String.raw`viewer.init({"annotatorid":"42","fullurl":"https:\/\/campus.test\/pluginfile.php\/555\/mod_pdfannotator\/content\/1\/Gui%CC%81a%20docente.pdf?forcedownload=1"});`,
    32: "var viewer = {};",
    33: '{"fullurl":"https://campus.test.example/pluginfile.php/555/mod_pdfannotator/content/1/other.pdf"}',
    34: '{"fullurl":"https://campus.test/pluginfile.php/555/mod_pdfannotator/comments/1/other.pdf"}',
    35: '{"fullurl":"https://campus.test/pluginfile.php/555/mod_pdfannotator/content/1/bad%.pdf"}',
  };
  const links = Object.keys(scripts).map((id) => ({
    href: client.absolute(`/mod/pdfannotator/view.php?id=${id}`),
    childNodes: [{ textContent: name }],
    closest: () => ({ getAttribute: () => null, querySelector: () => ({ textContent: "General" }) }),
    querySelector: () => null,
  }));
  const globals = globalThis as Record<string, unknown>;
  globals.Element = class {};
  globals.DOMParser = class {
    parseFromString(text: string) {
      return { body: { textContent: text }, querySelectorAll: () => [] };
    }
  };
  t.after(() => { delete globals.Element; delete globals.DOMParser; });
  const visited: string[] = [];
  client.call = async (method: string) => ws[method];
  client.page = async (path: string) => {
    const url = new URL(path, client.wwwroot);
    const viewer = url.pathname === "/mod/pdfannotator/view.php";
    const id = url.searchParams.get("id")!;
    if (viewer) visited.push(id);
    const body = {
      textContent: viewer ? "Preguntas de la página: comentario privado" : "",
      querySelectorAll: (selector: string) => url.pathname === "/course/view.php" && selector.includes("/mod/") ? links : [],
      cloneNode() { return this; },
    };
    return {
      body, querySelector: () => null,
      querySelectorAll: (selector: string) => viewer && selector === "script" ? [{ textContent: scripts[id] }] : [],
    };
  };
  const texts: string[] = [];
  const snapshot: Snapshot = await collect(client, {
    courseScope: "inprogress", replyWindowDays: 7, onProgress: () => undefined,
    onText: (r: Resource) => texts.push(r.key),
  });
  assert.deepEqual(visited, Object.keys(scripts));
  assert.deepEqual(snapshot.warnings, []);
  assert.deepEqual(texts, []);
  assert.deepEqual(snapshot.resources, [{
    key: "31:file:/mod_pdfannotator/content/1/Gui\u0301a docente.pdf",
    cmid: 31, courseId: 7, section: "General", name, modname: "activity-file",
    url: "https://campus.test/pluginfile.php/555/mod_pdfannotator/content/1/Gui%CC%81a%20docente.pdf",
    filename: "Guía docente.pdf",
  }]);
  assert.equal(needsDownload(snapshot.resources[0]!, {}, 40 * 1024 * 1024), true);
});

for (const status of [404, 500]) {
  test(`grade report HTTP ${status} returns no grades ${status === 404 ? "without" : "with"} a warning`, async (t) => {
    // Only the grade report fails. The other pages are empty.
    const globals = globalThis as Record<string, unknown>;
    globals.DOMParser = class {
      parseFromString(text: string) {
        const body = { textContent: text, querySelectorAll: () => [], cloneNode() { return this; } };
        return { body, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({}), head: { prepend() {} } };
      }
    };
    t.after(() => { delete globals.DOMParser; });
    t.mock.method(globalThis, "fetch", async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      const method = searchParams.get("info");
      if (method) return Response.json([{ error: false, data: ws[method] }]);
      return new Response("", { status: pathname === "/grade/report/user/index.php" ? status : 200 });
    });

    const client = new MoodleClient({ wwwroot: "https://campus.test", sesskey: "x" });
    const snapshot: Snapshot = await collect(client, { courseScope: "inprogress", replyWindowDays: 7, grades: true, onProgress: () => undefined });
    assert.deepEqual(snapshot.grades, []);
    assert.deepEqual(snapshot.warnings, status === 404 ? [] : ["grades DCI: GET /grade/report/user/index.php?id=7: HTTP 500"]);
  });
}

const groupSelector = (selected: number, groups = [10, 20, 30]) =>
  `<form>Grupos separados<select name="group">${groups.map((g) =>
    `<option value="${g}"${g === selected ? " selected" : ""}>Grupo ${g}</option>`).join("")}</select></form>`;

const discussions = (ids: number[], dated = false) => `<table>${ids.map((d) =>
  `<tr><td><a href="discuss.php?d=${d}">Debate ${d}</a></td>
   <td>${dated ? `<time id="time-modified-${d}" data-timestamp="${1700000000 - d}"></time>` : ""}</td></tr>`).join("")}</table>`;

// Only the parts of the forum index, group selector, discussion rows and pager used by collect.
function forumDocument(html: string) {
  const body = { textContent: html, querySelectorAll: () => [], cloneNode() { return this; } };
  const links = (fragment: string) => [...fragment.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map(([, href, textContent]) =>
    ({ href: new URL(href!, "https://campus.test/mod/forum/").href, textContent }));
  return {
    body, createElement: () => ({}), head: { prepend() {} },
    querySelector(selector: string) {
      if (selector !== 'select[name="group"]' || !html.includes('<select name="group">')) return null;
      const options = [...html.matchAll(/<option value="(\d+)"( selected)?>/g)].map(([, value, selected]) => ({ value, selected }));
      return { options, value: (options.find((o) => o.selected) ?? options[0])?.value };
    },
    querySelectorAll(selector: string) {
      if (selector.includes("table.generaltable a")) return links(html);
      if (selector.includes(".pagination") && html.includes('class="pagination"')) return links(html.match(/<ul.*?<\/ul>/s)?.[0] ?? "");
      if (selector.includes("nav ")) return links(html.match(/<nav>.*?<\/nav>/s)?.[0] ?? "");
      if (!selector.includes("discuss.php?d=")) return [];
      return [...html.matchAll(/<tr>.*?<\/tr>/gs)].flatMap(([row]) => {
        const timestamp = /data-timestamp="(\d+)"/.exec(row)?.[1];
        const time = timestamp ? { getAttribute: (name: string) => name === "data-timestamp" ? timestamp : null } : null;
        return links(row).map((a) => ({ ...a, closest: () => ({ querySelector: () => time }) }));
      });
    },
  };
}

async function collectForums(t: TestContext, lists: Record<string, string>, forums = [5]) {
  const requests: string[] = [];
  const globals = globalThis as Record<string, unknown>;
  globals.DOMParser = class { parseFromString = forumDocument; };
  t.after(() => { delete globals.DOMParser; });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { pathname, search, searchParams } = new URL(url);
    const method = searchParams.get("info");
    if (method === "mod_forum_get_discussion_posts") {
      const id = JSON.parse(String(init.body))[0].args.discussionid;
      const post = { id, subject: "Duda", message: "Texto", author: { id: 33, fullname: "Estudiante de prueba" }, timecreated: 1 };
      return Response.json([{ error: false, data: { posts: [post] } }]);
    }
    if (method) return Response.json([{ error: false, data: ws[method] }]);
    if (pathname === "/mod/forum/index.php") {
      return new Response(`<table class="generaltable">${forums.map((f) =>
        `<tr><td><a href="view.php?f=${f}">Dudas</a></td></tr>`).join("")}</table>`);
    }
    if (pathname === "/mod/forum/view.php") {
      requests.push(search);
      return new Response(lists[search], { status: search in lists ? 200 : 500 });
    }
    return new Response("");
  });
  const client = new MoodleClient({ wwwroot: "https://campus.test", sesskey: "x" });
  const snapshot: Snapshot = await collect(client, { courseScope: "inprogress", replyWindowDays: 7, onProgress: () => undefined });
  return { requests, snapshot, ids: snapshot.posts.map((p) => p.discussionId) };
}

test("separate groups contribute each discussion once and the remembered group is restored last", async (t) => {
  const { requests, snapshot, ids } = await collectForums(t, {
    "?f=5": groupSelector(20) + discussions([2, 3]),
    "?f=5&group=10": discussions([1, 2]),
    "?f=5&group=20": discussions([2, 3]),
    "?f=5&group=30": discussions([4, 1]),
  });
  assert.deepEqual(requests, ["?f=5", "?f=5&group=10", "?f=5&group=20", "?f=5&group=30", "?f=5&group=20"]);
  assert.deepEqual(ids, [1, 2, 3, 4]);
  assert.ok(snapshot.posts.every((p) => p.author === "Participante" && !("authorId" in p)));
  assert.deepEqual(snapshot.warnings, []);
});

test("visible groups: «Todos los participantes» is read alone, then the remembered group is restored", async (t) => {
  const { requests, ids } = await collectForums(t, {
    "?f=5": groupSelector(10, [0, 10, 20]) + discussions([1]),
    "?f=5&group=0": discussions([1, 2, 3]),
    "?f=5&group=10": discussions([1]),
  });
  assert.deepEqual(requests, ["?f=5", "?f=5&group=0", "?f=5&group=10"]);
  assert.deepEqual([...ids].sort(), [1, 2, 3]);
});

test("a single page without a group selector needs one list request and keeps the first 50 unique discussions", async (t) => {
  const ordered = Array.from({ length: 55 }, (_, i) => 70 - i);
  const { requests, ids } = await collectForums(t, { "?f=5": discussions([70, ...ordered]) });
  assert.deepEqual(requests, ["?f=5"]);
  assert.deepEqual(ids, ordered.slice(0, 50));
});

test("an ungrouped forum follows its own pager and keeps first-seen order with incomplete times", async (t) => {
  const { requests, ids, snapshot } = await collectForums(t, {
    "?f=5": discussions([8, 9], true) + '<nav><a href="view.php?f=5&page=1">2</a></nav>',
    "?f=5&page=1": discussions([3]) + discussions([1], true) + `<nav><a href="view.php?f=5&page=0">1</a>
      <a href="https://elsewhere.test/mod/forum/view.php?f=5&page=2">Otro sitio</a>
      <a href="/course/view.php?f=5&page=2">Asignatura</a></nav>`,
  });
  assert.deepEqual(requests, ["?f=5", "?f=5&page=1"]);
  assert.deepEqual(ids, [8, 9, 3, 1]);
  assert.deepEqual(snapshot.warnings, []);
});

test("each group follows forward paging links once, even when Moodle omits the group", async (t) => {
  const pager = `<nav><a href="view.php?f=9&page=3">Otro foro</a><a href="view.php?f=5&page=2">3</a>
    <a href="view.php?f=5&page=1">2</a><a href="view.php?f=5&page=1">Siguiente</a></nav>`;
  const { requests, ids } = await collectForums(t, {
    "?f=5": groupSelector(20, [10, 20]),
    "?f=5&group=10": discussions([1]) + pager,
    "?f=5&group=10&page=1": discussions([1, 2]) + pager,
    "?f=5&group=10&page=2": discussions([3]) + pager,
    "?f=5&group=20": discussions([4]) + '<ul class="pagination"><li><a href="view.php?id=99&p=1">2</a></li></ul>',
    "?f=5&group=20&p=1": discussions([5]),
  });
  assert.deepEqual(requests, ["?f=5", "?f=5&group=10", "?f=5&group=10&page=1", "?f=5&group=10&page=2", "?f=5&group=20", "?f=5&group=20&p=1"]);
  assert.deepEqual(ids, [1, 2, 3, 4, 5]);
});

test("the 50 newest discussions by last post are chosen across all groups", async (t) => {
  const newest = Array.from({ length: 55 }, (_, i) => i + 1);
  const { ids } = await collectForums(t, {
    "?f=5": groupSelector(30),
    "?f=5&group=10": discussions(newest.slice(25), true),
    "?f=5&group=20": discussions(newest.slice(10, 26), true),
    "?f=5&group=30": discussions(newest.slice(0, 10), true),
  });
  assert.deepEqual(ids, newest.slice(0, 50));
});

test("a failed group read still restores the original selection and uses the existing forum warning", async (t) => {
  const { requests, ids, snapshot } = await collectForums(t, {
    "?f=5": groupSelector(10, [10, 20]),
    "?f=5&group=10": discussions([1]),
  });
  assert.deepEqual(requests, ["?f=5", "?f=5&group=10", "?f=5&group=20", "?f=5&group=10"]);
  assert.deepEqual(ids, [1]);
  assert.deepEqual(snapshot.warnings, ["forum Dudas (HTML): GET /mod/forum/view.php?f=5&group=20: HTTP 500"]);
});

test("another forum in the course only reads the selection once the first forum has restored it", async (t) => {
  const { requests } = await collectForums(t, {
    "?f=5": groupSelector(10, [10, 20]),
    "?f=5&group=10": "",
    "?f=5&group=20": "",
    "?f=6": "",
  }, [5, 6]);
  assert.deepEqual(requests, ["?f=5", "?f=5&group=10", "?f=5&group=20", "?f=5&group=10", "?f=6"]);
});
