import { unzipSync } from "fflate";
import { getDocumentProxy } from "unpdf";
import { MAX_RESPONSE_BYTES } from "../relay.ts";
import { UserError } from "./common.ts";
import { extname, kindOf } from "./kind.ts";
import type { DataStore, StoredFile } from "./store.ts";

// get_file and view_pages: for studying what the text leaves out (diagrams, circuits, formulas,
// scans). get_file sends the stored file as it is; view_pages sends single pages as pictures:
// a PDF page drawn whole, or the pictures inside a PowerPoint slide or a Word document.
// Both answer through the relay, whose answers are capped at MAX_RESPONSE_BYTES; base64 makes a
// file a third bigger, so what fits is about three quarters of that.

export type AttachContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };

/** Biggest file (or set of pictures) sent in one answer: base64 of it, plus the JSON around it, fits the relay cap. */
export const MAX_SEND_BYTES = Math.floor((MAX_RESPONSE_BYTES * 3) / 4) - 256 * 1024;
/** Most pages or pictures per view_pages call: each one costs the student's AI limit like a photo. */
export const MAX_VIEW_PAGES = 5;
/** Width a PDF page is drawn at: big enough to read a slide's small print and a circuit's labels. */
const PAGE_WIDTH_PX = 1400;
const JPEG_QUALITY = 0.8;

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };
const imageTypeOf = (name: string) => IMAGE_TYPES[extname(name).toLowerCase()];

const mb = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const header = (f: StoredFile) => `# ${f.resource.name} — ${f.resource.filename ?? f.path.split("/").pop()}`;

function tooBig(f: StoredFile, what: string): AttachContent[] {
  return [
    {
      type: "text",
      text: `${header(f)}\n${what} is ${mb(f.size)}, and the most that can be sent in one answer is ${mb(MAX_SEND_BYTES)}. Tell the student. Use read_material for its text, or view_pages for single pages; the student can also open it in «Mis apuntes» and drag it into this chat.`,
    },
  ];
}

/** The stored file as it is (get_file): an image as a picture, anything else as an embedded file. */
export async function fileContent(store: DataStore, f: StoredFile): Promise<AttachContent[]> {
  if (f.size > MAX_SEND_BYTES) return tooBig(f, "This file");
  const data = toBase64(await store.bytes(f));
  const image = imageTypeOf(f.path) ?? (IMAGE_TYPES[`.${f.contentType.split("/")[1]}`] && f.contentType.startsWith("image/") ? f.contentType : undefined);
  const line: AttachContent = { type: "text", text: `${header(f)}\n${f.contentType}, ${mb(f.size)}. The whole file follows.` };
  if (image) return [line, { type: "image", data, mimeType: image }];
  return [line, { type: "resource", resource: { uri: `virtuia://file/${encodeURIComponent(f.key)}`, mimeType: f.contentType, blob: data } }];
}

/** "12", "10-13", "1,3,5-6" → sorted page numbers; at most MAX_VIEW_PAGES. */
export function parsePages(spec: string): number[] {
  const out = new Set<number>();
  for (const part of spec.split(",").map((p) => p.trim()).filter(Boolean)) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!m) throw new UserError(`Can't read the pages "${spec}". Write them like "12", "10-13" or "2,5".`);
    const a = Number(m[1]);
    const b = m[2] === undefined ? a : Number(m[2]);
    if (a < 1 || b < a) throw new UserError(`Can't read the pages "${spec}": pages start at 1 and a range goes from low to high.`);
    for (let p = a; p <= b && out.size <= MAX_VIEW_PAGES; p++) out.add(p);
  }
  if (out.size === 0) throw new UserError(`No pages given. Write them like "12", "10-13" or "2,5".`);
  if (out.size > MAX_VIEW_PAGES) throw new UserError(`At most ${MAX_VIEW_PAGES} pages per call; ask for fewer (e.g. "10-14").`);
  return [...out].sort((x, y) => x - y);
}

/** The browser's OffscreenCanvas (the extension's service worker has one; Node has none). Typed here
 *  because the Node server's TypeScript settings have no DOM types. */
interface Canvas {
  width: number;
  height: number;
  getContext(type: "2d", options?: object): Canvas2D | null;
  convertToBlob(options: { type: string; quality?: number }): Promise<Blob>;
}
interface Canvas2D {
  fillStyle: string;
  fillRect(x: number, y: number, w: number, h: number): void;
}
const Offscreen = (globalThis as { OffscreenCanvas?: new (width: number, height: number) => Canvas }).OffscreenCanvas;

/** PDF.js's canvases as OffscreenCanvas: the extension's service worker has no document. */
class OffscreenCanvasFactory {
  create(width: number, height: number) {
    const canvas = new Offscreen!(Math.max(1, width), Math.max(1, height));
    return { canvas, context: canvas.getContext("2d") };
  }
  reset(cc: { canvas: Canvas }, width: number, height: number) {
    cc.canvas.width = width;
    cc.canvas.height = height;
  }
  getNoAlphaContext(canvas: Canvas) {
    return canvas.getContext("2d", { alpha: false });
  }
  destroy(cc: { canvas: Canvas | null; context: unknown }) {
    if (cc.canvas) cc.canvas.width = cc.canvas.height = 0;
    cc.canvas = null;
    cc.context = null;
  }
}

