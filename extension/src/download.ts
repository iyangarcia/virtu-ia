// Which campus files the content script downloads, and what it does with each response (pure;
// server/test imports it). content.ts does the fetching and messaging.
import type { Resource } from "../../shared/types.ts";
import { isCampusFile, isReadableFile } from "./readable.ts";

/** What the extension already has for a resource key: a stored file (with its campus URL) or a deliberate skip. */
export interface KnownFile {
  timemodified: number;
  /** Campus URL the stored copy came from; absent for skipped files. */
  url?: string;
  /** The file's own address, where the stored copy was downloaded from or last checked (SPEC 7.13). */
  fileUrl?: string;
  /** The campus's fingerprint of the stored copy (ETag). */
  etag?: string;
  /** The campus replaced it since: download it again. */
  outdated?: boolean;
}

/** A file left as a campus link because it was over the size limit, and the limit at that time. */
export interface TooBigFile {
  timemodified: number;
  maxBytes: number;
}

/**
 * What the content script should treat as already handled: stored files, files skipped for their
 * type, and files skipped for their size, but those only while the limit is not higher than when
 * they were skipped (raising the limit in Ajustes makes the next sync try them again).
 */
export function knownFiles(
  stored: Record<string, KnownFile>,
  skipped: Record<string, number>,
  tooBig: Record<string, TooBigFile>,
  maxBytes: number,
): Record<string, KnownFile> {
  const out: Record<string, KnownFile> = {};
  for (const [k, t] of Object.entries(skipped)) out[k] = { timemodified: t };
  for (const [k, f] of Object.entries(tooBig)) if (f.maxBytes >= maxBytes) out[k] = { timemodified: f.timemodified };
  return { ...out, ...stored };
}

/**
 * Over the limit by the size the campus page gives, before any download, and not handled yet
 * (so each file is reported once per limit).
 */
export function tooBigBeforeFetch(r: Resource, known: Record<string, KnownFile>, maxBytes: number): boolean {
  return r.filesize !== undefined && r.filesize > maxBytes && needsDownload(r, known, Infinity);
}

/** Should this snapshot resource be fetched now? */
export function needsDownload(r: Resource, known: Record<string, KnownFile>, maxBytes: number): boolean {
  if (!isCampusFile(r)) return false;
  if (r.filesize !== undefined && r.filesize > maxBytes) return false;
  // Archives, binaries and media named as such on the campus page: listed as campus links, never fetched.
  if (isReadableFile(r) === false) return false;
  const k = known[r.key];
  if (!k) return true;
  if (k.outdated) return true;
  if (r.timemodified !== undefined && r.timemodified > k.timemodified) return true;
  // Files scraped from HTML have no timemodified. Folder file URLs carry the folder revision
  // (/mod_folder/content/<rev>/), so a different URL for the same key is a new version.
  // `/mod/resource/view.php` links and section files keep their URL: a change there goes unnoticed.
  return k.url !== undefined && k.url !== r.url;
}

/** What a file's header says about it, without downloading it (SPEC 7.13). */
export interface FileHeader {
  /** The campus's fingerprint of the content: it changes only when the content does. */
  etag?: string;
  /** The file's date on the campus (Unix seconds). */
  lastModified?: number;
}

export function fileHeader(res: Pick<ResponseInfo, "headers">): FileHeader {
  const etag = res.headers.get("etag") ?? undefined;
  const date = Date.parse(res.headers.get("last-modified") ?? "");
  return { ...(etag ? { etag } : {}), ...(Number.isFinite(date) ? { lastModified: Math.floor(date / 1000) } : {}) };
}

/**
 * Was the saved copy replaced on the campus? By fingerprint when both have one; copies saved before fingerprints were
 * kept compare the campus date with the time they were saved.
 */
export function replacedOnCampus(k: KnownFile, h: FileHeader): boolean {
  if (k.etag && h.etag) return k.etag !== h.etag;
  return h.lastModified !== undefined && h.lastModified > k.timemodified;
}

/**
 * Asks the campus for a saved file's header only (SPEC 7.13). The file's own address first (no visit); if it is gone
 * (a replacement with another name), the campus address, which also says where the file is now.
 */
