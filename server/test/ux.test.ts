import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { chatgpt } from "../../extension/src/autofill/chatgpt.ts";
import { claude } from "../../extension/src/autofill/claude.ts";
import { gemini } from "../../extension/src/autofill/gemini.ts";
import { badge, formatBytes, lastSyncLabel, statusSentence, SYNC_ERRORS, syncErrorText, syncView, tooBigText } from "../../extension/src/ui/status.ts";
import { CHECK_EVERY_MS, isNewer, parseVersion, pendingUpdate, shouldCheck, updateFromRelease } from "../../extension/src/ui/update.ts";
import { parseMaxFileMB, settingsFrom } from "../../extension/src/settings.ts";
import { DOWNLOAD_PAGE } from "../../shared/release.ts";

// Pure parts of the student-facing UI (extension/src/ui/, extension/src/autofill/*.ts specs).

/** Like moodle.ts MoodleError (that file needs the DOM, which the tests don't have). */
const moodleError = (message: string, errorcode?: string) => Object.assign(new Error(message), { errorcode });

const at = (state: "off" | "connecting" | "connected" | "rejected" | "offline", error?: string) => ({ state, since: 0, ...(error ? { error } : {}) });

test("too large notice: one file, two, many (at most two names)", () => {
  assert.equal(tooBigText([], 40), "");
  assert.equal(
    tooBigText(["Tema 3.pdf"], 40),
    "«Tema 3.pdf» es más grande que el tamaño máximo (40 MB) y solo se guarda su enlace. Para guardarlo, sube el tamaño máximo en Ajustes.",
  );
  assert.match(tooBigText(["A.pdf", "B.pdf"], 1), /^2 archivos son más grandes que el tamaño máximo \(1 MB\) y solo se guarda su enlace: «A\.pdf» y «B\.pdf»\. Para guardarlos/);
  const many = tooBigText(["A.pdf", "B.pdf", "C.pdf", "D.pdf", "E.pdf"], 40);
  assert.match(many, /^5 archivos .*: «A\.pdf», «B\.pdf» y 3 más\./);
  assert.doesNotMatch(many, /C\.pdf/);
});

test("icon badge: dots for problems, … while syncing", () => {
  const dot = { text: " ", color: "#c62828", textColor: "#ffffff" };
  const none = { text: "", color: "#c62828", textColor: "#ffffff" };
  assert.deepEqual(badge(undefined, undefined), none);
  assert.deepEqual(badge({ running: false, error: true }, undefined), dot, "sync failed");
  assert.deepEqual(badge({ running: false }, { names: ["a.pdf"], seen: false }), dot, "too large, not seen");
  assert.deepEqual(badge({ running: false }, { names: ["a.pdf"], seen: true }), none, "seen in the panel");
  assert.deepEqual(badge({ running: false, error: true }, { names: ["a.pdf"], seen: true }), dot, "the sync error keeps its dot");
  // SPEC 4.2: yellow while updating, with dark dots (white can't be read on yellow).
  assert.deepEqual(badge({ running: true }, { names: ["a.pdf"], seen: false }), { text: "…", color: "#f2c35b", textColor: "#1d2125" });
});

