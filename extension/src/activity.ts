// Full text of course activities that are not files: pages, links, quizzes, assignments, books,
// lessons... and of the course page itself (section summaries and labels, where teachers often put
// the syllabus, their names and the exam rules). Each one is stored as a plain-text "file" in the
// extension, so read_material / search_materials / "Mis apuntes" read it like any document.
// DOM helpers only (no fetching): collector.ts fetches the pages.
import type { Resource } from "../../shared/types.ts";

/** Longest text kept per activity (a whole book printed is the big case). */
export const TEXT_MAX_CHARS = 400_000;

/** Files are downloaded as files and forums are read post by post: every other module has its page read. */
const NOT_TEXT = new Set(["resource", "folder", "forum"]);
export const wantsText = (modname: string) => !NOT_TEXT.has(modname);

/** Page to read for an activity's full text, relative to the campus root. */
export function activityTextPath(modname: string, cmid: number): string {
  // A book's view.php shows one chapter; its print tool shows them all.
  if (modname === "book") return `/mod/book/tool/print/index.php?id=${cmid}`;
  // forceview: a link set to open directly would otherwise redirect off the campus.
  return `/mod/${modname}/view.php?id=${cmid}&forceview=1`;
}

/** File name the text is stored under. */
export const textFilename = (name: string) => `${name.replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 120) || "actividad"}.txt`;

/** The page's main content region (Boost / Classic themes), else the body. */
export function mainRegion(doc: Document): Element {
  return doc.querySelector("#region-main, [role=main]") ?? doc.body;
}

/**
 * Readable text of an element: block structure as line breaks, table cells separated by " | ",
 * links to other sites spelled out (a link activity's text is then its target), controls and
 * screen-reader-only duplicates dropped.
 */
export function elementText(el: Element, campusHost: string): string {
  const root = el.cloneNode(true) as Element;
  root.querySelectorAll("script, style, noscript, template, button, input, select, textarea, .sr-only, .visually-hidden, .accesshide, .nav-tabs").forEach((n) => n.remove());
  for (const a of root.querySelectorAll<HTMLAnchorElement>("a[href]")) {
    let href: URL;
    try {
      href = new URL(a.getAttribute("href")!, el.ownerDocument.baseURI);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(href.protocol) || href.host === campusHost) continue;
    const text = (a.textContent ?? "").trim();
    if (text !== href.href) a.append(` <${href.href}>`);
  }
  const doc = root.ownerDocument;
  root.querySelectorAll("br").forEach((br) => br.replaceWith(doc.createTextNode("\n")));
  root.querySelectorAll("td, th").forEach((c) => c.append(doc.createTextNode(" | ")));
  root.querySelectorAll("p, div, li, tr, dt, dd, h1, h2, h3, h4, h5, h6, section, article, header, footer, blockquote, pre, table").forEach((b) => {
    b.prepend(doc.createTextNode("\n"));
    b.append(doc.createTextNode("\n"));
  });
  const text = (root.textContent ?? "")
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").replace(/( \| )+$/, "").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text.length > TEXT_MAX_CHARS ? text.slice(0, TEXT_MAX_CHARS) : text;
}

/**
 * Files linked from an activity's text (an assignment's instructions PDF, a page's attachments), as
 * downloadable resources. Keyed on the path inside pluginfile.php, under the activity's cmid.
 */
export function linkedFiles(region: Element, base: Omit<Resource, "key" | "url" | "filename" | "modname">): Resource[] {
  const byKey = new Map<string, Resource>();
  for (const a of region.querySelectorAll<HTMLAnchorElement>('a[href*="/pluginfile.php/"]')) {
    let url: URL;
    try {
      url = new URL(a.href);
    } catch {
      continue;
    }
    url.searchParams.delete("forcedownload");
    // /pluginfile.php/<context>/<component>/<area>/<item...>/<file>
    const inner = /\/pluginfile\.php\/\d+(\/.+)$/.exec(url.pathname)?.[1];
    // The student's own submission is never stored (SPEC 2.2): only its file names, in submissionSummary.
    if (!inner || inner.startsWith("/assignsubmission_")) continue;
    const key = `${base.cmid}:file:${decodeURIComponent(inner)}`;
    if (byKey.has(key)) continue;
    const filename = decodeURIComponent(url.pathname.split("/").pop() ?? "file");
    const text = (a.textContent ?? "").trim();
    byKey.set(key, { ...base, key, modname: "activity-file", url: url.toString(), filename, name: `${base.name}: ${text && text !== filename ? text : filename}` });
  }
  return [...byKey.values()];
}

