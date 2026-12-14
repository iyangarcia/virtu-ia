import assert from "node:assert/strict";
import { test } from "node:test";
import type { Snapshot } from "../../shared/types.ts";

// Non-literal imports keep the extension's DOM types out of the server tsconfig.
const src = "../../extension/src";
const { collect } = await import(`${src}/collector.ts`);
const { MoodleClient } = await import(`${src}/moodle.ts`);
const fixture = "./fixtures/campus/routes.mjs";
const { ws } = await import(fixture);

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
