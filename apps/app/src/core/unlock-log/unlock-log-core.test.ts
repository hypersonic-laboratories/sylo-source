// The Unlock Log read on the device against the real crypto core and a faked backend whose entries the core made, as each writer makes them:
// the device's authenticated `intent` entries, the backend's `read` entries and your Sylo's `release` entries holding a key-release Worker's
// receipts. The chain checked with `verify_log` (backend API spec, rules 71 to 78) and the receipts with the head your Sylo lists (key
// release spec, rule 37).
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { RoutinesFrame } from "@sylo/protocol/client/frames";
import type { KeySet } from "@sylo/protocol/keyrelease/binding";
import { describe, expect, it, vi } from "vitest";
import type { RoutineEvent } from "../chat/store.ts";
import { AppDevice } from "../device/app-device.ts";
import { appendIntent } from "../device/unlock-log.ts";
import { memoryStore } from "../platform/device-store.ts";
import type { UnlockLogEntry } from "./entries.ts";
import { type LogHead, LogKeeper } from "./keeper.ts";
import { NOT_YET_LOGGED_MS } from "./receipts.ts";
import { UnlockLogCore, type UnlockLogSource } from "./unlock-log-core.ts";

const NOW = Date.UTC(2026, 9, 12, 8, 0, 0);
const ORIGIN = "https://api.example.com";
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

function ok<T>(result: ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string }): T {
  if (!result.ok) {
    throw new Error(result.code);
  }
  return result;
}

interface StoredEntry {
  seq: number;
  at: number;
  writer: string;
  prev: Uint8Array | null;
  envelope: Uint8Array;
  hash: Uint8Array;
}

/**
 * A person's account: this device (an app device over a dev device's file), the backend's own instance of the core holding the chain and a
 * key-release Worker's keys, and a log the backend keeps and serves a page at a time, hashing each entry with the core.
 */
