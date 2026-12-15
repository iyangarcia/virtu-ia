import type { DataStore, StoredFile } from "../../../shared/mcp/store.ts";
import { isUpload, type Resource, type Snapshot, UPLOAD_SECTION } from "../../../shared/types.ts";
import { type KnownFile, repairFilename, type TooBigFile } from "../download.ts";
import { isCampusFile } from "../readable.ts";
import { fileLabel, textKey, uploadLabel, withClashTag } from "./paths.ts";

// The student's data, kept by the extension itself in IndexedDB (database "uniovi"). Works from the
// service worker and from extension pages (same origin, same database). Object stores:
//   meta    out-of-line keys: "snapshot" → Snapshot, "skipped" → Record<resource key, timemodified>,
//           "tooBig" → Record<resource key, TooBigFile> (over the size limit; retried if it goes up),
//           "filenamesRepaired" → true after the one-time filename repair (SPEC 7.10)
//   files   StoredFile, keyPath "key"
//   blobs   out-of-line keys: resource key → Blob (typed with the file's content type)
//   texts   out-of-line keys: `${key}|${timemodified}|${size}` → extracted text
// IndexedDB transactions serialise writers, so several pages + the worker may use it at once.

export const DB_NAME = "uniovi";
const DB_VERSION = 1;
const STORES = ["meta", "files", "blobs", "texts"] as const;
type StoreName = (typeof STORES)[number];

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("meta")) db.createObjectStore("meta");
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files", { keyPath: "key" });
      if (!db.objectStoreNames.contains("blobs")) db.createObjectStore("blobs");
      if (!db.objectStoreNames.contains("texts")) db.createObjectStore("texts");
    };
    req.onsuccess = () => {
      const db = req.result;
      // A newer version opened elsewhere (extension update): let it upgrade, reopen lazily.
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error ?? new Error("IndexedDB open failed"));
    };
    req.onblocked = () => console.warn("[uniovi] IndexedDB upgrade blocked by another open page");
  });
  return dbPromise;
}

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

async function get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDb();
  return (await done(db.transaction(store, "readonly").objectStore(store).get(key))) as T | undefined;
}

async function put(store: StoreName, value: unknown, key?: IDBValidKey): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, "readwrite");
  tx.objectStore(store).put(value, key);
  await finished(tx);
}

async function allFiles(): Promise<StoredFile[]> {
  const db = await openDb();
  return (await done(db.transaction("files", "readonly").objectStore("files").getAll())) as StoredFile[];
}

export class IdbStore implements DataStore {
  async snapshot(): Promise<Snapshot | null> {
    return (await get<Snapshot>("meta", "snapshot")) ?? null;
  }

  async saveSnapshot(s: Snapshot): Promise<void> {
    await put("meta", s, "snapshot");
  }

  async index(): Promise<Record<string, StoredFile>> {
    return Object.fromEntries((await allFiles()).map((f) => [f.key, f]));
  }

  async bytes(f: StoredFile): Promise<Uint8Array> {
    const blob = await this.fileBlob(f.key);
    if (!blob) throw new Error(`File not stored: ${f.path}`);
    return new Uint8Array(await blob.arrayBuffer());
  }

  async readText(f: StoredFile): Promise<string | null> {
    return (await get<string>("texts", textKey(f))) ?? null;
  }

  async writeText(f: StoredFile, text: string): Promise<void> {
    await put("texts", text, textKey(f));
  }

  // ------------------------------------------------------------ helpers for ingest and the UI