test("status sentence: connected with and without data, connecting, off, errors", () => {
  assert.deepEqual(statusSentence({ enabled: true, agent: at("connected"), synced: true }), { tone: "ok", text: "Tu IA ya puede ver tus apuntes" });
  const noData = statusSentence({ enabled: true, agent: at("connected"), synced: false });
  assert.equal(noData.tone, "ok");
  assert.match(noData.hint!, /Abre el Campus Virtual/);
  assert.equal(statusSentence({ enabled: true, agent: at("connecting"), synced: true }).text, "Conectando…");
  assert.equal(statusSentence({ enabled: true, synced: false }).text, "Conectando…"); // nothing written yet
  assert.equal(statusSentence({ enabled: true, agent: at("off"), synced: true }).text, "Conectando…"); // switched back on, starting
  // A fourth computer took this one's place (SPEC 3.3): grey, not a yellow «Conectando…» forever.
  const replaced = statusSentence({ enabled: true, agent: at("off", "replaced"), synced: true });
  assert.deepEqual([replaced.tone, replaced.text], ["off", "Desconectado en este ordenador"]);
  assert.match(replaced.hint!, /Cierra y abre Chrome/);
  const off = statusSentence({ enabled: false, agent: at("connected"), synced: true });
  assert.deepEqual([off.tone, off.text], ["off", "Apagado"]);
  assert.equal(statusSentence({ enabled: true, agent: at("offline", "socket closed"), synced: true }).tone, "error");
  const rejected = statusSentence({ enabled: true, agent: at("rejected", "bad-secret"), synced: true });
  assert.equal(rejected.tone, "error");
  // The switch «Conectar con mi IA» is gone from «Ajustes» (SPEC 4.3): the hint sends to «Conecta tus IAs».
  assert.match(rejected.hint!, /Conecta tus IAs/);
  assert.doesNotMatch(rejected.hint!, /Conectar con mi IA/);
  // «Cambiar enlace» gives a new id, so the relay's fresh Durable Object accepts us (agent/identity.ts).
  assert.match(rejected.hint!, /Cambiar enlace.*enlace nuevo/);
});

test("«Ajustes» (SPEC 4.3): three options the student sets, the rest fixed", () => {
  // Nothing saved yet: 40 MB, announcements and grades on; all courses, every 6 h, files saved.
  assert.deepEqual(settingsFrom(undefined), {
    courseScope: "all",
    autoSync: true,
    autoSyncHours: 6,
    downloadFiles: true,
    maxFileMB: 40,
    replyWindowDays: 120,
    notify: true,
    syncGrades: true,
  });
  // What she changes in «Ajustes» is kept.
  const mine = settingsFrom({ maxFileMB: 100, notify: false, syncGrades: false });
  assert.deepEqual([mine.maxFileMB, mine.notify, mine.syncGrades], [100, false, false]);
  // Options an older version let her change come back to the fixed values.
  const old = settingsFrom({ courseScope: "inprogress", autoSync: false, autoSyncHours: 24, downloadFiles: false, replyWindowDays: 7 });
  assert.deepEqual([old.courseScope, old.autoSync, old.autoSyncHours, old.downloadFiles, old.replyWindowDays], ["all", true, 6, true, 120]);
});

test("«Tamaño máximo de archivo»: a number of MB from 1 up; anything else is not saved (SPEC 4.3)", () => {
  assert.equal(parseMaxFileMB("25"), 25);
  assert.equal(parseMaxFileMB(" 100 "), 100);
  assert.equal(parseMaxFileMB("2,5"), 2.5);
  assert.equal(parseMaxFileMB("1"), 1);
  for (const bad of ["", "  ", "0", "-5", "0.5", "abc", "Infinity", undefined, null, Number.NaN]) assert.equal(parseMaxFileMB(bad), null, String(bad));
  // A bad size saved by an older version: the default, so downloads don't stop.
  assert.equal(settingsFrom({ maxFileMB: -5 }).maxFileMB, 40);
  assert.equal(settingsFrom({ maxFileMB: 0 }).maxFileMB, 40);
  assert.equal(settingsFrom({ maxFileMB: "abc" }).maxFileMB, 40);
});

