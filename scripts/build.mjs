// Builds both halves with esbuild (tsc is only used for type-checking).
//   extension/dist  -> load as unpacked extension in chrome://extensions
//   server/dist     -> node server/dist/index.js  (MCP stdio + HTTP bridge)
// `npm run package` (scripts/package.mjs) zips extension/dist for students.
// `--store` (npm run build:store): the Chrome Web Store build. Same source; its dist/manifest.json drops
// "key" (the store gives its own ID) and the dev bridge permission, and the GitHub update check is off.
import { copyFile, cp, mkdir, readFile, writeFile } from "node:fs/promises";
import * as esbuild from "esbuild";

const watch = process.argv.includes("--watch");
const store = process.argv.includes("--store");
const extDist = "extension/dist";

async function copyStatic() {
  await mkdir(extDist, { recursive: true });
  if (store) {
    const manifest = JSON.parse(await readFile("extension/manifest.json", "utf8"));
    delete manifest.key;
    manifest.host_permissions = manifest.host_permissions.filter((p) => !p.startsWith("http://127.0.0.1"));
    await writeFile(`${extDist}/manifest.json`, `${JSON.stringify(manifest, null, 2)}\n`);
  } else {
    await copyFile("extension/manifest.json", `${extDist}/manifest.json`);
  }
  for (const page of ["welcome", "home"]) await copyFile(`extension/src/${page}.html`, `${extDist}/${page}.html`);
  await cp("extension/icons", `${extDist}/icons`, { recursive: true });
}

const copyPlugin = { name: "copy-static", setup: (b) => b.onEnd(copyStatic) };

// extension/src/flavor.ts reads this.
const define = { __STORE_BUILD__: String(store) };

const configs = [
  // Content scripts cannot be ES modules: bundle as IIFE.
  { entryPoints: ["extension/src/content.ts"], outfile: `${extDist}/content.js`, format: "iife", platform: "browser", target: "chrome120", define },
  // The background service worker bundles the MCP core with unpdf, fflate and the MCP SDK (~3.9 MB).
  // MV3 module workers forbid dynamic import(), so no code splitting: esbuild inlines everything.
  {
    entryPoints: ["extension/src/background.ts", "extension/src/welcome.ts", "extension/src/home.ts"],
    outdir: extDist,
    format: "esm",
    platform: "browser",
    target: "chrome120",
    splitting: false,
    define,
    plugins: [copyPlugin],
  },
  {
    entryPoints: ["server/src/index.ts"],
    outfile: "server/dist/index.js",
    format: "esm",
    platform: "node",
    target: "node22",
    packages: "external",
  },
];

const shared = { bundle: true, sourcemap: true, logLevel: "info" };

if (watch) {
  for (const c of configs) await (await esbuild.context({ ...shared, ...c })).watch();
} else {
  await Promise.all(configs.map((c) => esbuild.build({ ...shared, ...c })));
}
