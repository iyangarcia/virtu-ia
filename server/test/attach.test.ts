// get_file and view_pages (shared/mcp/attach.ts): whole files and pictures of pages, over an in-memory DataStore.
import assert from "node:assert/strict";
import { test } from "node:test";
import { strToU8, zipSync } from "fflate";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MAX_SEND_BYTES, MAX_VIEW_PAGES, parsePages } from "../../shared/mcp/attach.ts";
import { createMcpServer } from "../../shared/mcp/server.ts";
import type { DataStore, StoredFile } from "../../shared/mcp/store.ts";
import type { Resource, Snapshot } from "../../shared/types.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6]);
const PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const rels = (...targets: string[]) =>
  strToU8(`<?xml version="1.0"?><Relationships>${targets.map((t, i) => `<Relationship Id="rId${i}" Target="${t}"/>`).join("")}</Relationships>`);
const pptx = zipSync({
  "ppt/slides/slide1.xml": strToU8("<p:sld/>"),
  "ppt/slides/slide2.xml": strToU8("<p:sld/>"),
  "ppt/slides/_rels/slide1.xml.rels": rels("../slideLayouts/slideLayout1.xml"),
  "ppt/slides/_rels/slide2.xml.rels": rels("../media/image1.png", "../media/image2.emf"),
  "ppt/media/image1.png": PNG,
  "ppt/media/image2.emf": new Uint8Array([1]),
});
const docx = zipSync({ "word/document.xml": strToU8("<w:document/>"), "word/media/image2.jpg": JPG, "word/media/image1.png": PNG });

const res = (cmid: number, filename: string): Resource & { filename: string } => ({
  key: `${cmid}:/${filename}`, cmid, courseId: 1, section: "Tema 1", name: `Material ${cmid}`, modname: "resource", url: `https://campus/r/${cmid}`, filename,
});
const files: Array<[Resource & { filename: string }, string, Uint8Array, number?]> = [
  [res(1, "tema.pptx"), PPTX_MIME, pptx],
  [res(2, "guion.docx"), DOCX_MIME, docx],
  [res(3, "esquema.png"), "image/png", PNG],
  [res(4, "apuntes.pdf"), "application/pdf", strToU8("%PDF-1.4 not really")],
  [res(5, "enorme.pdf"), "application/pdf", new Uint8Array([1]), MAX_SEND_BYTES + 1],
  [res(6, "notas.txt"), "text/plain", strToU8("hola")],
];
const snap: Snapshot = {
  syncedAt: Math.floor(Date.now() / 1000), siteUrl: "https://campusvirtual.uniovi.es", warnings: [],
  courses: [{ id: 1, shortname: "FIS", fullname: "Física", url: "c1" }],
  resources: files.map(([r]) => r), assignments: [], events: [], posts: [],
};

async function client() {
  const index: Record<string, StoredFile> = {};
  const bytes = new Map<string, Uint8Array>();
  for (const [r, contentType, b, size] of files) {
    index[r.key] = { key: r.key, path: `files/FIS/Tema 1/${r.filename}`, size: size ?? b.byteLength, contentType, timemodified: 1, storedAt: 1, resource: r };
    bytes.set(r.key, b);
  }
  const store: DataStore = {
    snapshot: async () => snap,
    index: async () => index,
    bytes: async (f) => bytes.get(f.key)!,
    readText: async () => null,
    writeText: async () => undefined,
  };
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(store, { remote: true }).connect(a);
  const c = new Client({ name: "test", version: "0" });
  await c.connect(b);
  return c;
}

type Part = { type: string; text?: string; data?: string; mimeType?: string; resource?: { mimeType: string; blob: string; uri: string } };
const call = async (c: Client, name: string, args: Record<string, unknown>) => (await c.callTool({ name, arguments: args })).content as Part[];
const texts = (parts: Part[]) => parts.filter((p) => p.type === "text").map((p) => p.text).join("\n");
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