async function world() {
  let clock = NOW;
  const backend = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const raw = backend.createDevDevice();
  const genesis = ok(raw.genesis({ at: NOW, epochs: ["connectors", "conversation", "core"].map((scope) => ({ scope, epoch: 1, from: NOW })) })).head;
  const store = memoryStore();
  await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(raw.export()), heads: [encodeBase64url(genesis)] }));
  const device = await AppDevice.open(store, "staging", { now: () => clock, crypto });
  const chain = ok(backend.openChain({ heads: [genesis], pinned: null })).chain;
  const account = chain.last().account;
  const worker = backend.createKeyRelease().keyRelease;
  const keySet: KeySet = { env: "staging", generations: [{ generation: 1, sign: worker.signPk, recipient: worker.recipientPk, kem: 32 }] };
  const log: StoredEntry[] = [];
  const append = (writer: string, envelope: Uint8Array): StoredEntry => {
    const prev = log.at(-1)?.hash ?? null;
    const entry: StoredEntry = { seq: log.length + 1, at: clock, writer, prev, envelope, hash: new Uint8Array() };
    entry.hash = backend.logHash({ account, ...entry });
    log.push(entry);
    return entry;
  };
  const served: { pages: number; onPage?: (() => void) | undefined; bundleDown: boolean } = { pages: 0, bundleDown: false };
  const bundle = [genesis];
  const fetch = async (url: string, init: RequestInit): Promise<Response> => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/v1/bundle" && served.bundleDown) {
      return Response.json({ error: "unavailable" }, { status: 503 });
    }
    if (pathname === "/v1/bundle") {
      return Response.json({ heads: bundle.map(encodeBase64url) });
    }
    if (pathname === "/v1/devices") {
      return Response.json({ devices: [{ device: encodeBase64url(device.id), platform: "web", at: NOW, listed: true }] });
    }
    if (pathname === "/v1/unlock-log" && init.method === "POST") {
      const body = JSON.parse(String(init.body)) as { readonly envelope: string };
      const entry = append("app", decodeBase64url(body.envelope) ?? new Uint8Array());
      return Response.json({ seq: entry.seq, at: entry.at, hash: encodeBase64url(entry.hash) });
    }
    if (pathname === "/v1/unlock-log") {
      served.pages += 1;
      const page = logPage(log, Number(searchParams.get("after")), Number(searchParams.get("limit")));
      served.onPage?.();
      return Response.json(page);
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  };
  const target = { origin: ORIGIN, backendToken: async () => "token", fetch };
  const keeper = new LogKeeper(store);
  const chat = fakeChat();
  const source: UnlockLogSource = {
    device: async () => ({ id: device.id, logReader: () => device.logReader(keySet), adoptChain: (heads: readonly Uint8Array[]) => device.adoptChain(heads) }),
    target,
    keeper,
    chat,
    now: () => clock,
  };

  /** A session this device signs and logs, as the chat's signer does: its id. */
  const session = async (): Promise<Uint8Array> => {
    const signed = device.signSession(encodeBase64url(backend.createActivation().keyObject));
    if (signed === undefined) {
      throw new Error("no session");
    }
    const logged = {
      kept: (_account: Uint8Array, entry: LogHead) => void keeper.appended(account, entry),
      pin: async () => (await keeper.read(account)).pin,
    };
    await appendIntent({ ...target, now: () => clock, ...logged }, device, signed.intent);
    return ok(backend.decodeObject("intent", signed.intent)).id;
  };
  /** The backend's `read` entry for envelopes it served under an intent. */
  const read = (intent: Uint8Array): StoredEntry =>
    append(
      "backend",
      ok(chain.sealLogEntry({ entry: { event: "read", intent, items: [{ scope: "core", kind: "memory", id: "m1", version: 3 }] }, at: clock, now: clock }))
        .envelope,
    );
  /** A routine this device signs and logs. */
  const routine = async () => {
    const signed = await device.signRoutine({ schedule: { tz: "UTC", at: [420] }, scopes: ["core"] });
    if (!signed.ok) {
      throw new Error(signed.code);
    }
    await appendIntent({ ...target, now: () => clock }, device, signed.intent);
    return signed;
  };
  /** A release of `signed`'s keys with the next receipt of the Worker's chain, which your Sylo logs: the receipt and its id. */
  const receipts: { readonly receipt: Uint8Array; readonly id: Uint8Array }[] = [];
  const release = (signed: { readonly intent: Uint8Array }, options: { readonly logged?: boolean; readonly chainOf?: typeof receipts } = {}) => {
    const kept = options.chainOf ?? receipts;
    const deposit = device.deposit(signed.intent, worker.recipientPk) ?? new Uint8Array();
    const prev = kept.at(-1)?.id;
    const made = ok(
      worker.release({
        chain,
        intent: signed.intent,
        cancelled: [],
        now: clock,
        deposit,
        activationKey: backend.createActivation().keyObject,
        seq: kept.length + 1,
        ...(prev === undefined ? {} : { prev }),
        scopes: [{ scope: "core", epoch: 1 }],
        due: clock,
      }),
    );
    const id = ok(backend.decodeObject("receipt", made.receipt)).id;
    kept.push({ receipt: made.receipt, id });
    if (options.logged !== false) {
      append("service", ok(chain.sealLogEntry({ entry: { event: "release", receipt: made.receipt }, at: clock, now: clock })).envelope);
    }
    return { seq: kept.length, id: encodeBase64url(id) };
  };
  /** A head after the chain's last, listing `devices` and the same epochs, at `at`; the backend serves it from then on. */
  const addHead = (devices: readonly DevDevice[], at: number) => {
    const last = chain.last();
    const scopes = last.scopes.map((entry) => raw.epochEntry({ scope: entry.scope, epoch: entry.epoch, from: entry.from }));
    const entries = devices.map((each) => ({ entry: each.deviceEntry(), id: each.info().id }));
    entries.sort((a, b) => compareBytes(a.id, b.id));
    const head = ok(raw.signHead({ seq: last.seq + 1, account, prev: last.head, at, devices: entries.map((each) => each.entry), scopes })).head;
    ok(chain.extend(head));
    bundle.push(head);
  };
  return {
    addHead,
    backend,
    raw,
    chain,
    account,
    device,
    log,
    served,
    append,
    session,
    read,
    routine,
    release,
    chat,
    keeper,
    core: () => new UnlockLogCore(source),
    /** A core over the same account with part of what it reads from changed. */
    coreWith: (change: Partial<UnlockLogSource>) => new UnlockLogCore({ ...source, ...change }),
    tick: (ms: number) => {
      clock += ms;
    },
    now: () => clock,
  };
}