  /**
   * Stores (or replaces) a downloaded file: bytes, StoredFile record, and drops cached text of
   * older versions, all in one transaction. The `path` label stays stable for a key once given.
   */
  async putFile(
    resource: Resource & { filename: string },
    courseShortname: string,
    contentType: string,
    bytes: Uint8Array,
    source: { fileUrl?: string; etag?: string } = {},
  ): Promise<StoredFile> {
    const db = await openDb();
    const tx = db.transaction(["files", "blobs", "texts", "meta"], "readwrite");
    const files = tx.objectStore("files");
    const existing = (await done(files.get(resource.key))) as StoredFile | undefined;
    // The student's own files (isUpload) have no course: `files/Mis archivos/<name>`.
    let path = existing?.path ?? (isUpload(resource) ? uploadLabel(UPLOAD_SECTION, resource.filename) : fileLabel(courseShortname, resource.section, resource.filename));
    if (!existing) {
      // Another resource with the same label (two "Tema1.pdf" in one section): tag the new one.
      const clash = (await done(files.getAll())) as StoredFile[];
      if (clash.some((f) => f.path === path && f.key !== resource.key)) path = withClashTag(path, resource.key);
    }
    const now = Math.floor(Date.now() / 1000);
    const stored: StoredFile = {
      key: resource.key,
      path,
      size: bytes.byteLength,
      contentType,
      timemodified: resource.timemodified ?? now,
      storedAt: now,
      resource,
      ...(source.fileUrl ? { fileUrl: source.fileUrl } : {}),
      ...(source.etag ? { etag: source.etag } : {}),
    };
    files.put(stored);
    tx.objectStore("blobs").put(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: contentType }), resource.key);
    // Text of earlier versions of this key is stale: keys are `${key}|…`, so drop that range.
    tx.objectStore("texts").delete(IDBKeyRange.bound(`${resource.key}|`, `${resource.key}|￿`));
    await finished(tx);
    return stored;
  }

  /** Removes a stored file: its record, its bytes and every cached text of it, in one transaction. */
  async deleteFile(key: string): Promise<void> {
    const db = await openDb();
    const tx = db.transaction(["files", "blobs", "texts"], "readwrite");
    tx.objectStore("files").delete(key);
    tx.objectStore("blobs").delete(key);
    tx.objectStore("texts").delete(IDBKeyRange.bound(`${key}|`, `${key}|￿`));
    await finished(tx);
  }

  /** Old viewer texts can include classmates' questions, even for activities no longer in the snapshot. */
  async removePdfAnnotatorTexts(): Promise<void> {
    for (const { key, resource } of await allFiles()) {
      if (resource.modname === "pdfannotator" && key === `${resource.cmid}:link`) await this.deleteFile(key);
    }
  }

  /** The student's own submitted files, stored as course material before 0.5.0: removed (SPEC 2.2, 7.12). */
  async removeOwnSubmissions(): Promise<void> {
    for (const { key } of await allFiles()) {
      if (key.includes(":file:/assignsubmission_")) await this.deleteFile(key);
    }
  }

  /** Is this exactly what is already stored under `key`? */
  async sameBytes(key: string, bytes: Uint8Array): Promise<boolean> {
    const existing = await get<StoredFile>("files", key);
    if (!existing || existing.size !== bytes.byteLength) return false;
    const blob = await get<Blob>("blobs", key);
    if (!blob) return false;
    const old = new Uint8Array(await blob.arrayBuffer());
    return old.every((b, i) => b === bytes[i]);
  }

  /** Bytes of a stored file as a Blob typed with its content type (for blob: URLs in the viewer). */
  async fileBlob(key: string): Promise<Blob | null> {
    return (await get<Blob>("blobs", key)) ?? null;
  }

  /** Repair pre-update names once, keeping keys, stable path labels, blobs and cached text intact. */
  async repairFilenames(): Promise<void> {
    const db = await openDb();
    const tx = db.transaction(["meta", "files"], "readwrite");
    const meta = tx.objectStore("meta");
    if (await done(meta.get("filenamesRepaired"))) return;
    const files = tx.objectStore("files");
    for (const f of (await done(files.getAll())) as StoredFile[]) {
      if (!isCampusFile(f.resource) || !f.resource.filename) continue;
      const filename = repairFilename(f.resource.filename);
      if (filename === f.resource.filename) continue;
      f.resource.filename = filename;
      files.put(f);
    }
    meta.put(true, "filenamesRepaired");
    await finished(tx);
  }

  /** Resource key → timemodified and campus URL of every stored file, for incremental sync. */
  async knownFiles(): Promise<Record<string, KnownFile>> {
    return Object.fromEntries(
      (await allFiles()).map((f) => [
        f.key,
        {
          timemodified: f.timemodified,
          url: f.resource.url,
          ...(f.fileUrl ? { fileUrl: f.fileUrl } : {}),
          ...(f.etag ? { etag: f.etag } : {}),
          ...(f.outdated ? { outdated: true } : {}),
        },
      ]),
    );
  }

  /**
   * The result of asking the campus for a saved file's header (SPEC 7.13): its own address, and either its fingerprint
   * (copies saved before fingerprints were kept) or that it was replaced. A replaced copy keeps its old fingerprint
   * until the new one is downloaded.
   */
  async recordCheck(key: string, check: { fileUrl: string; etag?: string; replaced: boolean }): Promise<void> {
    const f = await get<StoredFile>("files", key);
    if (!f) return;
    const etag = !check.replaced && check.etag ? { etag: check.etag } : {};
    await put("files", { ...f, fileUrl: check.fileUrl, ...etag, ...(check.replaced ? { outdated: true } : {}) } satisfies StoredFile);
  }

  /** Files deliberately not downloaded (archives, binaries…): key → timemodified (0 if unknown). */
  async skippedFiles(): Promise<Record<string, number>> {
    return (await get<Record<string, number>>("meta", "skipped")) ?? {};
  }

  async markSkipped(resource: Resource): Promise<void> {
    const db = await openDb();
    const tx = db.transaction("meta", "readwrite");
    const meta = tx.objectStore("meta");
    const skipped = ((await done(meta.get("skipped"))) as Record<string, number> | undefined) ?? {};
    skipped[resource.key] = resource.timemodified ?? 0;
    meta.put(skipped, "skipped");
    await finished(tx);
  }

  /** Files left as campus links for being over the size limit: key → timemodified and that limit. */
  async tooBigFiles(): Promise<Record<string, TooBigFile>> {
    return (await get<Record<string, TooBigFile>>("meta", "tooBig")) ?? {};
  }

  async markTooBig(resource: Resource, maxBytes: number): Promise<void> {
    const db = await openDb();
    const tx = db.transaction("meta", "readwrite");
    const meta = tx.objectStore("meta");
    const tooBig = ((await done(meta.get("tooBig"))) as Record<string, TooBigFile> | undefined) ?? {};
    tooBig[resource.key] = { timemodified: resource.timemodified ?? 0, maxBytes };
    meta.put(tooBig, "tooBig");
    await finished(tx);
  }

  /** Total bytes stored (sum of file sizes). */
  async usage(): Promise<{ files: number; bytes: number }> {
    const files = await allFiles();
    return { files: files.length, bytes: files.reduce((n, f) => n + f.size, 0) };
  }
}

/** One shared instance per JS context (worker or page). */
export const idbStore = new IdbStore();