/** Rows of the student's own submission kept for the AI, by their label on the campus (Spanish and English). */
const SUBMISSION_ROWS: Record<string, string> = {
  "estado de la entrega": "Tu entrega",
  "submission status": "Tu entrega",
  "estado de la calificación": "Calificación",
  "grading status": "Calificación",
  "tiempo restante": "Tiempo restante",
  "time remaining": "Tiempo restante",
  "fecha de entrega": "Fecha de entrega",
  "due date": "Fecha de entrega",
  "fecha límite": "Fecha límite",
  "cut-off date": "Fecha límite",
  "última modificación": "Última modificación",
  "last modified": "Última modificación",
};
const FILES_ROW = new Set(["archivos enviados", "file submissions"]);

export interface SubmissionRow {
  label: string;
  value: string;
  /** Names of the files linked in the row (the student's submitted files). */
  files: string[];
}

/**
 * One line about the student's own submission (SPEC 2.2, 7.12): its status and the names of the files handed in,
 * never their content. Rows not listed above (online text, submission comments, anything new) are left out.
 */
export function submissionSummary(rows: SubmissionRow[]): string {
  const parts: string[] = [];
  for (const { label, value, files } of rows) {
    const key = label.replace(/\s+/g, " ").trim().toLowerCase();
    if (FILES_ROW.has(key)) {
      if (files.length) parts.push(`Archivos entregados: ${files.join(", ")}`);
      continue;
    }
    const name = SUBMISSION_ROWS[key];
    if (name && value) parts.push(`${name}: ${value}`);
  }
  return parts.join(" · ");
}

const SUBMISSION_TABLES = ".submissionstatustable, .submissionsummarytable";

/**
 * An assignment page without the student's own submission: a copy of the region with the submission tables removed
 * (so neither their text nor their files are read) and the summary line to add to the page text.
 */
export function withoutOwnSubmission(region: Element): { region: Element; summary: string } {
  if (!region.querySelector(SUBMISSION_TABLES)) return { region, summary: "" };
  const rows: SubmissionRow[] = [];
  for (const tr of region.querySelectorAll(".submissionstatustable tr, .submissionsummarytable tr")) {
    const files = [...tr.querySelectorAll<HTMLAnchorElement>('a[href*="/assignsubmission_file/"]')].map((a) => {
      const last = a.getAttribute("href")?.split("?")[0]?.split("/").pop() ?? "";
      try {
        return decodeURIComponent(last).normalize("NFC");
      } catch {
        return last;
      }
    });
    rows.push({
      label: tr.querySelector("th")?.textContent ?? "",
      value: (tr.querySelector("td")?.textContent ?? "").replace(/\s+/g, " ").trim(),
      files: [...new Set(files.filter(Boolean))],
    });
  }
  const copy = region.cloneNode(true) as Element;
  copy.querySelectorAll(SUBMISSION_TABLES).forEach((n) => n.remove());
  return { region: copy, summary: submissionSummary(rows) };
}

/** The annotator embeds the teacher's file in its script configuration, outside the page's links. */
export function pdfAnnotatorFile(doc: Document, activity: Resource): Resource | undefined {
  const origin = new URL(activity.url).origin;
  for (const script of doc.querySelectorAll("script")) {
    for (const match of (script.textContent ?? "").matchAll(/"fullurl"\s*:\s*("[^"]+")/g)) {
      try {
        const url = new URL(JSON.parse(match[1]!)); // JSON escapes the slashes in the address.
        if (url.origin !== origin || url.username || url.password) continue;
        const path = /^\/pluginfile\.php\/\d+(\/mod_pdfannotator\/content\/\d+\/)([^/]+)$/.exec(url.pathname);
        if (!path) continue;
        const filename = decodeURIComponent(path[2]!);
        if (/[\\/]/.test(filename)) continue;
        url.searchParams.delete("forcedownload");
        const key = `${activity.cmid}:file:${path[1]}${filename}`;
        return { ...activity, key, modname: "activity-file", url: url.toString(), filename: filename.normalize("NFC") };
      } catch {
        // Ignore malformed URLs or escapes and keep looking for a valid file.
      }
    }
  }
}

/** Target of a link activity, from its "click here" page (forceview). */
export function linkTarget(doc: Document): string | undefined {
  const a = doc.querySelector<HTMLAnchorElement>(".urlworkaround a[href], #region-main .urlembed a[href]");
  return a?.href || undefined;
}
