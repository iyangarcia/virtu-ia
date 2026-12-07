// Which build this is. `npm run build:store` (scripts/build.mjs --store) replaces __STORE_BUILD__
// with true; `npm run build` with false. Undefined (tests run the source directly) means not the store.
// The store build updates through the Chrome Web Store, so it has no GitHub update check or notice.
declare const __STORE_BUILD__: boolean | undefined;

export const STORE_BUILD: boolean = typeof __STORE_BUILD__ !== "undefined" && __STORE_BUILD__ === true;
