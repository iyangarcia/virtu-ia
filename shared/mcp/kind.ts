import type { StoredFile } from "./store.ts";

// Which extractor a stored file needs. Kept apart from extract.ts (which pulls in unpdf) so the
// "Mis apuntes" page can filter files without bundling the PDF parser.

/** Extension of the last path segment, with the dot ("" if none), like node:path's extname. */
export function extname(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot) : "";
}

export type FileKind = "pdf" | "pptx" | "docx" | "xlsx" | "odt" | "odp" | "ods" | "html" | "text" | "other";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const ODF_MIME = "application/vnd.oasis.opendocument.";

/**
 * Plain text and code: every text and code type the extension downloads (extension/src/readable.ts
 * READABLE_EXT, "text" and "code"), so a stored file is never unreadable for the AI (SPEC 3.2).
 */
const TEXT_EXT = new Set(
  [
    "txt", "md", "csv", "tsv", "json", "xml", "html", "htm", "tex", "bib", "log", "yaml", "yml",
    "c", "h", "cc", "cpp", "hpp", "cs", "java", "kt", "py", "ipynb", "js", "mjs", "ts", "sql", "r", "m",
    "sh", "bat", "ps1", "php", "rb", "go", "rs", "swift", "css", "scss", "asm", "s", "pl", "hs", "scala",
  ].map((e) => `.${e}`),
);

export function kindOf(f: Pick<StoredFile, "path" | "contentType">): FileKind {
  const ext = extname(f.path).toLowerCase();
  if (ext === ".pdf" || f.contentType.includes("pdf")) return "pdf";
  // .ppsx is a .pptx that opens as a slide show: the same package.
  if (ext === ".pptx" || ext === ".ppsx") return "pptx";
  if (ext === ".docx") return "docx";
  // .xlsm is the same package with macros; the old binary .doc, .ppt and .xls stay "other".
  if (ext === ".xlsx" || ext === ".xlsm" || f.contentType === XLSX_MIME) return "xlsx";
  // LibreOffice (OpenDocument): by extension, or by type for files the campus sends without one.
  if (ext === ".odt" || f.contentType.startsWith(`${ODF_MIME}text`)) return "odt";
  if (ext === ".odp" || f.contentType.startsWith(`${ODF_MIME}presentation`)) return "odp";
  if (ext === ".ods" || f.contentType.startsWith(`${ODF_MIME}spreadsheet`)) return "ods";
  // Teachers' HTML files (guides, notes): only their text goes to the AI, not the markup.
  if (ext === ".html" || ext === ".htm" || f.contentType.startsWith("text/html")) return "html";
  if (TEXT_EXT.has(ext)) return "text";
  if (f.contentType.startsWith("text/")) return "text";
  return "other";
}