export async function checkCampusFile(
  r: Resource,
  k: KnownFile,
  head: (url: string) => Promise<ResponseInfo>,
): Promise<{ fileUrl: string; etag?: string; replaced: boolean } | undefined> {
  for (const url of k.fileUrl && k.fileUrl !== r.url ? [k.fileUrl, r.url] : [r.url]) {
    const res = await head(url);
    if (!res.ok || !isFileAddress(res.url)) continue;
    const h = fileHeader(res);
    return { fileUrl: res.url, ...(h.etag ? { etag: h.etag } : {}), replaced: replacedOnCampus(k, h) };
  }
  return undefined;
}

/** chrome.storage.local key: campus files whose download failed (key → URL tried), kept until the next sync. */
export const FAILED_FILES_KEY = "failedFiles";

/**
 * Opening a campus page finishes the files a cut-short sync didn't reach, but leaves alone the ones
 * that already failed (a file the teacher deleted, a page instead of a file): those wait for the next
 * sync, so the campus isn't asked for them again on every page. A changed URL is a new chance.
 */
export function retryOnPageOpen(r: Resource, failed: Record<string, string>): boolean {
  return failed[r.key] !== r.url;
}

/** The parts of a fetch Response the decision needs (a real Response fits). */
export interface ResponseInfo {
  ok: boolean;
  status: number;
  /** Final URL, after redirects. */
  url: string;
  headers: { get(name: string): string | null };
}

export type ResponseDecision =
  /** Not a file (error status, or an HTML page such as the login form): try again next time. */
  | { action: "fail"; error: string }
  /** Recorded as a campus link and not fetched again until its key or timemodified changes. */
  | { action: "skip"; filename: string; reason: "type" | "size" }
  /** Read the body (with readLimited) and store it. */
  | { action: "store"; filename: string; contentType: string };

/** Decides from the status and headers alone, before any of the body is read. */
export function decideResponse(r: Resource, res: ResponseInfo, maxBytes: number): ResponseDecision {
  if (!res.ok) return { action: "fail", error: `HTTP ${res.status}` };
  const contentType = res.headers.get("content-type") ?? "application/octet-stream";
  // A resource set to "embed"/"open" without redirect, or a login page, comes back as HTML. An HTML
  // file the teacher uploaded (a guide, notes) also does, but from a file address (/pluginfile.php/).
  if (contentType.toLowerCase().startsWith("text/html") && !isFileAddress(res.url)) return { action: "fail", error: "Got an HTML page instead of a file" };
  const filename = r.filename ?? filenameFrom(res) ?? r.name;
  // `/mod/resource/view.php` links only reveal the file name and type after the redirect.
  if (isReadableFile({ filename, mimetype: contentType.split(";")[0] }) !== true) return { action: "skip", filename, reason: "type" };
  const length = Number(res.headers.get("content-length"));
  if (Number.isFinite(length) && length > maxBytes) return { action: "skip", filename, reason: "size" };
  return { action: "store", filename, contentType };
}

/** A campus file download address (where view.php?redirect=1 and folder links end up), not a page. */
export function isFileAddress(url: string): boolean {
  try {
    return new URL(url).pathname.startsWith("/pluginfile.php/");
  } catch {
    return false;
  }
}

/** Fetch exposes raw UTF-8 header bytes as Latin-1 characters. Only undo that if every byte decodes. */
export function repairFilename(name: string): string {
  if (/^[\x00-\xff]+$/.test(name)) {
    try {
      const bytes = Uint8Array.from(name, (c) => c.charCodeAt(0));
      name = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      // A genuine Latin-1 name can contain invalid UTF-8. Keep the original.
    }
  }
  return name.normalize("NFC");
}

/** File name from Content-Disposition, else the last segment of the final URL. */
export function filenameFrom(res: Pick<ResponseInfo, "url" | "headers">): string | undefined {
  const cd = res.headers.get("content-disposition") ?? "";
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(cd)?.[1];
  if (star) return decodeURIComponent(star.replace(/"/g, "")).normalize("NFC");
  const plain = /filename="?([^";]+)"?/i.exec(cd)?.[1];
  if (plain) return repairFilename(plain);
  try {
    const last = new URL(res.url).pathname.split("/").pop();
    return last ? decodeURIComponent(last).normalize("NFC") : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Reads a body up to maxBytes. Past the limit (no or wrong Content-Length) it cancels the download
 * and returns null, so a huge file is never held in memory.
 */
export async function readLimited(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}
