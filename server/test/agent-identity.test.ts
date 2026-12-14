import assert from "node:assert/strict";
import { test } from "node:test";
import { newIdentity, rotatedIdentity, winningIdentity, type AgentIdentity } from "../../extension/src/agent/protocol.ts";
import { connectorUrl, ID_RE } from "../../shared/relay.ts";

// Each import has its own worker state. Chrome's two storage areas are separate per profile
// until a test delivers a sync event, including events that arrive out of order.
let profile = 0;
async function install(initial?: unknown, remote?: AgentIdentity) {
  const path = `../../extension/src/agent/identity.ts?profile=${++profile}`;
  const worker = await import(path) as {
    getIdentity(observed?: unknown): Promise<AgentIdentity>;
    getDevice(): Promise<string>;
    changeLink(): Promise<string>;
    setRetireHandler(fn: (old: AgentIdentity) => Promise<void>): void;
  };
  const local: Record<string, unknown> = { agent: initial, devRelayUrl: "http://127.0.0.1:8787" };
  const sync: Record<string, unknown> = remote ? { agent: remote } : {};
  const writes: string[] = [];
  const retired: string[] = [];
  const area = (data: Record<string, unknown>, name: string) => ({
    get: async (key: string) => ({ [key]: structuredClone(data[key]) }),
    set: async (patch: Record<string, unknown>) => {
      writes.push(name);
      Object.assign(data, structuredClone(patch));
    },
  });
  const storage = { local: area(local, "local"), sync: area(sync, "sync") };
  const activate = () => {
    (globalThis as Record<string, unknown>).chrome = { storage };
    return worker;
  };
  worker.setRetireHandler(async (old) => {
    assert.equal((local.agent as AgentIdentity).id, old.id);
    retired.push(old.id);
  });
  return { activate, local, sync, storage, writes, retired };
}

test("fresh install adopts sync, stores a separate local device, and does not echo the same link", async () => {
  const remote = rotatedIdentity(newIdentity());
  const a = await install(undefined, remote);
  const worker = a.activate();
  assert.deepEqual(await worker.getIdentity(), remote);
  assert.equal(a.local.agentAdopted, true);
  const [first, second] = await Promise.all([worker.getDevice(), worker.getDevice()]);
  assert.match(first, ID_RE);
  assert.equal(first, second);
  assert.equal(a.local.agentDevice, first);
  assert.deepEqual(await worker.getIdentity(remote), remote);
  assert.deepEqual(a.sync, { agent: remote });
  assert.deepEqual(a.writes, ["local", "local"]);
  const b = await install(undefined, remote);
  assert.notEqual(await b.activate().getDevice(), first);
});

test("creation rechecks sync after the local write and adopts an intervening winner", async () => {
  const a = await install();
  const remote = rotatedIdentity(newIdentity());
  const set = a.storage.local.set;
  a.storage.local.set = async (data) => {
    await set(data);
    a.sync.agent = remote;
  };
  assert.deepEqual(await a.activate().getIdentity(), remote);
  assert.deepEqual(a.writes, ["local", "local"]);
  assert.equal(a.retired.length, 1);
  assert.equal(a.local.agentAdopted, true);
});

test("sync unavailable: keep the local link and retry without overwriting an unseen change", async () => {
  const local = newIdentity();
  const remote = rotatedIdentity(local);
  const a = await install(local, remote);
  const get = a.storage.sync.get;
  a.storage.sync.get = async () => { throw new Error("unavailable"); };
  const worker = a.activate();
  assert.deepEqual(await worker.getIdentity(), local);
  await assert.rejects(worker.changeLink());
  assert.deepEqual(a.writes, []);
  assert.deepEqual(a.retired, []);
  a.storage.sync.get = get;
  assert.deepEqual(await worker.getIdentity(), remote);
  assert.deepEqual(a.retired, [local.id]);
});

test("a failed sync write when changing the link does not retire the current link", async () => {
  const old = newIdentity();
  const a = await install(old, old);
  a.storage.sync.set = async () => { throw new Error("quota"); };
  await assert.rejects(a.activate().changeLink(), /quota/);
  assert.deepEqual(a.retired, []);
  assert.deepEqual(a.local.agent, old);
});

test("two simultaneous installs converge, retire only the loser and repair a late losing write", async () => {
  const a = await install();
  const b = await install();
  const [one, again] = await Promise.all([a.activate().getIdentity(), a.activate().getIdentity()]);
  assert.deepEqual(one, again);
  assert.deepEqual(a.writes, ["local", "sync"]);
  const two = await b.activate().getIdentity();
  const winner = winningIdentity(one, two);
  const loser = winner === one ? two : one;
  a.sync.agent = two;
  b.sync.agent = one;
  assert.deepEqual(await a.activate().getIdentity(two), winner);
  assert.deepEqual(await b.activate().getIdentity(one), winner);
  for (const p of [a, b]) {
    assert.deepEqual(p.local.agent, winner);
    assert.deepEqual(p.sync, { agent: winner });
    p.sync.agent = loser;
    await p.activate().getIdentity(loser);
    assert.deepEqual(p.sync.agent, winner);
  }
  assert.deepEqual([...a.retired, ...b.retired], [loser.id]);
});

test("migration retains v0.4.0 credentials and assigns the timestamp just once", async () => {
  const { id, secret, token } = newIdentity();
  const legacy = { id, secret, token };
  const a = await install(legacy);
  const before = Date.now();
  const migrated = await a.activate().getIdentity();
  assert.ok(migrated.createdAt >= before && migrated.createdAt <= Date.now());
  assert.deepEqual(migrated, { ...legacy, gen: 0, createdAt: migrated.createdAt });
  assert.deepEqual(a.sync, { agent: migrated });
  assert.deepEqual(await a.activate().getIdentity(), migrated);
  assert.deepEqual(a.writes, ["local", "sync"]);
  const b = await install(legacy, { ...newIdentity(), createdAt: 1 });
  assert.deepEqual(await b.activate().getIdentity(), b.sync.agent);
  assert.deepEqual(b.retired, [id]);
});

test("changeLink rotates all credentials, even when called on an adopted link, and other computers follow", async () => {
  const old = { ...newIdentity(), gen: 4 };
  const a = await install(undefined, old);
  const worker = a.activate();
  await worker.getIdentity();
  const device = await worker.getDevice();
  const url = await worker.changeLink();
  const next = a.local.agent as AgentIdentity;
  assert.equal(url, connectorUrl(next.id, next.token, String(a.local.devRelayUrl)));
  assert.equal(next.gen, 5);
  for (const k of ["id", "secret", "token"] as const) assert.notEqual(next[k], old[k]);
  assert.equal(a.local.agentAdopted, false);
  assert.equal(await worker.getDevice(), device);
  assert.deepEqual(a.sync, { agent: next });
  assert.deepEqual(a.retired, [old.id]);
  const b = await install(old, next);
  assert.deepEqual(await b.activate().getIdentity(next), next);
  assert.deepEqual(b.retired, [old.id]);
  assert.equal(b.local.agentAdopted, true);
});
