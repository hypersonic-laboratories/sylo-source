// The open sign-in requests, kept sealed across a restart (signin-keeper.ts): never plaintext, written once keys are held, read back only with keys.
import { runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import { exportPackage, importPackage } from "../package.ts";
import type { RecordContext } from "../sealed-store.ts";
import type { Sylo } from "../sylo.ts";
import { anyStub, Blobs, homePerson, homeSigner, keysFor, makeEveryTable, packageKeys, restart } from "../test-package.ts";
import {
  ATTEMPTS_KEY,
  AttemptKeeper,
  CODE_TAIL_MS,
  CODE_WINDOW_KEY,
  HELD_IDS_KEY,
  JUDGED_MAX,
  JUDGED_MS,
  type KeptAttempt,
  type KeptRequest,
  SIGNINS_KEY,
  SigninKeeper,
} from "./signin-keeper.ts";

const NOW = 1_800_000_000_000;
const REQUEST: KeptRequest = {
  requestId: "AQEBAQEBAQEBAQEBAQEBAQ",
  runId: "run-1",
  offer: {
    fill: "AAECAwQFBgcICQoLDA0ODw",
    key: "k".repeat(40),
    origin: "https://login.bank.example",
    top: "https://www.bank.example",
    field: "password",
    username: true,
  },
  expires: 1_800_000_540_000,
  submit: undefined,
  mail: false,
};

function host(unlocked: { value: boolean }, noKeys = false): { kv: Map<string, unknown>; make: () => SigninKeeper; makeAttempts: () => AttemptKeeper } {
  const kv = new Map<string, unknown>();
  const seal = (_ctx: RecordContext, plain: Uint8Array): Uint8Array => plain.map((byte) => byte ^ 0x5a);
  const open = (_ctx: RecordContext, sealed: Uint8Array): Uint8Array => sealed.map((byte) => byte ^ 0x5a);
  const parts = {
    kv: { get: (key: string) => kv.get(key), put: (key: string, value: unknown) => void kv.set(key, value), delete: (key: string) => void kv.delete(key) },
    keys: () =>
      noKeys
        ? undefined
        : {
            get unlocked() {
              return unlocked.value;
            },
            seal,
            open,
          },
  };
  return { kv, make: () => new SigninKeeper(parts), makeAttempts: () => new AttemptKeeper(parts) };
}

describe("the sign-in keeper", () => {
  it("writes the open requests sealed, so neither the site nor the key is in storage in the clear", () => {
    const keys = { value: true };
    const { kv, make } = host(keys);
    make().save([REQUEST], NOW);
    const stored = kv.get(SIGNINS_KEY) as Uint8Array;
    expect(stored).toBeInstanceOf(Uint8Array);
    expect(new TextDecoder().decode(stored)).not.toContain("bank.example");
  });

  it("reads them back for a new instance once keys are held, and nothing while they are not", () => {
    const keys = { value: true };
    const { make } = host(keys);
    make().save([REQUEST], NOW);
    const again = make();
    expect(again.load()).toEqual([JSON.parse(JSON.stringify(REQUEST))]);
    keys.value = false;
    expect(make().load()).toEqual([]);
  });

  it("brings back that a device asked the person for a request, reads one kept before that was kept, and drops one whose word is no yes or no", () => {
    const { make } = host({ value: true });
    make().save(
      [
        { ...REQUEST, asked: true },
        { ...REQUEST, requestId: "older" },
        { ...REQUEST, asked: "level" as never },
      ],
      NOW,
    );
    expect(
      make()
        .load()
        .map((each) => [each.requestId, each.asked]),
    ).toEqual([
      [REQUEST.requestId, true],
      ["older", undefined],
    ]);
  });

  it("holds a write for keys it does not have yet, and writes it when they come: never plaintext", () => {
    const keys = { value: false };
    const { kv, make } = host(keys);
    const keeper = make();
    keeper.save([REQUEST], NOW);
    expect(kv.has(SIGNINS_KEY)).toBe(false);
    keys.value = true;
    keeper.flush();
    expect(kv.has(SIGNINS_KEY)).toBe(true);
  });

  it("drops the value when no request is open, and ignores a value that is not a list of requests", () => {
    const keys = { value: true };
    const { kv, make } = host(keys);
    const keeper = make();
    keeper.save([REQUEST], NOW);
    keeper.save([], NOW);
    expect(kv.has(SIGNINS_KEY)).toBe(false);
    kv.set(
      SIGNINS_KEY,
      new TextEncoder().encode("not json").map((byte) => byte ^ 0x5a),
    );
    expect(make().load()).toEqual([]);
  });

  // The window in which a code is awaited (G10): plain, keyless, and content-free.
  const CodeRequest: KeptRequest = { ...REQUEST, offer: { ...REQUEST.offer, field: "code" } };
  const window = (kv: Map<string, unknown>) => kv.get(CODE_WINDOW_KEY) as { until: number; ids: [string, number][] };

  it.each([
    ["no keys are held at all", () => host({ value: true }, true)],
    ["the keys are locked", () => host({ value: false })],
    ["the keys are held", () => host({ value: true })],
  ])("opens the window on a code request's save, whatever the keys: %s, and keeps no site, run, digit or word in it", (_name, make) => {
    const { kv, make: keeper } = make();
    keeper().save([CodeRequest], NOW);
    expect(window(kv)).toEqual({ until: CodeRequest.expires + CODE_TAIL_MS, ids: [] });
    expect(JSON.stringify(window(kv))).not.toMatch(/example|run-1|bank|password/);
  });

  it("opens no window for a password's request or a link's, and lowers it to the tail only when no code request is open", () => {
    const { kv, make } = host({ value: true });
    const keeper = make();
    keeper.save([REQUEST], NOW);
    expect(window(kv).until).toBeLessThanOrEqual(NOW + CODE_TAIL_MS);
    keeper.save(
      [{ ...REQUEST, offer: { link: true, where: "cloud", origin: "https://a.example", top: "https://a.example", field: "code", username: false } }],
      NOW,
    );
    expect(window(kv).until).toBeLessThanOrEqual(NOW + CODE_TAIL_MS);
    keeper.save([CodeRequest], NOW);
    expect(window(kv).until).toBe(CodeRequest.expires + CODE_TAIL_MS);
    // a password's request beside it lowers nothing; the code request ending lowers it to the tail from then
    keeper.save([CodeRequest, REQUEST], NOW + 1_000);
    expect(window(kv).until).toBe(CodeRequest.expires + CODE_TAIL_MS);
    keeper.save([REQUEST], NOW + 2_000);
    expect(window(kv).until).toBe(NOW + 2_000 + CODE_TAIL_MS);
    // never raised by a save with none open
    keeper.save([], NOW + 3_000);
    expect(window(kv).until).toBe(NOW + 2_000 + CODE_TAIL_MS);
  });

  it("judges a code-shaped message a code while the window is open and the tail runs, and not after", () => {
    const { make } = host({ value: true }, true);
    const keeper = make();
    expect(keeper.judge("m-0", NOW)).toBe(false);
    keeper.save([CodeRequest], NOW);
    expect(keeper.judge("m-1", NOW)).toBe(true);
    keeper.save([], NOW);
    expect(keeper.judge("m-2", NOW + CODE_TAIL_MS - 1_000)).toBe(true);
    expect(keeper.judge("m-3", NOW + CODE_TAIL_MS + 1_000)).toBe(false);
  });

  it("keeps an id judged a code across a new instance, so its resend is a code after the window shut, and lets it lapse after seven days and past 256", () => {
    const { kv, make } = host({ value: true }, true);
    const first = make();
    first.save([CodeRequest], NOW);
    expect(first.judge("m-1", NOW)).toBe(true);
    first.save([], NOW);
    const later = NOW + CODE_TAIL_MS + 60_000;
    expect(make().judge("m-9", later)).toBe(false);
    expect(make().judge("m-1", later)).toBe(true);
    expect(make().judge("m-1", NOW + JUDGED_MS + 1)).toBe(true);
    expect(make().judge("m-1", NOW + 2 * JUDGED_MS + CODE_TAIL_MS)).toBe(false);
    first.save([CodeRequest], NOW);
    for (let i = 0; i < JUDGED_MAX + 10; i++) {
      first.judge(`n-${i}`, NOW + i);
    }
    expect(window(kv).ids).toHaveLength(JUDGED_MAX);
    expect(window(kv).ids.some(([id]) => id === "n-0")).toBe(false);
    expect(window(kv).ids.at(-1)?.[0]).toBe(`n-${JUDGED_MAX + 9}`);
  });

  it("counts requests kept before the window was kept as open, until the next save", () => {
    const { kv, make } = host({ value: true });
    make().save([CodeRequest], NOW);
    kv.delete(CODE_WINDOW_KEY);
    const restarted = make();
    expect(restarted.judge("m-1", NOW + 10 * CODE_TAIL_MS)).toBe(true);
    // the record now exists, and the window stays open for every other message until the next save
    expect(make().judge("m-2", NOW + 10 * CODE_TAIL_MS + 1)).toBe(true);
    expect(make().judge("m-3", NOW + 10 * CODE_TAIL_MS + 2)).toBe(true);
    // the restore's save, with no code request open, lowers it to the tail
    restarted.save([], NOW + 10 * CODE_TAIL_MS);
    expect(make().judge("m-4", NOW + 10 * CODE_TAIL_MS + CODE_TAIL_MS + 1)).toBe(false);
    expect(make().judge("m-2", NOW + 10 * CODE_TAIL_MS + CODE_TAIL_MS + 1)).toBe(true);
  });

  it("judges a message a code while a code request is open in memory (`awaitedUntil`) whatever the window says, and raises the window to its end and the tail", () => {
    const { kv, make } = host({ value: true });
    const keeper = make();
    expect(keeper.judge("m-1", NOW)).toBe(false);
    expect(keeper.judge("m-1", NOW, NOW + 60_000)).toBe(true);
    expect(kv.get(CODE_WINDOW_KEY)).toEqual({ until: NOW + 60_000 + CODE_TAIL_MS, ids: [["m-1", NOW]] });
    // never lowered by a request that ends sooner
    expect(keeper.judge("m-2", NOW + 1, NOW + 1_000)).toBe(true);
    expect((kv.get(CODE_WINDOW_KEY) as { until: number }).until).toBe(NOW + 60_000 + CODE_TAIL_MS);
  });
});

describe("the ids judged while a Sylo is held back from a computer", () => {
  const CodeRequest: KeptRequest = { ...REQUEST, offer: { ...REQUEST.offer, field: "code" } };
  const window = (kv: Map<string, unknown>) => kv.get(CODE_WINDOW_KEY) as { until: number; ids: [string, number][] } | undefined;
  const held = (kv: Map<string, unknown>) => kv.get(HELD_IDS_KEY) as { ids: [string, number][] } | undefined;

  it("notes an id under its own key by shape alone, with no window and no request, and writes nothing else", () => {
    const { kv, make } = host({ value: true }, true);
    const keeper = make();
    expect(keeper.judgeHeld("m-1", NOW)).toBe(true);
    expect(keeper.judgeHeld("m-2", NOW + 1)).toBe(true);
    expect(held(kv)).toEqual({
      ids: [
        ["m-1", NOW],
        ["m-2", NOW + 1],
      ],
    });
    expect(window(kv)).toBeUndefined();
    expect(kv.has(SIGNINS_KEY)).toBe(false);
    expect(JSON.stringify(kv.get(HELD_IDS_KEY))).not.toMatch(/example|run-1|bank|password/);
  });

  it("judges a noted id a code whatever window there is, and no other message, for seven days and at most 256", () => {
    const { kv, make } = host({ value: true }, true);
    make().judgeHeld("m-1", NOW);
    // the package brought a shut window
    kv.set(CODE_WINDOW_KEY, { until: 0, ids: [] });
    const later = NOW + 10 * CODE_TAIL_MS;
    expect(make().judge("m-1", later)).toBe(true);
    expect(make().judge("m-9", later)).toBe(false);
    expect(make().judge("m-1", NOW + 2 * JUDGED_MS)).toBe(false);
    const flood = make();
    for (let i = 0; i < JUDGED_MAX + 10; i++) {
      flood.judgeHeld(`n-${i}`, NOW + i);
    }
    expect(held(kv)?.ids).toHaveLength(JUDGED_MAX);
    expect(held(kv)?.ids.some(([id]) => id === "n-0")).toBe(false);
  });

  it("folds the noted ids into the window on the next save and deletes the key, the ids still judged (G20)", () => {
    const { kv, make } = host({ value: true }, true);
    const keeper = make();
    keeper.save([CodeRequest], NOW);
    keeper.judge("m-1", NOW);
    keeper.judgeHeld("m-2", NOW + 5);
    keeper.judgeHeld("m-1", NOW + 6);
    keeper.save([], NOW + 10);
    expect(held(kv)).toBeUndefined();
    expect(window(kv)?.ids).toEqual([
      ["m-2", NOW + 5],
      ["m-1", NOW + 6],
    ]);
    const later = NOW + 10 * CODE_TAIL_MS;
    expect(make().judge("m-2", later)).toBe(true);
    expect(make().judge("m-1", later)).toBe(true);
    expect(make().judge("m-3", later)).toBe(false);
  });

  it("does not fold while the Sylo is still held back, since the package to come replaces the window", () => {
    const kv = new Map<string, unknown>();
    let holding = true;
    const keeper = new SigninKeeper({
      kv: { get: (key) => kv.get(key), put: (key, value) => void kv.set(key, value), delete: (key) => void kv.delete(key) },
      keys: () => undefined,
      holding: () => holding,
    });
    keeper.judgeHeld("m-1", NOW);
    keeper.save([], NOW + 1);
    expect(held(kv)?.ids).toEqual([["m-1", NOW]]);
    holding = false;
    keeper.save([], NOW + 2);
    expect(held(kv)).toBeUndefined();
    expect(window(kv)?.ids).toEqual([["m-1", NOW]]);
  });
});

// A Sylo that comes back from a computer takes the computer's storage whole, bar the object's own keys (`package.ts`, OWN_KEYS and the caller's `keep`): the window is
// neither, so it travels, and the computer's replaces the cloud's (a code awaited at home is awaited in the cloud). The ids noted during the hold sit under their own key,
// which the move back keeps over the package (`home/back.ts`, G18 and G19).
describe("the window across a move back from a computer", () => {
  const used: DurableObjectStub<Sylo>[] = [];
  afterEach(async () => {
    for (const each of used.splice(0)) {
      await restart(each);
    }
  });

  it("travels in the package with the rest of the storage, and a keeper reads the computer's window in the cloud", async () => {
    const person = homePerson();
    const home = anyStub();
    const cloud = anyStub();
    used.push(home, cloud);
    const blobs = new Blobs();
    const now = Date.now();
    const atHome = { until: now + 20 * 60_000, ids: [["m-9", now - 1_000]] };
    const manifest = await runInDurableObject(home, async (_instance, state) => {
      makeEveryTable(state.storage);
      state.storage.kv.put(CODE_WINDOW_KEY, atHome);
      const done = await exportPackage({
        storage: state.storage,
        keys: packageKeys(await keysFor(state.storage, person), person),
        signer: homeSigner(person),
        sink: blobs,
        purpose: "backup",
        now: () => Date.now(),
      });
      if (!done.ok) {
        throw new Error(`the export was refused: ${done.code}`);
      }
      return done.manifest;
    });
    const read = await runInDurableObject(cloud, async (_instance, state) => {
      makeEveryTable(state.storage);
      // the cloud's own window from before the move: stale, and an id of its own
      state.storage.kv.put(CODE_WINDOW_KEY, { until: 0, ids: [["m-1", now - 5_000]] });
      const imported = await importPackage({
        storage: state.storage,
        keys: packageKeys(await keysFor(state.storage, person), person),
        source: blobs,
        manifest,
        expected: { purpose: "backup" },
      });
      expect(imported.ok).toBe(true);
      const keeper = new SigninKeeper({ kv: state.storage.kv, keys: () => undefined });
      return { window: state.storage.kv.get(CODE_WINDOW_KEY), open: keeper.judge("m-2", now), judged: keeper.judge("m-9", now + 10 * CODE_TAIL_MS) };
    });
    expect(read.window).toEqual(atHome);
    expect(read.open).toBe(true);
    expect(read.judged).toBe(true);
  });
});

const ATTEMPT: KeptAttempt = {
  id: "AAAAAAAAAAAAAAAAAAAAAA",
  runId: "run-1",
  site: "bank.example",
  sentTo: "ana.lima@mail.example",
  as: "ana.lima@mail.example",
  byCode: true,
  named: 1,
  approved: true,
  word: "Waiting for you",
  autoMs: 12_000,
  personWaiting: true,
  needsSteps: 0,
  wayIns: 1,
  tries: [["identifier@https://bank.example/login", 1]],
  passwordRefused: false,
  passwordFilled: false,
  submitted: true,
  movedDevice: false,
  barred: false,
  request: "AQEBAQEBAQEBAQEBAQEBAQ",
  waitKind: "code",
};

describe("the attempt keeper", () => {
  it("writes the attempts sealed, so neither the site nor the account the person named is in storage in the clear, and reads them back with keys", () => {
    const keys = { value: true };
    const { kv, makeAttempts: make } = host(keys);
    make().save({ attempts: [ATTEMPT], wrong: [{ runId: "run-1", site: "bank.example" }] });
    const stored = kv.get(ATTEMPTS_KEY) as Uint8Array;
    const clear = new TextDecoder().decode(stored);
    expect(clear).not.toContain("bank.example");
    expect(clear).not.toContain("ana.lima");
    expect(make().load()).toEqual({ attempts: [JSON.parse(JSON.stringify(ATTEMPT))], wrong: [{ runId: "run-1", site: "bank.example" }] });
    keys.value = false;
    expect(make().load()).toEqual({ attempts: [], wrong: [] });
  });

  it("holds a write for keys it does not have yet, drops the value when nothing is kept, and ignores a record that is no attempt", () => {
    const keys = { value: false };
    const { kv, makeAttempts: make } = host(keys);
    const keeper = make();
    keeper.save({ attempts: [ATTEMPT], wrong: [] });
    expect(kv.has(ATTEMPTS_KEY)).toBe(false);
    keys.value = true;
    keeper.flush();
    expect(kv.has(ATTEMPTS_KEY)).toBe(true);
    keeper.save({ attempts: [], wrong: [] });
    expect(kv.has(ATTEMPTS_KEY)).toBe(false);
    kv.set(
      ATTEMPTS_KEY,
      new TextEncoder().encode(JSON.stringify({ attempts: [{ id: 3 }, "x"], wrong: [{ runId: 1 }] })).map((byte) => byte ^ 0x5a),
    );
    expect(make().load()).toEqual({ attempts: [], wrong: [] });
  });

  it("keeps the login sites of an attempt's approval and binding, reads a record kept before them as it was, and drops one whose login site is not text", () => {
    const keys = { value: true };
    const { makeAttempts: make } = host(keys);
    const bound: KeptAttempt = { ...ATTEMPT, site: "zendesk.example", approvedSite: "acme.zendesk.example", loginSite: "acme.zendesk.example" };
    make().save({ attempts: [bound, ATTEMPT], wrong: [] });
    expect(make().load().attempts).toEqual([bound, ATTEMPT].map((each) => JSON.parse(JSON.stringify(each))));
    make().save({
      attempts: [{ ...ATTEMPT, approvedSite: 7 } as unknown as KeptAttempt, { ...ATTEMPT, loginSite: ["a"] } as unknown as KeptAttempt, ATTEMPT],
      wrong: [],
    });
    expect(make().load().attempts).toEqual([JSON.parse(JSON.stringify(ATTEMPT))]);
  });
});
