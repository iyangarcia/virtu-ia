// Replaced files (SPEC 7.13): a saved copy is downloaded again only when the campus copy changed.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Resource } from "../../shared/types.ts";
import { checkCampusFile, fileHeader, type KnownFile, needsDownload, replacedOnCampus, type ResponseInfo } from "../../extension/src/download.ts";

const MB40 = 40 * 1024 * 1024;
const loose: Resource = { key: "50:/", cmid: 50, courseId: 7, section: "", name: "Tema 2", modname: "resource", url: "https://campus.test/mod/resource/view.php?id=50&redirect=1" };
const direct = "https://campus.test/pluginfile.php/9/mod_resource/content/1/tema2.pdf";

test("the header gives the fingerprint and the campus date", () => {
  const headers = new Headers({ etag: '"abc"', "last-modified": "Wed, 09 Sep 2026 22:11:39 GMT" });
  assert.deepEqual(fileHeader({ headers }), { etag: '"abc"', lastModified: Date.UTC(2026, 8, 9, 22, 11, 39) / 1000 });
  assert.deepEqual(fileHeader({ headers: new Headers() }), {});
});

test("replaced: by fingerprint when both have one, else campus date against the time the copy was saved", () => {
  const saved = { timemodified: 2000, url: loose.url, etag: '"abc"' };
  assert.equal(replacedOnCampus(saved, { etag: '"abc"', lastModified: 9999 }), false, "same content, whatever the date");
  assert.equal(replacedOnCampus(saved, { etag: '"xyz"', lastModified: 1 }), true, "other content, whatever the date");
  const old = { timemodified: 2000, url: loose.url }; // saved before fingerprints were kept
  assert.equal(replacedOnCampus(old, { etag: '"abc"', lastModified: 1999 }), false);
  assert.equal(replacedOnCampus(old, { etag: '"abc"', lastModified: 2001 }), true);
  assert.equal(replacedOnCampus(old, {}), false, "no date, no fingerprint: left alone");
});

test("a copy marked as replaced is downloaded again", () => {
  assert.equal(needsDownload(loose, { "50:/": { timemodified: 2000, url: loose.url } }, MB40), false);
  assert.equal(needsDownload(loose, { "50:/": { timemodified: 2000, url: loose.url, outdated: true } }, MB40), true);
});

function campus(files: Record<string, { status?: number; to?: string; etag?: string; type?: string }>) {
  const asked: string[] = [];
  const head = async (url: string): Promise<ResponseInfo> => {
    asked.push(url);
    const f = files[url] ?? { status: 404 };
    const headers = new Headers({ "content-type": f.type ?? "application/pdf", ...(f.etag ? { etag: f.etag } : {}) });
    return { ok: (f.status ?? 200) < 400, status: f.status ?? 200, url: f.to ?? url, headers };
  };
  return { head, asked };
}

test("the check asks the file's own address only, so it doesn't count as a visit", async () => {
  const { head, asked } = campus({ [direct]: { etag: '"abc"' } });
  const k: KnownFile = { timemodified: 2000, url: loose.url, fileUrl: direct, etag: '"abc"' };
  assert.deepEqual(await checkCampusFile(loose, k, head), { fileUrl: direct, etag: '"abc"', replaced: false });
  assert.deepEqual(asked, [direct]);
});

test("a replacement with another name: the old address is gone, the campus address says where it is now", async () => {
  const renamed = "https://campus.test/pluginfile.php/9/mod_resource/content/2/tema2-v2.pdf";
  const { head, asked } = campus({ [loose.url]: { to: renamed, etag: '"new"' } });
  const k: KnownFile = { timemodified: 2000, url: loose.url, fileUrl: direct, etag: '"abc"' };
  assert.deepEqual(await checkCampusFile(loose, k, head), { fileUrl: renamed, etag: '"new"', replaced: true });
  assert.deepEqual(asked, [direct, loose.url]);
});

test("a copy saved before this version learns its address and fingerprint; a login page instead of a file says nothing", async () => {
  const { head } = campus({ [loose.url]: { to: direct, etag: '"abc"' } });
  assert.deepEqual(await checkCampusFile(loose, { timemodified: 2000, url: loose.url }, head), { fileUrl: direct, etag: '"abc"', replaced: false });
  const login = campus({ [loose.url]: { to: "https://campus.test/login/index.php", type: "text/html" } });
  assert.equal(await checkCampusFile(loose, { timemodified: 2000, url: loose.url }, login.head), undefined);
});