async function pdfPages(f: StoredFile, bytes: Uint8Array, pages: number[]): Promise<AttachContent[]> {
  if (!Offscreen) {
    return [{ type: "text", text: `${header(f)}\nPage pictures are only available in the VirtuIA browser extension, not in this local server. Use get_file for the whole PDF.` }];
  }
  // Letters drawn as shapes (disableFontFace): a worker can't load the PDF's fonts, and without this they come out as boxes.
  // A copy: PDF.js takes over the buffer it is given, which would leave the store's bytes empty.
  const pdf = await getDocumentProxy(bytes.slice(), {
    disableFontFace: true,
    useSystemFonts: false,
    isOffscreenCanvasSupported: true,
    CanvasFactory: OffscreenCanvasFactory,
    verbosity: 0,
  } as Parameters<typeof getDocumentProxy>[1]);
  try {
    const bad = pages.filter((p) => p > pdf.numPages);
    if (bad.length) throw new UserError(`The PDF has ${pdf.numPages} pages; there is no page ${bad.join(", ")}.`);
    const out: AttachContent[] = [{ type: "text", text: `${header(f)}\nPages ${pages.join(", ")} of ${pdf.numPages}, each drawn whole as a picture.` }];
    let sent = 0;
    for (const n of pages) {
      const page = await pdf.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(3, Math.max(1, PAGE_WIDTH_PX / base.width)) });
      const canvas = new Offscreen(Math.ceil(viewport.width), Math.ceil(viewport.height));
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#fff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvas, canvasContext: context, viewport } as unknown as Parameters<typeof page.render>[0]).promise;
      const jpeg = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: JPEG_QUALITY })).arrayBuffer());
      page.cleanup();
      if (sent + jpeg.byteLength > MAX_SEND_BYTES) {
        out.push({ type: "text", text: `[Stopped before page ${n}: the pictures are too big for one answer. Ask for the remaining pages in another call.]` });
        break;
      }
      sent += jpeg.byteLength;
      out.push({ type: "text", text: `--- page ${n} ---` }, { type: "image", data: toBase64(jpeg), mimeType: "image/jpeg" });
    }
    return out;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/** Pictures inside an Office/OpenDocument file: per slide for PowerPoint, numbered in order for the rest. */
function officePictures(f: StoredFile, bytes: Uint8Array, pages: number[]): AttachContent[] {
  const kind = kindOf(f);
  const zip = unzipSync(bytes, { filter: (e) => /^(ppt|word)\/media\/|^Pictures\/|^ppt\/slides\/_rels\/slide\d+\.xml\.rels$/.test(e.name) && e.originalSize <= MAX_SEND_BYTES });
  const pictures = (names: string[]) => names.filter((n) => zip[n] && imageTypeOf(n));
  const out: AttachContent[] = [];
  let sent = 0;
  const push = (label: string, name: string) => {
    const bytes = zip[name]!;
    if (sent + bytes.byteLength > MAX_SEND_BYTES) return false;
    sent += bytes.byteLength;
    out.push({ type: "text", text: label }, { type: "image", data: toBase64(bytes), mimeType: imageTypeOf(name)! });
    return true;
  };
  let stopped = false;
  if (kind === "pptx") {
    const slides = Object.keys(zip).filter((n) => n.startsWith("ppt/slides/_rels/")).length;
    out.push({ type: "text", text: `${header(f)}\nPictures on slides ${pages.join(", ")} of ${slides} (only the pictures; the slide's text is in read_material).` });
    for (const n of pages) {
      const rels = zip[`ppt/slides/_rels/slide${n}.xml.rels`];
      if (!rels) {
        out.push({ type: "text", text: `--- slide ${n} --- (no such slide)` });
        continue;
      }
      const targets = [...new TextDecoder().decode(rels).matchAll(/Target="\.\.\/media\/([^"]+)"/g)].map((m) => `ppt/media/${m[1]}`);
      const found = pictures([...new Set(targets)]);
      if (!found.length) out.push({ type: "text", text: `--- slide ${n} --- (no pictures; diagrams drawn with PowerPoint shapes can't be sent)` });
      for (const [i, name] of found.entries()) {
        if (stopped) break;
        stopped = !push(`--- slide ${n}, picture ${i + 1} ---`, name);
      }
    }
  } else {
    const all = pictures(Object.keys(zip).filter((n) => /^(word\/media|Pictures)\//.test(n)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })));
    out.push({ type: "text", text: `${header(f)}\nThis document has ${all.length} pictures; showing number ${pages.join(", ")} (only the pictures; the text is in read_material).` });
    for (const n of pages) {
      const name = all[n - 1];
      if (!name) out.push({ type: "text", text: `--- picture ${n} --- (there are only ${all.length})` });
      else if (!stopped) stopped = !push(`--- picture ${n} ---`, name);
    }
  }
  if (stopped) out.push({ type: "text", text: "[Stopped: the pictures are too big for one answer. Ask for fewer in another call.]" });
  return out;
}

/** view_pages: chosen pages of a PDF as pictures, the pictures of chosen slides or of a document, or an image file. */
export async function pageContent(store: DataStore, f: StoredFile, pagesSpec: string): Promise<AttachContent[]> {
  const kind = kindOf(f);
  if (imageTypeOf(f.path)) return f.size > MAX_SEND_BYTES ? tooBig(f, "This picture") : fileContent(store, f);
  if (kind === "pdf") return pdfPages(f, await store.bytes(f), parsePages(pagesSpec));
  if (kind === "pptx" || kind === "docx" || kind === "odt" || kind === "odp") return officePictures(f, await store.bytes(f), parsePages(pagesSpec));
  return [{ type: "text", text: `${header(f)}\nThis kind of file (${f.contentType}) has no pages to show as pictures. Use read_material for its text.` }];
}

/** Kinds whose text leaves out pictures and diagrams: read_material says how to see them. */
export const HAS_PICTURES = new Set(["pdf", "pptx", "docx", "odt", "odp"]);