test("«Ajustes» shows only the SPEC 4.3 options and the «no oficial» notice", () => {
  const html = readFileSync(new URL("../../extension/src/home.html", import.meta.url), "utf8");
  const settings = /<details id="settings"[\s\S]*?<\/details>/.exec(html)![0];
  const ids = [...settings.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(ids, ["settings", "maxFileMB", "notify", "syncGrades"]);
  assert.match(settings, /Herramienta no oficial, sin relación con la Universidad de Oviedo/);
});

test("panel style (SPEC 4.2): grey type labels, no large shadows, blue only on what can be clicked", () => {
  const html = readFileSync(new URL("../../extension/src/home.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /\.type\.\w+\s*\{/, "one colour per file type");
  assert.match(html, /\.type \{[^}]*color: var\(--muted\)/);
  assert.match(html, /\.hit \.where \{[^}]*color: var\(--text\)/);
  for (const m of html.matchAll(/box-shadow:\s*[^;]*?(\d+)px\s+rgba/g)) assert.ok(Number(m[1]) <= 8, `shadow blur ${m[1]}px`);
});

test("«No pude rellenarlo solo» is red, not yellow, on the page and in the AI's tab (SPEC 4.2)", () => {
  const read = (f: string) => readFileSync(new URL(`../../extension/src/${f}`, import.meta.url), "utf8");
  assert.match(read("welcome.html"), /\.result\.error \{[^}]*var\(--err-bg\)[^}]*var\(--err\)/);
  assert.doesNotMatch(read("welcome.html"), /\.result\.warn/);
  assert.match(read("welcome.ts"), /outcome\.ok \? "ok" : "error"/);
  assert.match(read("autofill/engine.ts"), /: "background:#fde8e7;color:#8c1d18;/);
});

test("the note in the AI's tab closes with a «Cerrar» button, not a bare «×» (SPEC 4.2)", () => {
  const engine = readFileSync(new URL("../../extension/src/autofill/engine.ts", import.meta.url), "utf8");
  assert.match(engine, /close\.textContent = "Cerrar";/);
  assert.doesNotMatch(engine, /"×"/);
});

test("the panel's connect card and button are called «Conecta tus IAs», like the page (SPEC 4.1, 4.3)", () => {
  const html = readFileSync(new URL("../../extension/src/home.html", import.meta.url), "utf8");
  assert.match(html, /<h2>Conecta tus IAs<\/h2>/);
  assert.match(html, /id="connectAi"[^>]*>Conecta tus IAs</);
  assert.match(html, /id="openConnect"[^>]*>Conecta tus IAs</);
  assert.doesNotMatch(html, /Conecta tu IA\b|Conectar mi IA/);
});

test("«⋯» menu items say verb + what they do (SPEC 4.2)", () => {
  const home = readFileSync(new URL("../../extension/src/home.ts", import.meta.url), "utf8");
  assert.match(home, /menuItem\("Abrir en ventana nueva",/);
  assert.doesNotMatch(home, /menuItem\("Ventana nueva"/);
});

test("the extension is called «VirtuIA» wherever the student sees its name (SPEC 1)", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../extension/manifest.json", import.meta.url), "utf8")) as { name: string; action: { default_title: string } };
  assert.equal(manifest.name, "VirtuIA");
  assert.equal(manifest.action.default_title, "VirtuIA");
  const html = readFileSync(new URL("../../extension/src/home.html", import.meta.url), "utf8");
  assert.match(html, /<title>VirtuIA<\/title>/);
  assert.match(html, /<h1>VirtuIA<\/h1>/);
  const engine = readFileSync(new URL("../../extension/src/autofill/engine.ts", import.meta.url), "utf8");
  assert.match(engine, /Escribe «VirtuIA» como nombre/);
  assert.match(engine, /title\.textContent = "VirtuIA: "/);
  const types = readFileSync(new URL("../../extension/src/autofill/types.ts", import.meta.url), "utf8");
  assert.match(types, /CONNECTOR_NAME = "VirtuIA"/);
});

test("no technical words in what the student reads", () => {
  const states = ["off", "connecting", "connected", "rejected", "offline"] as const;
  for (const enabled of [true, false])
    for (const s of states)
      for (const synced of [true, false]) {
        const v = statusSentence({ enabled, agent: at(s, "ws error 1006"), synced });
        assert.doesNotMatch(`${v.text} ${v.hint ?? ""}`, /servidor|t[uú]nel|relay|node|helper|socket|1006/i);
      }
  for (const file of ["home.html", "welcome.html"]) {
    const html = readFileSync(new URL(`../../extension/src/${file}`, import.meta.url), "utf8");
    // Outside «Ajustes» (side panel) and the maintainer-only notice (welcome).
    const visible = html.replace(/<style>[\s\S]*?<\/style>/, "").replace(/<details[\s\S]*?<\/details>/, "").replace(/<div id="maint"[\s\S]*?<\/div>/, "");
    assert.doesNotMatch(visible.replace(/<[^>]+>/g, " "), /servidor|t[uú]nel|relay|\bnode\b|helper/i, file);
  }
});

test("«Actualizar» button: yellow while updating, grey otherwise; green, grey or red line", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  assert.deepEqual(syncView({ running: true, text: "Foros 3 de 12: Avisos" }, now), { label: "Actualizando…", button: "busy", line: "Foros 3 de 12: Avisos", lineTone: "busy" });
  assert.equal(syncView({ running: true, text: "" }, now).line, "Empezando…");
  assert.deepEqual(syncView({ lastSync: now - 5 * 60_000 }, now), { label: "Actualizar ahora", button: "off", line: "Al día · hace 5 minutos", lineTone: "ok" });
  const old = syncView({ lastSync: now - 3 * 86400_000 }, now);
  assert.equal(old.lineTone, "off");
  assert.equal(old.line, "Última actualización: hace 3 días");
  assert.equal(syncView(undefined, now).lineTone, "off");
  assert.match(syncView(undefined, now).line, /Abre el Campus Virtual/);
  // «Sincronización a medias»: red, and the button still works (grey).
  const cut = syncView({ running: false, error: true, text: "La sincronización no se terminó…", lastSync: now - 60_000 }, now);
  assert.deepEqual(cut, { label: "Actualizar ahora", button: "off", line: "La sincronización no se terminó…", lineTone: "error" });
});

test("update errors: plain Spanish with what to do, never the technical message (SPEC 4.2, 5.5)", () => {
  assert.equal(syncErrorText(moodleError("core_course_get_enrolled_courses_by_timeline_classification: x", "servicerequireslogin")), SYNC_ERRORS.login);
  assert.equal(syncErrorText(moodleError("no sesskey on this page", "sesskey")), SYNC_ERRORS.login);
  assert.equal(syncErrorText(moodleError("GET /my/courses.php: HTTP 500")), SYNC_ERRORS.other);
  assert.equal(syncErrorText(new TypeError("Failed to fetch")), SYNC_ERRORS.other);
  assert.equal(syncErrorText("raro"), SYNC_ERRORS.other);
  for (const text of Object.values(SYNC_ERRORS)) {
    assert.doesNotMatch(text, /sesskey|HTTP|worker|background|sync|servidor|relay|MCP/i, text);
    assert.ok(text.length <= 100, text);
  }
});

test("last sync label and sizes", () => {
  const now = Date.parse("2026-11-24T12:00:00Z");
  assert.match(lastSyncLabel(undefined, now), /Abre el Campus Virtual/);
  assert.equal(lastSyncLabel(now - 10_000, now), "Última actualización: ahora mismo");
  assert.equal(lastSyncLabel(now - 5 * 60_000, now), "Última actualización: hace 5 minutos");
  assert.equal(lastSyncLabel(now - 86400_000, now), "Última actualización: ayer");
  assert.equal(formatBytes(512), "512 B");
  assert.equal(formatBytes(250 * 1024 * 1024), "250.0 MB");
});

test("version parsing and compare", () => {
  assert.deepEqual(parseVersion("v1.2.3"), [1, 2, 3, 0]);
  assert.deepEqual(parseVersion("0.3"), [0, 3, 0, 0]);
  assert.deepEqual(parseVersion("1.2.3-beta.1"), [1, 2, 3, 0]);
  assert.equal(parseVersion("latest"), undefined);
  assert.equal(parseVersion(undefined), undefined);
  assert.equal(isNewer("v0.3.0", "0.2.0"), true);
  assert.equal(isNewer("0.2.1", "0.2.0"), true);
  assert.equal(isNewer("0.10.0", "0.9.9"), true); // numeric, not string compare
  assert.equal(isNewer("v0.2.0", "0.2.0"), false);
  assert.equal(isNewer("0.2", "0.2.0"), false);
  assert.equal(isNewer("0.1.9", "0.2.0"), false);
  assert.equal(isNewer("nonsense", "0.2.0"), false);
});

test("update check throttle: once a day", () => {
  const now = 1_800_000_000_000;
  assert.equal(shouldCheck(undefined, now), true);
  assert.equal(shouldCheck(now - 1000, now), false);
  assert.equal(shouldCheck(now - CHECK_EVERY_MS + 1, now), false);
  assert.equal(shouldCheck(now - CHECK_EVERY_MS, now), true);
  assert.equal(shouldCheck(now + 3600_000, now), true); // clock moved backwards
  assert.equal(shouldCheck("yesterday", now), true);
});

test("update from a GitHub release body", () => {
  const asset = { name: "uniovi-virtual-0.3.0.zip", browser_download_url: "https://github.com/iyangarcia/uniovi-virtual-extension/releases/download/v0.3.0/uniovi-virtual-0.3.0.zip" };
  const rel = { tag_name: "v0.3.0", html_url: "https://github.com/iyangarcia/uniovi-virtual-extension/releases/tag/v0.3.0", assets: [asset] };
  assert.deepEqual(updateFromRelease(rel, "0.2.0"), { version: "0.3.0", url: asset.browser_download_url });
  assert.deepEqual(updateFromRelease({ ...rel, assets: [] }, "0.2.0"), { version: "0.3.0", url: rel.html_url });
  assert.deepEqual(updateFromRelease({ tag_name: "0.3.0", html_url: "https://evil.example/x" }, "0.2.0"), { version: "0.3.0", url: DOWNLOAD_PAGE });
  assert.equal(updateFromRelease(rel, "0.3.0"), undefined);
  assert.equal(updateFromRelease({ ...rel, draft: true }, "0.2.0"), undefined);
  assert.equal(updateFromRelease({ ...rel, prerelease: true }, "0.2.0"), undefined);
  assert.equal(updateFromRelease({ message: "Not Found" }, "0.2.0"), undefined);
  assert.equal(updateFromRelease(null, "0.2.0"), undefined);
  // Stored notice disappears once the running version caught up.
  const stored = { version: "0.3.0", url: rel.html_url };
  assert.deepEqual(pendingUpdate(stored, "0.2.0"), stored);
  assert.equal(pendingUpdate(stored, "0.3.0"), undefined);
  assert.equal(pendingUpdate({ version: "9.0.0", url: "javascript:alert(1)" }, "0.2.0"), undefined);
});

// Buttons the auto-fill must never press, whether as a step or as a wizard's advance button.
const CONFIRM = /^=?(add|anadir|añadir|agregar|create|crear|save|guardar|confirm|confirmar|connect|conectar|done|listo|finish|finalizar|submit|enviar|ok|aceptar|allow|permitir|continue|continuar)$/;

test("auto-fill specs: https origins declared as optional host permissions, start page on that origin", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../extension/manifest.json", import.meta.url), "utf8")) as {
    permissions: string[];
    host_permissions: string[];
    optional_host_permissions: string[];
  };
  assert.ok(!manifest.permissions.includes("nativeMessaging"));
  for (const spec of [claude, chatgpt, gemini]) {
    assert.ok(manifest.optional_host_permissions.includes(spec.origin), spec.id);
    assert.ok(!manifest.host_permissions.includes(spec.origin), `${spec.id} must not be an install-time permission`);
    assert.equal(new URL(spec.startUrl).origin + "/*", spec.origin);
    assert.ok(spec.steps.length > 0 && spec.urlField.length > 0 && spec.nameField.length > 0);
    // Specs travel to the page as executeScript args: they must survive JSON.
    assert.deepEqual(JSON.parse(JSON.stringify(spec)), spec);
    // Never a pattern that could be the AI's own final confirm button: not as a step, not as an
    // advance ("Next") button, exact or substring.
    for (const p of [...spec.steps.flatMap((s) => s.texts), ...(spec.advance ?? [])]) assert.doesNotMatch(p, CONFIRM, `${spec.id}: ${p}`);
    // Advance buttons are exact matches only, and the name watcher has a sane lifetime.
    for (const p of spec.advance ?? []) assert.ok(p.startsWith("=") && p.length > 1, `${spec.id}: advance "${p}" must be exact`);
    // A step allowed inside a dialog with fields must have exact texts (only those are used there).
    for (const s of spec.steps) if (s.inDialog) assert.ok(s.texts.some((p) => p.startsWith("=")), `${spec.id}: inDialog step needs "=" texts`);
    assert.ok(spec.nameLaterMs === undefined || (spec.nameLaterMs >= 30_000 && spec.nameLaterMs <= 300_000), `${spec.id}: nameLaterMs`);
  }
  // Only Gemini's wizard needs the multi-screen extras; Claude and ChatGPT keep the one-screen flow.
  assert.ok(gemini.advance?.length && gemini.nameLaterMs && gemini.confirmLabel && gemini.steps.some((s) => s.inDialog));
  for (const spec of [claude, chatgpt]) assert.ok(spec.advance === undefined && spec.nameLaterMs === undefined && !spec.steps.some((s) => s.inDialog), spec.id);
});

test("auto-fill choice (ChatGPT «Autenticación»): exact options only, never OAuth or a confirm word", () => {
  const c = chatgpt.choice!;
  assert.ok(c && c.field.length && c.option.length && c.hint.includes("Sin autenticación"));
  for (const p of c.option) {
    assert.ok(p.startsWith("=") && p.length > 1, `option "${p}" must be exact`);
    // «OAuth o sin autenticación» would still try a login the link doesn't have.
    assert.doesNotMatch(p, /oauth/i);
    assert.doesNotMatch(p, CONFIRM);
  }
  for (const spec of [claude, gemini]) assert.equal(spec.choice, undefined, spec.id);
});

test("connector icon: a 256 px PNG under ChatGPT's 10 KB limit, copied into the build", () => {
  const png = readFileSync(new URL("../../extension/icons/connector.png", import.meta.url));
  assert.ok(png.length <= 10_000, `${png.length} bytes`);
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [256, 256]);
  assert.ok(chatgpt.icon);
  assert.match(readFileSync(new URL("../../scripts/build.mjs", import.meta.url), "utf8"), /extension\/icons/);
});

test("root package.json carries the extension's name and version", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { name: string; version: string };
  const manifest = JSON.parse(readFileSync(new URL("../../extension/manifest.json", import.meta.url), "utf8")) as { version: string };
  assert.equal(pkg.name, "uniovi-virtual");
  assert.equal(pkg.version, manifest.version);
});

test("the extension icon opens the side panel (home.html); there is no popup", () => {
  const manifest = JSON.parse(readFileSync(new URL("../../extension/manifest.json", import.meta.url), "utf8")) as {
    permissions: string[];
    side_panel?: { default_path?: string };
    action: Record<string, unknown>;
    minimum_chrome_version?: string;
  };
  assert.ok(manifest.permissions.includes("sidePanel"));
  assert.equal(manifest.side_panel?.default_path, "home.html");
  assert.equal(manifest.action.default_popup, undefined);
  assert.ok(Number(manifest.minimum_chrome_version) >= 116, "sidePanel.open() needs Chrome 116");
  const build = readFileSync(new URL("../../scripts/build.mjs", import.meta.url), "utf8");
  assert.match(build, /\["welcome", "home"\]/);
  assert.doesNotMatch(build, /popup|files\.ts/);
});
