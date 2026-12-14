import { connectorUrl as relayConnectorUrl, ID_RE, RELAY_URL } from "../../../shared/relay.ts";
import { isValidIdentity, localIdentity, newIdentity, randomB64url, rotatedIdentity, winningIdentity, type AgentIdentity } from "./protocol.ts";
import { AGENT_KEYS, relayBases } from "./state.ts";

// Only the background worker writes identities. Install, startup, sync events and open welcome
// pages may all arrive together. Re-read storage inside the queue instead of caching a stale link.
let chain = Promise.resolve();
function serialized<T>(run: () => Promise<T>): Promise<T> {
  const result = chain.then(run);
  chain = result.then(() => undefined, () => undefined);
  return result;
}

let retire: (old: AgentIdentity) => Promise<void> = async () => {};
export function setRetireHandler(handler: typeof retire) {
  retire = handler;
}

const key = AGENT_KEYS.identity;
async function readSync() {
  // Distinguish an unavailable sync area from an empty one. Keep using the local mirror
  // on a read failure, but never publish over an identity we couldn't read.
  const data = await chrome.storage.sync.get(key).catch(() => null);
  if (!data) return null;
  const value = data[key];
  return isValidIdentity(value) ? value : undefined;
}

function same(a: unknown, b: AgentIdentity) {
  return isValidIdentity(a) && a.id === b.id && a.gen === b.gen && a.createdAt === b.createdAt
    && a.secret === b.secret && a.token === b.token;
}

async function saveLocal(previous: AgentIdentity | undefined, next: AgentIdentity, adopted: boolean) {
  if (previous && previous.id !== next.id) await retire(previous).catch(() => undefined);
  await chrome.storage.local.set({ [key]: next, [AGENT_KEYS.adopted]: adopted });
}

async function reconcile(observed?: unknown, requireSync = false): Promise<AgentIdentity> {
  let synced = await readSync();
  if (requireSync && synced === null) throw new Error("No se pudo leer el enlace sincronizado");
  const stored = (await chrome.storage.local.get(key))[key];
  const local = localIdentity(stored, Date.now());
  // Keep the event candidate too: a concurrent local write may already have overwritten it.
  let winner = local;
  for (const candidate of [synced, observed]) {
    if (isValidIdentity(candidate)) winner = winner ? winningIdentity(winner, candidate) : candidate;
  }
  if (!winner) {
    winner = newIdentity();
    await saveLocal(undefined, winner, false);
    synced = await readSync();
    if (synced) {
      // Sync arrived during creation. Never overwrite it with an unconditional first write.
      const selected = winningIdentity(winner, synced);
      if (selected.id !== winner.id) await saveLocal(winner, selected, true);
      return selected;
    }
  } else if (!same(stored, winner)) {
    await saveLocal(local, winner, winner.id !== local?.id);
  }
  if (synced !== null && !same(synced, winner)) {
    // A transient quota failure must not disconnect an existing installation. Retry on next wake.
    const { id, secret, token, gen, createdAt } = winner;
    await chrome.storage.sync.set({ [key]: { id, secret, token, gen, createdAt } }).catch(() => undefined);
  }
  return winner;
}

export function getIdentity(observed?: unknown): Promise<AgentIdentity> {
  return serialized(() => reconcile(observed));
}

let devicePromise: Promise<string> | undefined;
export function getDevice(): Promise<string> {
  devicePromise ??= (async () => {
    const device = (await chrome.storage.local.get(AGENT_KEYS.device))[AGENT_KEYS.device];
    if (typeof device === "string" && ID_RE.test(device)) return device;
    const fresh = randomB64url(16);
    await chrome.storage.local.set({ [AGENT_KEYS.device]: fresh });
    return fresh;
  })().catch((err: unknown) => {
    devicePromise = undefined;
    throw err;
  });
  return devicePromise;
}

export async function relayBasesNow() {
  const { [AGENT_KEYS.devRelayUrl]: dev } = await chrome.storage.local.get(AGENT_KEYS.devRelayUrl);
  return relayBases(dev, RELAY_URL);
}

/** The URL the student pastes into their AI: `${RELAY_URL}/mcp/<id>/<token>`. Grants read access. */
export async function connectorUrl(): Promise<string> {
  const [{ id, token }, { http }] = await Promise.all([getIdentity(), relayBasesNow()]);
  return relayConnectorUrl(id, token, http);
}

/** Publish first so a failed rotation leaves the old link usable. */
export function changeLink(): Promise<string> {
  return serialized(async () => {
    const current = await reconcile(undefined, true);
    const next = rotatedIdentity(current);
    await chrome.storage.sync.set({ [key]: next });
    await saveLocal(current, next, false);
    return relayConnectorUrl(next.id, next.token, (await relayBasesNow()).http);
  });
}