test("parsePages: single pages, ranges and lists, with a cap", () => {
  assert.deepEqual(parsePages("12"), [12]);
  assert.deepEqual(parsePages("10-13"), [10, 11, 12, 13]);
  assert.deepEqual(parsePages("5, 2,2"), [2, 5]);
  assert.throws(() => parsePages(`1-${MAX_VIEW_PAGES + 1}`), /At most/);
  assert.throws(() => parsePages("1-100000"), /At most/);
  assert.throws(() => parsePages("tres"), /Can't read/);
  assert.throws(() => parsePages("0"), /start at 1/);
  assert.throws(() => parsePages(""), /No pages/);
});

test("get_file sends the file itself: a document as an embedded file, an image as a picture", async () => {
  const c = await client();
  try {
    const deck = await call(c, "get_file", { key: "1:/tema.pptx" });
    const file = deck.find((p) => p.type === "resource")!;
    assert.equal(file.resource!.mimeType, PPTX_MIME);
    assert.equal(file.resource!.blob, b64(pptx));
    assert.match(texts(deck), /Material 1 — tema\.pptx/);
    const pic = await call(c, "get_file", { key: "3:/esquema.png" });
    assert.deepEqual(pic.find((p) => p.type === "image"), { type: "image", data: b64(PNG), mimeType: "image/png" });
  } finally {
    await c.close();
  }
});

test("a file too big for one answer: the AI is told the sizes, so it can tell the student", async () => {
  const c = await client();
  try {
    const out = await call(c, "get_file", { key: "5:/enorme.pdf" });
    assert.equal(out.length, 1);
    assert.match(texts(out), /is 5\.\d MB, and the most that can be sent in one answer is 5\.\d MB\. Tell the student/);
    assert.match(texts(out), /Mis apuntes/);
  } finally {
    await c.close();
  }
});

test("view_pages: the pictures on a PowerPoint slide, a Word document's pictures by number, an image file", async () => {
  const c = await client();
  try {
    const slides = await call(c, "view_pages", { key: "1:/tema.pptx", pages: "1-2" });
    assert.match(texts(slides), /--- slide 1 --- \(no pictures/);
    assert.match(texts(slides), /--- slide 2, picture 1 ---/);
    // Only formats an AI can show: the .emf is left out.
    assert.deepEqual(slides.filter((p) => p.type === "image").map((p) => p.mimeType), ["image/png"]);
    const doc = await call(c, "view_pages", { key: "2:/guion.docx", pages: "2,3" });
    assert.match(texts(doc), /has 2 pictures/);
    assert.deepEqual(doc.find((p) => p.type === "image"), { type: "image", data: b64(JPG), mimeType: "image/jpeg" });
    assert.match(texts(doc), /--- picture 3 --- \(there are only 2\)/);
    const png = await call(c, "view_pages", { key: "3:/esquema.png", pages: "1" });
    assert.equal(png.find((p) => p.type === "image")?.data, b64(PNG));
    assert.match(texts(await call(c, "view_pages", { key: "6:/notas.txt", pages: "1" })), /no pages to show as pictures/);
  } finally {
    await c.close();
  }
});

test("view_pages on a PDF outside the browser says it only works in the extension", async () => {
  const c = await client();
  try {
    assert.match(texts(await call(c, "view_pages", { key: "4:/apuntes.pdf", pages: "1" })), /only available in the VirtuIA browser extension/);
  } finally {
    await c.close();
  }
});

test("read_material tells the AI where the pictures are, only for files that can have them", async () => {
  const c = await client();
  try {
    assert.match(texts(await call(c, "read_material", { key: "2:/guion.docx" })), /Pictures and diagrams are not in this text\. To study them: view_pages/);
    assert.doesNotMatch(texts(await call(c, "read_material", { key: "6:/notas.txt" })), /view_pages/);
  } finally {
    await c.close();
  }
});
