// Replaced files (SPEC 7.13), with the built extension (extension/dist) in Chrome for Testing: a fresh offline profile,
// the dev bridge failed before anything is stored, fixture data only. A download keeps the file's own address and
// fingerprint; a check that says «replaced» marks it to be downloaded again; the new download clears the mark; an
// older copy learns its address and fingerprint; the student's own files can't be marked.
// usage: node verify-replaced.mjs [--headful]   (exit code 1 on any failure)
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { args, blockBridge, extensionWorker, launchWithExtension, requireBuild } from "./lib.mjs";

let fail = 0;
const check = (ok, what) => { if (!ok) fail++; console.log(ok ? "PASS" : "FAIL", what); };
const opts = args();
const dist = requireBuild();
const profile = mkdtempSync(join(tmpdir(), "uv-replaced-"));
const browser = await launchWithExtension(dist, profile, { headless: !opts.headful });
try {
  const bridge = await blockBridge(browser);
  const { sw, extId } = await extensionWorker(browser);
  check(true, `bridge blocked (${await bridge.assertBlocked(sw)})`);
  await sw.evaluate(() => chrome.storage.local.set({ aiConnection: false, devRelayUrl: "https://relay.invalid" }));
  const page = await browser.newPage();
  await page.goto(`chrome-extension://${extId}/home.html`, { waitUntil: "load" });
  const send = (msg) => page.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const known = async () => (await send({ type: "known-files" })).data["50:/"];
  const resource = { key: "50:/", cmid: 50, courseId: 7, section: "Tema 1", name: "Tema 2", modname: "resource", url: "https://campus.test/mod/resource/view.php?id=50&redirect=1" };
  const direct = "https://campus.test/pluginfile.php/9/mod_resource/content/1/tema2.txt";
  const renamed = "https://campus.test/pluginfile.php/9/mod_resource/content/2/tema2-v2.txt";
  const upload = (extra) => send({ type: "upload-file", resource, filename: "tema2.txt", contentType: "text/plain", base64: btoa("version 1"), ...extra });

  check((await upload({ fileUrl: direct, etag: '"abc"' })).ok, "download saved");
  let k = await known();
  check(k.fileUrl === direct && k.etag === '"abc"' && !k.outdated, `saved with its own address and fingerprint: ${JSON.stringify(k)}`);

  check((await send({ type: "file-checked", key: "50:/", fileUrl: renamed, etag: '"new"', replaced: true })).ok, "check says replaced");
  k = await known();
  check(k.outdated === true && k.fileUrl === renamed && k.etag === '"abc"', `marked to download again, old fingerprint kept: ${JSON.stringify(k)}`);

  check((await upload({ fileUrl: renamed, etag: '"new"' })).ok, "downloaded again");
  k = await known();
  check(!k.outdated && k.etag === '"new"' && k.fileUrl === renamed, `new copy, mark gone: ${JSON.stringify(k)}`);

  await upload({}); // a copy saved before fingerprints were kept
  check((await send({ type: "file-checked", key: "50:/", fileUrl: direct, etag: '"zzz"', replaced: false })).ok, "check of an old copy");
  k = await known();
  check(!k.outdated && k.etag === '"zzz"' && k.fileUrl === direct, `old copy learns address and fingerprint: ${JSON.stringify(k)}`);

  const own = await send({ type: "file-checked", key: "upload:x", fileUrl: direct, replaced: true });
  check(!own.ok, `the student's own files can't be marked: ${own.error}`);
} finally {
  await browser.close();
  rmSync(profile, { recursive: true, force: true });
}
console.log(fail ? `${fail} FAILED` : "all passed");
process.exit(fail ? 1 : 0);