/** A page of `get_unlock_log` (backend API spec, rule 69) from the entries the backend keeps. */
function logPage(log: readonly StoredEntry[], after: number, limit: number) {
  const page = log.filter((entry) => entry.seq > after).slice(0, limit);
  const last = log.at(-1);
  const end = page.at(-1)?.seq;
  return {
    entries: page.map((entry) => ({
      seq: entry.seq,
      at: entry.at,
      writer: entry.writer,
      ...(entry.prev === null ? {} : { prev: encodeBase64url(entry.prev) }),
      envelope: encodeBase64url(entry.envelope),
    })),
    ...(last === undefined ? {} : { head: { seq: last.seq, hash: encodeBase64url(last.hash) } }),
    ...(end !== undefined && end < log.length ? { next: end } : {}),
  };
}

function fakeChat() {
  let routines: RoutinesFrame | undefined;
  const listeners = new Set<(event: RoutineEvent) => void>();
  return {
    getSnapshot: () => ({ routines }),
    onRoutines: (listener: (event: RoutineEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    list: (next: RoutinesFrame) => {
      routines = next;
      for (const listener of listeners) {
        listener({ kind: "routines", routines: next });
      }
    },
  };
}

function listing(releases: RoutinesFrame["releases"], titled?: { readonly routine: string; readonly id: Uint8Array }): RoutinesFrame {
  const id = titled === undefined ? "" : encodeBase64url(titled.id);
  return {
    type: "routines",
    routines:
      titled === undefined
        ? []
        : [
            {
              routine: titled.routine,
              title: "Morning brief",
              schedule: { tz: "UTC", at: [420] },
              scopes: [{ scope: "core", epoch: 1 }],
              root: id,
              intent: id,
              exp: NOW + 1,
              state: "active",
            },
          ],
    ...(releases === undefined ? {} : { releases }),
  };
}

function kinds(entries: readonly UnlockLogEntry[]): string[] {
  return entries.map((entry) => entry.kind);
}

/** Byte strings in their order, as a head lists its devices. */
function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const at = a.findIndex((byte, index) => byte !== b[index]);
  return at < 0 ? a.length - b.length : (a[at] ?? 0) - (b[at] ?? 0);
}

describe("the Unlock Log on the device", () => {
  it("reads a good chain: this device's session, the backend's read under it, and a release whose receipt is the head your Sylo lists", async () => {
    const w = await world();
    const sessionId = await w.session();
    w.read(sessionId);
    const signed = await w.routine();
    w.tick(60_000);
    const head = w.release(signed);
    w.chat.list(listing({ since: NOW - 1000, ...head }, signed));
    const core = w.core();
    await core.refresh();
    const { status, entries, checks } = core.getSnapshot();
    expect(status).toBe("ready");
    expect(checks.chain).toEqual({ ok: true, seq: 4 });
    expect(checks.releases).toMatchObject({ state: "matched", head });
    expect(kinds(entries)).toEqual(["release", "intent", "read", "intent"]);
    expect(entries.every((entry) => entry.suspect.length === 0)).toBe(true);
    const [released, routineIntent, readEntry, sessionEntry] = entries;
    expect(sessionEntry).toMatchObject({
      kind: "intent",
      writer: "app",
      intent: {
        kind: "session",
        device: { kind: "this" },
        scopes: [
          { scope: "conversation", epoch: 1 },
          { scope: "core", epoch: 1 },
        ],
      },
    });
    expect(readEntry).toMatchObject({ kind: "read", under: { kind: "session" }, items: [{ scope: "core", kind: "memory", id: "m1", version: 3 }] });
    expect(routineIntent).toMatchObject({ kind: "intent", intent: { kind: "routine", routine: { id: signed.routine, title: "Morning brief" } } });
    expect(released).toMatchObject({
      kind: "release",
      writer: "service",
      check: "verified",
      receipt: { seq: 1, scopes: [{ scope: "core", epoch: 1 }] },
      under: { kind: "routine", routine: { title: "Morning brief" } },
    });
    // The pin moved to the head, past the entries this device appended.
    const kept = await w.keeper.read(w.account);
    expect(kept.pin?.seq).toBe(4);
    expect(kept.appended).toEqual([]);
    expect(kept.releases?.matched).toEqual(head);
  });

  it("shows nothing but the failure when a link is broken", async () => {
    const w = await world();
    const sessionId = await w.session();
    w.read(sessionId);
    w.read(sessionId);
    const second = w.log[1];
    if (second?.prev === null || second === undefined) {
      throw new Error("no second entry");
    }
    second.prev = new Uint8Array(32).fill(7);
    const core = w.core();
    await core.refresh();
    expect(core.getSnapshot()).toMatchObject({ status: "ready", entries: [], checks: { chain: { ok: false, code: "log_broken" } } });
  });

  it("refuses a log that rewrote an entry this device appended, and one shorter than its pin", async () => {
    const w = await world();
    const sessionId = await w.session();
    w.read(sessionId);
    const first = w.core();
    await first.refresh();
    expect(first.getSnapshot().checks.chain).toEqual({ ok: true, seq: 2 });
    w.log.pop();
    const shorter = w.core();
    await shorter.refresh();
    expect(shorter.getSnapshot().checks.chain).toEqual({ ok: false, code: "log_stale" });

    const fresh = await world();
    const appended = await fresh.session();
    fresh.read(appended);
    const rewritten = fresh.log[0];
    const other = fresh.log[1];
    if (rewritten === undefined || other === undefined) {
      throw new Error("no entries");
    }
    // The backend swaps the device's own entry for another, every hash after it made again, so only the hash this device kept shows it.
    const appendedHash = rewritten.hash;
    rewritten.envelope = other.envelope;
    rewritten.hash = fresh.backend.logHash({ account: fresh.account, ...rewritten });
    other.prev = rewritten.hash;
    other.hash = fresh.backend.logHash({ account: fresh.account, ...other });
    const forked = fresh.core();
    await forked.refresh();
    // the fork names the entry and its two hashes; no carried checkpoint showed it, so no key is named (backend API rule 73)
    expect(forked.getSnapshot().checks.chain).toEqual({
      ok: false,
      code: "log_fork",
      fork: { seq: 1, held: encodeBase64url(appendedHash), served: encodeBase64url(rewritten.hash) },
    });
  });

  it("counts a carried pin that verifies, refuses one that names another hash for an entry, and shows one no listed key signed as suspect", async () => {
    const w = await world();
    const sessionId = await w.session();
    w.read(sessionId);
    const intent = w.device.signSession(encodeBase64url(w.backend.createActivation().keyObject))?.intent ?? new Uint8Array();
    const pinned = (signer: DevDevice, pin: { readonly seq: number; readonly hash: Uint8Array }) =>
      ok(signer.logEntry({ chain: w.chain, intent, at: w.now(), now: w.now(), pin })).envelope;
    const good = w.log[0];
    if (good === undefined) {
      throw new Error("no entry");
    }
    w.append("app", pinned(w.raw, { seq: good.seq, hash: good.hash }));
    // A device of the account that no head lists: it holds the account's keys, so its entry opens authenticated, but its pin counts for nothing.
    const { words, wrap } = w.raw.recovery(w.chain);
    const unlisted = ok(w.backend.recoverDevDevice({ chain: w.chain, words, wrap })).device;
    w.append("app", pinned(unlisted, { seq: good.seq, hash: good.hash }));
    const core = w.core();
    await core.refresh();
    const { entries, checks } = core.getSnapshot();
    expect(checks.chain).toEqual({ ok: true, seq: 4 });
    expect(entries[1]?.suspect).toEqual([]);
    expect(entries[0]?.suspect).toEqual(["pin-unsigned"]);

    w.append("app", pinned(w.raw, { seq: good.seq, hash: new Uint8Array(32).fill(1) }));
    const forked = w.core();
    await forked.refresh();
    expect(forked.getSnapshot()).toMatchObject({ entries: [], checks: { chain: { ok: false, code: "log_fork" } } });
  });

  it("carries its own pin once it verified the log, which fails a device shown another history, whatever writer the entry is labelled with", async () => {
    const w = await world();
    await w.session();
    await w.core().refresh();
    await w.session();
    // Another device of the account, whose own store holds nothing of the log yet, reads the same history: the pin counts and agrees.
    const elsewhere = () => w.coreWith({ keeper: new LogKeeper(memoryStore()) });
    const agreeing = elsewhere();
    await agreeing.refresh();
    expect(agreeing.getSnapshot()).toMatchObject({ entries: [{ suspect: [] }, { suspect: [] }], checks: { chain: { ok: true, seq: 2 } } });

    // The backend shows that device a rewritten first entry, each hash after it made anew.
    const [first, carrying] = w.log;
    if (first === undefined || carrying === undefined) {
      throw new Error("two entries");
    }
    const account = w.chain.last().account;
    const intent = w.device.signSession(encodeBase64url(w.backend.createActivation().keyObject))?.intent ?? new Uint8Array();
    const pinned = first.hash;
    first.envelope = ok(w.raw.logEntry({ chain: w.chain, intent, at: w.now(), now: w.now() })).envelope;
    first.hash = w.backend.logHash({ account, ...first });
    carrying.prev = first.hash;
    for (const writer of ["app", "service", "backend"]) {
      carrying.writer = writer;
      carrying.hash = w.backend.logHash({ account, ...carrying });
      const forked = elsewhere();
      await forked.refresh();
      expect(forked.getSnapshot(), writer).toMatchObject({
        entries: [],
        checks: {
          chain: {
            ok: false,
            code: "log_fork",
            fork: { seq: 1, held: encodeBase64url(first.hash), served: encodeBase64url(pinned), pin: { entry: 2, device: { kind: "this" } } },
          },
        },
      });
    }
  });

  it("judges a pin by a device added since its last read against the newer heads, not as unsigned", async () => {
    const w = await world();
    await w.session();
    const core = w.core();
    await core.refresh();
    const { words, wrap } = w.raw.recovery(w.chain);
    const second = ok(w.backend.recoverDevDevice({ chain: w.chain, words, wrap })).device;
    w.addHead([w.raw, second], NOW + 1000);
    const intent = w.device.signSession(encodeBase64url(w.backend.createActivation().keyObject))?.intent ?? new Uint8Array();
    const good = { seq: 1, hash: w.log[0]?.hash ?? new Uint8Array() };
    w.append("app", ok(second.logEntry({ chain: w.chain, intent, at: w.now(), now: w.now(), pin: good })).envelope);
    await core.refresh();
    expect(core.getSnapshot()).toMatchObject({ entries: [{ seq: 2, suspect: [] }, { seq: 1 }], checks: { chain: { ok: true, seq: 2 } } });
  });

  it("keeps no judgement of a new device's pin made without the newer heads: the read fails, and the next one counts it", async () => {
    const w = await world();
    await w.session();
    const core = w.core();
    await core.refresh();
    const { words, wrap } = w.raw.recovery(w.chain);
    const second = ok(w.backend.recoverDevDevice({ chain: w.chain, words, wrap })).device;
    w.addHead([w.raw, second], NOW + 1000);
    const intent = w.device.signSession(encodeBase64url(w.backend.createActivation().keyObject))?.intent ?? new Uint8Array();
    const good = { seq: 1, hash: w.log[0]?.hash ?? new Uint8Array() };
    w.append("app", ok(second.logEntry({ chain: w.chain, intent, at: w.now(), now: w.now(), pin: good })).envelope);
    w.served.bundleDown = true;
    await core.refresh();
    expect(core.getSnapshot()).toMatchObject({ failure: "unreachable", entries: [{ seq: 1 }] });
    w.served.bundleDown = false;
    await core.refresh();
    expect(core.getSnapshot()).toMatchObject({ entries: [{ seq: 2, suspect: [] }, { seq: 1 }], checks: { chain: { ok: true, seq: 2 } } });
    expect(core.getSnapshot().failure).toBeUndefined();
  });

  it("shows a read under an intent no entry logged, and an entry under the wrong writer, as suspect", async () => {
    const w = await world();
    w.read(new Uint8Array(32).fill(4));
    const sessionId = await w.session();
    w.append(
      "service",
      ok(w.chain.sealLogEntry({ entry: { event: "read", intent: sessionId, items: [{ scope: "core", blob: "b1" }] }, at: NOW, now: NOW })).envelope,
    );
    const core = w.core();
    await core.refresh();
    const [wrongWriter, , unlogged] = core.getSnapshot().entries;
    expect(unlogged?.suspect).toEqual(["unlogged-intent"]);
    expect(wrongWriter).toMatchObject({ suspect: ["writer"], items: [{ scope: "core", blob: "b1" }] });
  });

  it("tells a release not yet logged from one missing from the log after ten minutes, then matches once it's logged", async () => {
    const w = await world();
    const signed = await w.routine();
    const first = w.release(signed);
    const second = w.release(signed, { logged: false });
    w.chat.list(listing({ since: NOW - 1000, ...second }, signed));
    const core = w.core();
    const stop = core.watch();
    await core.refresh();
    expect(core.getSnapshot().checks.releases).toMatchObject({ state: "pending", head: second, missing: [2] });
    w.tick(NOT_YET_LOGGED_MS + 1000);
    await core.refresh();
    expect(core.getSnapshot().checks.releases).toMatchObject({ state: "missing", missing: [2] });
    expect(first.seq).toBe(1);
    const third = w.release(signed);
    w.chat.list(listing({ since: NOW - 1000, ...third }, signed));
    await core.refresh();
    expect(core.getSnapshot().checks.releases).toMatchObject({ state: "missing", missing: [2] });
    expect(core.getSnapshot().entries[0]).toMatchObject({ kind: "release", check: "unlinked", receipt: { seq: 3 } });
    stop();
    core.dispose();
  });

  it("reads again when your Sylo lists a new head while a screen watches, so a release shows without waiting", async () => {
    const w = await world();
    const signed = await w.routine();
    w.chat.list(listing({ since: NOW - 1000 }, signed));
    const core = w.core();
    const stop = core.watch();
    await core.refresh();
    expect(core.getSnapshot().checks.releases).toMatchObject({ state: "none" });
    const pagesBefore = w.served.pages;
    const head = w.release(signed);
    w.chat.list(listing({ since: NOW - 1000, ...head }, signed));
    await vi.waitFor(() => expect(core.getSnapshot().checks.releases.state).toBe("matched"));
    expect(w.served.pages).toBeGreaterThan(pagesBefore);
    expect(core.getSnapshot().entries[0]).toMatchObject({ kind: "release", check: "verified" });
    stop();
    core.dispose();
  });

  it("tells the person the release chain restarted, keeping the head it matched before, and checks the new chain from its first receipt", async () => {
    const w = await world();
    const signed = await w.routine();
    const before = w.release(signed);
    w.chat.list(listing({ since: NOW - 1000, ...before }, signed));
    const core = w.core();
    await core.refresh();
    expect(core.getSnapshot().checks.releases).toMatchObject({ state: "matched", restarts: [] });
    w.tick(60_000);
    const since = w.now();
    w.tick(1000);
    const restarted: { readonly receipt: Uint8Array; readonly id: Uint8Array }[] = [];
    const after = w.release(signed, { chainOf: restarted });
    w.chat.list(listing({ since, ...after }, signed));
    await core.refresh();
    const { checks, entries } = core.getSnapshot();
    expect(checks.releases).toMatchObject({ state: "matched", head: after, restarts: [{ since, before: NOW - 1000, matched: before }] });
    expect(entries.filter((entry) => entry.kind === "release").map((entry) => (entry.kind === "release" ? entry.check : undefined))).toEqual([
      "verified",
      "before-restart",
    ]);
  });

  it("is unavailable without a device, and keeps what it read when the backend can't be reached", async () => {
    const w = await world();
    await w.session();
    const none = new UnlockLogCore({ device: async () => undefined, target: { origin: ORIGIN, backendToken: async () => "token" }, keeper: w.keeper });
    await none.refresh();
    expect(none.getSnapshot().status).toBe("unavailable");
    const core = w.core();
    await core.refresh();
    expect(core.getSnapshot().entries).toHaveLength(1);
    const unreachable = new UnlockLogCore({
      device: async () => ({ id: w.device.id, logReader: () => w.device.logReader(undefined), adoptChain: async () => true }),
      target: {
        origin: ORIGIN,
        backendToken: async () => "token",
        fetch: async () => {
          throw new TypeError("offline");
        },
      },
      keeper: w.keeper,
    });
    await unreachable.refresh();
    expect(unreachable.getSnapshot()).toMatchObject({ status: "idle", failure: "unreachable", entries: [] });
  });

  it("tells a read that couldn't reach the backend from one this device's store or its check failed, and forgets why once a read passes", async () => {
    const w = await world();
    await w.session();
    const store = memoryStore();
    const locked: { isLocked: boolean } = { isLocked: true };
    const brokenStore = {
      get: async (key: string) => (locked.isLocked ? Promise.reject(new Error("keychain locked")) : store.get(key)),
      set: async (key: string, value: string) => (locked.isLocked ? Promise.reject(new Error("keychain locked")) : store.set(key, value)),
      delete: (key: string) => store.delete(key),
    };
    const stored = w.coreWith({ keeper: new LogKeeper(brokenStore) });
    await stored.refresh();
    expect(stored.getSnapshot()).toMatchObject({ status: "idle", failure: "storage", entries: [] });
    locked.isLocked = false;
    await stored.refresh();
    expect(stored.getSnapshot()).toMatchObject({ status: "ready", entries: [{ kind: "intent" }] });
    expect("failure" in stored.getSnapshot()).toBe(false);

    const checked = w.coreWith({
      device: async () => ({
        id: w.device.id,
        logReader: () => {
          throw new Error("the crypto core's instance ended");
        },
        adoptChain: async () => true,
      }),
    });
    await checked.refresh();
    expect(checked.getSnapshot()).toMatchObject({ status: "idle", failure: "crypto" });
    // a later read that fails keeps what was read before, and says why this one failed
    locked.isLocked = true;
    w.read(new Uint8Array(32).fill(4));
    await stored.refresh();
    expect(stored.getSnapshot()).toMatchObject({ status: "ready", failure: "storage", entries: [{ kind: "intent" }] });
  });

  it("drops the releases' check of the read before when a read is refused, keeping the restarts this device saw", async () => {
    const w = await world();
    const signed = await w.routine();
    const head = w.release(signed);
    w.chat.list(listing({ since: NOW - 1000, ...head }, signed));
    const core = w.core();
    await core.refresh();
    expect(core.getSnapshot().checks.releases).toMatchObject({ state: "matched", head });
    // the backend now serves a shorter log than this device verified
    w.log.pop();
    await core.refresh();
    expect(core.getSnapshot()).toMatchObject({
      entries: [],
      checks: { chain: { ok: false, code: "log_stale" }, releases: { state: "unknown", restarts: [] } },
    });
  });

  it("settles a read asked for while another runs only once the read it asked for is done", async () => {
    const w = await world();
    await w.session();
    const core = w.core();
    let asked: Promise<void> | undefined;
    // the first read has its page; an entry lands after it, and a read is asked for then
    w.served.onPage = () => {
      w.served.onPage = undefined;
      w.read(new Uint8Array(32).fill(4));
      asked = core.refresh();
    };
    const first = core.refresh();
    await vi.waitFor(() => expect(asked).toBeDefined());
    await asked;
    expect(core.getSnapshot().entries).toHaveLength(2);
    await first;
    // once nothing is reading, a read asked for starts at once and settles when it is done
    w.read(new Uint8Array(32).fill(5));
    await core.refresh();
    expect(core.getSnapshot().entries).toHaveLength(3);
  });

  it("calls releases uncheckable, never failed, in a build that carries no key set", async () => {
    const w = await world();
    const signed = await w.routine();
    const head = w.release(signed);
    w.chat.list(listing({ since: NOW - 1000, ...head }, signed));
    const core = w.coreWith({
      device: async () => ({ id: w.device.id, logReader: () => w.device.logReader(undefined), adoptChain: (heads) => w.device.adoptChain(heads) }),
    });
    await core.refresh();
    const { checks, entries } = core.getSnapshot();
    expect(checks.releases).toEqual({ state: "uncheckable", since: NOW - 1000, restarts: [] });
    expect(entries[0]).toMatchObject({ kind: "release", check: "uncheckable", suspect: [] });
  });

  it("shows which device's key a fork's checkpoint came from and when a head removed it, and checks the rest once that key is set aside", async () => {
    const w = await world();
    const sessionId = await w.session();
    w.read(sessionId);
    // a second device of the account: listed, it signs a checkpoint naming another hash for this device's entry; then it is removed
    const { words, wrap } = w.raw.recovery(w.chain);
    const second = ok(w.backend.recoverDevDevice({ chain: w.chain, words, wrap })).device;
    w.addHead([w.raw, second], NOW + 1000);
    const intent = w.device.signSession(encodeBase64url(w.backend.createActivation().keyObject))?.intent ?? new Uint8Array();
    const forked = ok(second.logEntry({ chain: w.chain, intent, at: w.now(), now: w.now(), pin: { seq: 1, hash: new Uint8Array(32).fill(1) } })).envelope;
    const removedAt = NOW + 2000;
    w.addHead([w.raw], removedAt);
    w.append("app", forked);
    const core = w.core();
    await core.refresh();
    const { entries, checks } = core.getSnapshot();
    expect(entries).toEqual([]);
    const keys = [second.info().background.kid, second.info().passcode.kid].map(encodeBase64url);
    expect(checks.chain).toEqual({
      ok: false,
      code: "log_fork",
      fork: {
        seq: 1,
        held: encodeBase64url(w.log[0]?.hash ?? new Uint8Array()),
        served: encodeBase64url(new Uint8Array(32).fill(1)),
        pin: { entry: 3, key: expect.any(String), device: { kind: "unlisted" }, unlisted: { seq: 2, at: removedAt }, isDeviceRemoved: true, canSetAside: true },
      },
    });
    const signer = checks.chain?.ok === false ? checks.chain.fork?.pin : undefined;
    expect(keys).toContain(signer?.key);
    // only the key the fork names is set aside, and only as the person asks: another key changes nothing
    expect(await core.setAside(encodeBase64url(new Uint8Array(32).fill(9)))).toBe(false);
    expect(core.getSnapshot().checks.chain).toMatchObject({ ok: false, code: "log_fork" });
    expect(await core.setAside(signer?.key ?? "")).toBe(true);
    expect(core.getSnapshot().checks.chain).toEqual({ ok: true, seq: 3 });
    expect(core.getSnapshot().entries).toHaveLength(3);
    // kept on this device: a new core reads the log the same way
    const again = w.core();
    await again.refresh();
    expect(again.getSnapshot().checks.chain).toEqual({ ok: true, seq: 3 });
  });

  it("can't set aside the key of a device still on the account: its fork stays", async () => {
    const w = await world();
    const sessionId = await w.session();
    w.read(sessionId);
    const { words, wrap } = w.raw.recovery(w.chain);
    const second = ok(w.backend.recoverDevDevice({ chain: w.chain, words, wrap })).device;
    w.addHead([w.raw, second], NOW + 1000);
    const intent = w.device.signSession(encodeBase64url(w.backend.createActivation().keyObject))?.intent ?? new Uint8Array();
    w.append("app", ok(second.logEntry({ chain: w.chain, intent, at: w.now(), now: w.now(), pin: { seq: 1, hash: new Uint8Array(32).fill(1) } })).envelope);
    const core = w.core();
    await core.refresh();
    const { chain } = core.getSnapshot().checks;
    const signer = chain?.ok === false ? chain.fork?.pin : undefined;
    expect(signer).toMatchObject({ entry: 3, device: { kind: "listed" }, isDeviceRemoved: false, canSetAside: false });
    expect(signer).not.toHaveProperty("unlisted");
    expect(await core.setAside(signer?.key ?? "")).toBe(false);
    expect(core.getSnapshot().checks.chain).toMatchObject({ ok: false, code: "log_fork" });
  });
});
