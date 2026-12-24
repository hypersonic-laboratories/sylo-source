// What the account's keys hold for the pod copies of "On its own" logins (crypto objects spec, rules 68 and 299 to 301; key release spec, rules 70 and 71), with the real
// crypto core: `logins` is held under a session sub-intent of exactly that one scope and under nothing a session or a conversation names, and `sealPodFill` is the only
// way the pod seals a login, refused where `logins` is not held, on another domain, on a host the person never fills, and for another version of the item.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RENEW_ABOVE_BYTES } from "./core-memory.ts";
import { buildKeySet, type KeyReleaseEnv, passStamp, redeem } from "./keyrelease.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TEST_BACKEND_URL, TestBackend } from "./test-backend.ts";
import { FIXTURE_PASSWORD, FIXTURE_USERNAME, fillKeyFor, podCopy, podPerson } from "./test-pod.ts";

const HOUR = 3_600_000;

/** A SyloKeys in a fresh object holding the person's conversation session, and `logins` too when `logins` says so. */
async function withKeys(run: (keys: SyloKeys, person: ReturnType<typeof podPerson>) => void | Promise<void>, logins = true): Promise<void> {
  const person = podPerson();
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const take = async (frame: ReturnType<typeof person.session>) => {
      const opened = await keys.openSession(
        decodeBase64url(frame.intent) ?? new Uint8Array(),
        decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
        async () => person.heads,
      );
      if (!opened.ok) {
        throw new Error(`refused: ${opened.code}`);
      }
      return opened.intent;
    };
    await take(person.session(keys.activationKey));
    if (logins) {
      await take(person.session(keys.activationKey, { kind: "sub", scopes: [person.current("logins")] }));
    }
    await run(keys, person);
  });
}

/** The inputs of one fill of a copy: a key the box made, its run, a fill id and the frame and the page. */
function fillOf(person: ReturnType<typeof podPerson>, origin: string, top: string, expires: number) {
  const { key, run, fill } = fillKeyFor(person);
  return { key, run, fill, origin, top, expires };
}

describe("the keys for a pod copy", () => {
  it("holds logins under a session sub-intent of that one scope and under no session of the conversation alone", async () => {
    await withKeys((keys) => expect(keys.liveFor("logins")?.kind).toBe("sub"), true);
    await withKeys((keys) => {
      expect(keys.liveFor("logins")).toBeUndefined();
      expect(keys.holds("logins")).toBe(false);
    }, false);
  });

  it("is served to a task by a device's sub-intent but never by a scope a session names", async () => {
    await withKeys((keys) => {
      expect(keys.liveFor("logins", { release: null })?.kind).toBe("sub");
      expect(keys.liveFor("logins", { release: "some-task" })?.kind).toBe("sub");
      expect(keys.liveFor("profile")).toBeUndefined();
    });
  });
});

describe("the memory a large call grew the core to", { timeout: 60_000 }, () => {
  const ctx = { use: "record", scope: "core", kind: "memory", id: "m1", version: 1 } as const;
  const large = new Uint8Array(2_000_000).fill(7);

  it("is given back at the idle tail: the pinned chain stays, the activation is new, and a session signed for it opens what was sealed before", async () => {
    await withKeys(async (keys, person) => {
      const sealed = keys.seal(ctx, large);
      const before = keys.activationKey;
      const head = keys.pinnedHead();
      expect(keys.giveBackMemory()).toBe(false);
      keys.dropKeys();
      expect(keys.giveBackMemory()).toBe(true);
      expect(keys.memoryBytes).toBeLessThan(RENEW_ABOVE_BYTES);
      expect(keys.pinnedHead()).toEqual(head);
      expect(keys.activationKey).not.toBe(before);
      const frame = person.session(keys.activationKey);
      const bytes = (text: string) => decodeBase64url(text) ?? new Uint8Array();
      expect(await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads)).toMatchObject({ ok: true });
      const opened = keys.open(ctx, sealed);
      expect([opened.length, opened.every((byte) => byte === 7)]).toEqual([large.length, true]);
    }, false);
  });

  it("stays while nothing grew it, while a call's key is in use, and at a home whose ticket names the activation", async () => {
    await withKeys((keys) => {
      const before = keys.activationKey;
      keys.dropKeys();
      expect(keys.giveBackMemory()).toBe(false);
      expect(keys.activationKey).toBe(before);
    }, false);
    await withKeys((keys) => {
      const callKey = keys.createCallKey();
      const checkpoint = keys.sealCallCheckpoint(callKey, "c1", new Uint8Array([1, 2]));
      keys.seal(ctx, large);
      keys.dropKeys();
      expect(keys.giveBackMemory()).toBe(false);
      expect(keys.openCallCheckpoint(callKey, "c1", checkpoint)).toEqual(new Uint8Array([1, 2]));
      callKey.drop();
      expect(keys.giveBackMemory()).toBe(true);
    }, false);
    await withKeys((keys) => {
      keys.channelKey();
      keys.seal(ctx, large);
      keys.dropKeys();
      expect(keys.giveBackMemory()).toBe(false);
    }, false);
  });
});

describe("makePodLogin", () => {
  it("makes a login the filler opens, whose copy sealPodFill then fills to the same login, and gives no password", async () => {
    await withKeys((keys, person) => {
      const [origin, top] = ["https://login.example.com", "https://www.example.com"];
      const box = fillKeyFor(person);
      const input = { key: box.key, run: box.run, fill: box.fill, origin, top, expires: Date.now() + HOUR, username: "ana@example.com" };
      const made = keys.makePodLogin(input);
      if (!made.ok) {
        throw new Error(made.code);
      }
      expect(Object.keys(made).sort()).toEqual(["copy", "domains", "item", "ok", "sealed", "version"]);
      expect(made.version).toBe(1);
      expect(made.domains).toEqual(["example.com"]);
      const opened = box.fillKey.openFill({ fill: box.fill, field: "password", origin, top, now: Date.now(), sealed: made.sealed });
      if (!opened.ok || opened.kind !== "login") {
        throw new Error("the fill did not open");
      }
      expect(opened.username).toBe("ana@example.com");
      expect(opened.item).toBe(made.item);
      expect(opened.password).toMatch(/^[A-Za-z0-9]{6}(-[A-Za-z0-9]{6}){3}$/);
      // Neither seal nor the rest of the result holds the password in the clear.
      expect(JSON.stringify(made)).not.toContain(opened.password);
      expect(new TextDecoder("latin1").decode(made.copy)).not.toContain(opened.password);
      // The copy it kept fills like any copy, to the same login.
      const again = fillKeyFor(person);
      const filled = keys.sealPodFill({
        copy: { item: made.item, version: made.version, sealed: made.copy },
        key: again.key,
        run: again.run,
        fill: again.fill,
        origin,
        top,
        expires: Date.now() + HOUR,
      });
      if (!filled.ok) {
        throw new Error(filled.code);
      }
      expect(again.fillKey.openFill({ fill: again.fill, field: "password", origin, top, now: Date.now(), sealed: filled.sealed })).toMatchObject({
        ok: true,
        username: "ana@example.com",
        password: opened.password,
        item: made.item,
      });
      // Another top-level site is refused, and another make draws another login.
      expect(keys.makePodLogin({ ...input, top: "https://evil.test" })).toMatchObject({ ok: false, code: "wrong_origin" });
      const other = keys.makePodLogin(input);
      expect(other.ok && other.item !== made.item).toBe(true);
    });
  });

  it("is refused where logins is not held (wrong_scope), whoever asks", async () => {
    await withKeys((keys, person) => {
      const box = fillKeyFor(person);
      const input = {
        key: box.key,
        run: box.run,
        fill: box.fill,
        origin: "https://login.example.com",
        top: "https://login.example.com",
        expires: Date.now() + HOUR,
      };
      expect(keys.makePodLogin(input)).toEqual({ ok: false, code: "wrong_scope" });
      expect(keys.makePodLogin(input, { release: "a-task" })).toEqual({ ok: false, code: "wrong_scope" });
    }, false);
  });
});

describe("sealPodFill", () => {
  it("seals the login for the fill, which the filler opens to the same username and password, and gives the seal alone", async () => {
    await withKeys((keys, person) => {
      const copy = podCopy(person);
      const box = fillKeyFor(person);
      const [origin, top] = ["https://login.example.com", "https://www.example.com"];
      const input = {
        copy: { item: copy.item, version: copy.version, sealed: copy.sealed },
        key: box.key,
        run: box.run,
        fill: box.fill,
        origin,
        top,
        expires: Date.now() + HOUR,
      };
      const sealed = keys.sealPodFill(input);
      expect(Object.keys(sealed).sort()).toEqual(["ok", "sealed"]);
      if (!sealed.ok) {
        throw new Error(sealed.code);
      }
      // The seal and the result hold no password in the clear.
      expect(new TextDecoder("latin1").decode(sealed.sealed)).not.toContain(FIXTURE_PASSWORD);
      expect(JSON.stringify(sealed)).not.toContain(FIXTURE_PASSWORD);
      // The box's filler opens it as any other fill (crypto objects spec, rule 128) and cannot tell where it came from.
      const opened = box.fillKey.openFill({ fill: box.fill, field: "password", origin, top, now: Date.now(), sealed: sealed.sealed });
      expect(opened).toMatchObject({ ok: true, kind: "login", username: FIXTURE_USERNAME, password: FIXTURE_PASSWORD, item: copy.item });
      // Nor does it open for another origin.
      expect(
        box.fillKey.openFill({ fill: box.fill, field: "password", origin: "https://login.example.org", top, now: Date.now(), sealed: sealed.sealed }),
      ).toMatchObject({
        ok: false,
      });
    });
  });

  it("is refused where logins is not held (wrong_scope), whoever asks", async () => {
    await withKeys((keys, person) => {
      const copy = podCopy(person);
      const input = {
        copy: { item: copy.item, version: copy.version, sealed: copy.sealed },
        ...fillOf(person, "https://login.example.com", "https://login.example.com", Date.now() + HOUR),
      };
      expect(keys.sealPodFill(input)).toEqual({ ok: false, code: "wrong_scope" });
      expect(keys.sealPodFill(input, { release: "a-task" })).toEqual({ ok: false, code: "wrong_scope" });
    }, false);
  });

  it("is refused on another registrable domain, for a top level page on another, and for a host the person never fills", async () => {
    await withKeys((keys, person) => {
      const copy = podCopy(person, { neverFill: ["pay.example.com"] });
      const seal = (origin: string, top: string) =>
        keys.sealPodFill({ copy: { item: copy.item, version: copy.version, sealed: copy.sealed }, ...fillOf(person, origin, top, Date.now() + HOUR) });
      expect(seal("https://login.example.org", "https://login.example.org")).toMatchObject({ ok: false, code: "wrong_origin" });
      expect(seal("https://login.example.com", "https://evil.test")).toMatchObject({ ok: false, code: "wrong_origin" });
      expect(seal("https://pay.example.com", "https://pay.example.com")).toMatchObject({ ok: false, code: "never_fill" });
      // another page of the site is a device's to ask about once and write in; the copy's own origin and its www. twin are the pod's (change allow-origin-site-once)
      expect(seal("https://shop.example.com", "https://shop.example.com")).toMatchObject({ ok: false, code: "wrong_origin" });
      expect(seal("https://login.example.com", "https://shop.example.com")).toMatchObject({ ok: true });
      expect(seal("https://www.login.example.com", "https://www.login.example.com")).toMatchObject({ ok: true });
    });
  });

  it("tells whether a frame and its page are one login site, as the core's rule 301 step 5 reads it, and no for what it can't read", async () => {
    await withKeys((keys) => {
      expect(keys.sameLoginSite("https://login.example.com", "https://www.example.com")).toBe(true);
      expect(keys.sameLoginSite("https://login.example.com:8443", "https://www.example.com")).toBe(true);
      expect(keys.sameLoginSite("https://acme.zendesk.com", "https://www.acme.zendesk.com")).toBe(true);
      expect(keys.sameLoginSite("https://acme.zendesk.com", "https://other.zendesk.com")).toBe(false);
      expect(keys.sameLoginSite("https://login.example.com", "https://example.org")).toBe(false);
      expect(keys.sameLoginSite("https://login.example.com", "not an origin")).toBe(false);
    });
  });

  it("names a host's login site by the core's rule: the registrable domain, or a customer's own host under a host shared by unrelated customers", async () => {
    await withKeys((keys) => {
      expect(keys.loginSite("login.example.com")).toBe("example.com");
      expect(keys.loginSite("www.example.co.uk")).toBe("example.co.uk");
      expect(keys.loginSite("acme.zendesk.com")).toBe("acme.zendesk.com");
      expect(keys.loginSite("www.acme.zendesk.com")).toBe("acme.zendesk.com");
      expect(keys.loginSite("other.zendesk.com")).toBe("other.zendesk.com");
      expect(keys.loginSite("acme.my.salesforce.com")).toBe("acme.my.salesforce.com");
      // the shared host's own address, and a vendor's host outside the shared one, are of the registrable domain
      expect(keys.loginSite("zendesk.com")).toBe("zendesk.com");
      expect(keys.loginSite("www.zendesk.com")).toBe("zendesk.com");
      expect(keys.loginSite("login.salesforce.com")).toBe("salesforce.com");
      expect(keys.loginSite("com")).toBeUndefined();
    });
  });

  it("is refused for a request that has expired and for a copy of another version than the one stored", async () => {
    await withKeys((keys, person) => {
      const copy = podCopy(person, { version: 2 });
      const base = { item: copy.item, sealed: copy.sealed };
      expect(
        keys.sealPodFill({ copy: { ...base, version: 2 }, ...fillOf(person, "https://login.example.com", "https://login.example.com", Date.now() - 1) }),
      ).toMatchObject({
        ok: false,
        code: "expired",
      });
      expect(
        keys.sealPodFill({ copy: { ...base, version: 1 }, ...fillOf(person, "https://login.example.com", "https://login.example.com", Date.now() + HOUR) }),
      ).toMatchObject({
        ok: false,
      });
    });
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

const keyRelease = (env as unknown as { readonly KEYRELEASE: Fetcher }).KEYRELEASE;

/**
 * Releases the key-release Worker makes, redeemed for real: the person's backend (the test one) holds the deposit, the Worker (the real one, behind the test binding) checks the
 * intent and answers a receipt and a release, and `openRelease` opens them with the core against the pinned chain and the Worker's key set, as `TaskKeys` and `RoutineRuns` do.
 */
async function withReleases(
  run: (rig: { readonly keys: SyloKeys; readonly person: ReturnType<typeof podPerson>; readonly backend: TestBackend }) => Promise<void>,
): Promise<void> {
  const person = podPerson();
  const backend = new TestBackend(person);
  const real = globalThis.fetch;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    return url.startsWith(`${TEST_BACKEND_URL}/`) ? backend.handle(new Request(input, init)) : real(input, init);
  });
  await keyRelease.fetch("https://keyrelease.internal/test/up");
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    // No session holds `logins`: the pinned chain is taken from one that names the conversation and `core` alone.
    const frame = person.session(keys.activationKey);
    const opened = await keys.openSession(
      decodeBase64url(frame.intent) ?? new Uint8Array(),
      decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
      async () => person.heads,
    );
    expect(opened.ok).toBe(true);
    // The session the Worker is told of is the device's stamp (key release spec, rule 21): a routine is refused `inactive` until one passes.
    expect(await passStamp(env as unknown as KeyReleaseEnv, person.account, decodeBase64url(frame.intent) ?? new Uint8Array())).toBe(true);
    await run({ keys, person, backend });
  });
}

/** Redeems `intent` at the Worker and opens the release; throws where either refuses. */
async function released(
  keys: SyloKeys,
  person: ReturnType<typeof podPerson>,
  backend: TestBackend,
  intent: { readonly bytes: Uint8Array; readonly id: Uint8Array },
  occurrence?: number,
) {
  backend.putDeposit(person, intent as Parameters<TestBackend["putDeposit"]>[1]);
  const redeemed = await redeem(env as unknown as KeyReleaseEnv, person.account, {
    intent: intent.bytes,
    activation: keys.activationKeyObject,
    ...(occurrence === undefined ? {} : { occurrence }),
  });
  if (redeemed.kind !== "released") {
    throw new Error(`the Worker did not release: ${redeemed.kind === "refused" ? redeemed.code : redeemed.kind}`);
  }
  const keySet = buildKeySet(env as unknown as KeyReleaseEnv, "local");
  if (keySet === undefined) {
    throw new Error("no key set");
  }
  const opened = keys.openRelease({ intent: intent.bytes, receipt: redeemed.receipt, release: redeemed.release, keySet });
  if (!opened.ok) {
    throw new Error(`the release was refused: ${opened.code}`);
  }
  return opened.live;
}

describe("a task's release naming logins (key release spec, rules 70 and 71)", { timeout: 60_000 }, () => {
  it("serves its own task alone: that task fills from a pod copy, another task's holder is told wrong_scope, and no session scope serves it", async () => {
    await withReleases(async ({ keys, person, backend }) => {
      const mine = await released(keys, person, backend, person.taskIntent({ scopes: ["conversation", "core", "logins", "profile"] }));
      const theirs = await released(keys, person, backend, person.taskIntent({ scopes: ["conversation", "core", "profile"] }));
      expect(mine.kind).toBe("task");
      expect(mine.scopes.map((each) => each.scope)).toContain("logins");
      expect(theirs.scopes.map((each) => each.scope)).not.toContain("logins");

      expect(keys.liveFor("logins", { release: mine.idText })?.idText).toBe(mine.idText);
      expect(keys.liveFor("logins", { release: theirs.idText })).toBeUndefined();
      expect(keys.liveFor("logins", { release: null })).toBeUndefined();
      // Away, work that is no task's is served by a task's release (key release spec, rule 71); with a session held it is not, and the session names no `logins`.
      expect(keys.liveFor("logins")).toBeUndefined();

      const copy = podCopy(person);
      const [origin, top] = ["https://login.example.com", "https://www.example.com"];
      const box = fillKeyFor(person);
      const input = {
        copy: { item: copy.item, version: copy.version, sealed: copy.sealed },
        key: box.key,
        run: box.run,
        fill: box.fill,
        origin,
        top,
        expires: Date.now() + HOUR,
      };
      const filled = keys.sealPodFill(input, { release: mine.idText });
      if (!filled.ok) {
        throw new Error(filled.code);
      }
      expect(box.fillKey.openFill({ fill: box.fill, field: "password", origin, top, now: Date.now(), sealed: filled.sealed })).toMatchObject({
        ok: true,
        kind: "login",
        username: FIXTURE_USERNAME,
        password: FIXTURE_PASSWORD,
      });
      // The release of another task does not serve it (rule 71), nor does work that names no task's release while a session is held.
      expect(keys.sealPodFill(input, { release: theirs.idText })).toEqual({ ok: false, code: "wrong_scope" });
      expect(keys.sealPodFill(input, { release: null })).toEqual({ ok: false, code: "wrong_scope" });
      expect(keys.sealPodFill(input)).toEqual({ ok: false, code: "wrong_scope" });
    });
  });

  it("ends with the release: once dropped, the same task's holder is served nothing", async () => {
    await withReleases(async ({ keys, person, backend }) => {
      const mine = await released(keys, person, backend, person.taskIntent({ scopes: ["conversation", "core", "logins", "profile"] }));
      expect(keys.holds("logins", { release: mine.idText })).toBe(true);
      keys.dropRelease(mine);
      expect(keys.holds("logins", { release: mine.idText })).toBe(false);
    });
  });
});

describe("a routine's release naming logins (crypto objects spec, rule 68; key release spec, rule 38)", { timeout: 60_000 }, () => {
  it("serves its own run while no device's intent names logins, and fills from a pod copy", async () => {
    await withReleases(async ({ keys, person, backend }) => {
      // A routine due this minute: the Worker releases the occurrence it is asked for only at its time.
      const now = new Date(Date.now() + 60_000);
      const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
      const occurrence = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), now.getUTCMinutes());
      const routine = person.routineIntent(
        { schedule: { tz: "UTC", at: [minute] }, scopes: ["conversation", "core", "logins", "profile"] },
        { nbf: occurrence - 3_600_000 },
      );
      const live = await released(keys, person, backend, routine, occurrence);
      expect(live.kind).toBe("routine");
      expect(live.scopes.map((each) => each.scope)).toContain("logins");
      expect(keys.liveFor("logins")?.idText).toBe(live.idText);
      expect(keys.liveFor("logins", { release: null })?.idText).toBe(live.idText);

      const copy = podCopy(person);
      const box = fillKeyFor(person);
      const input = {
        copy: { item: copy.item, version: copy.version, sealed: copy.sealed },
        key: box.key,
        run: box.run,
        fill: box.fill,
        origin: "https://login.example.com",
        top: "https://www.example.com",
        expires: Date.now() + HOUR,
      };
      expect(keys.sealPodFill(input).ok).toBe(true);
      keys.dropRelease(live);
      expect(keys.sealPodFill(input)).toEqual({ ok: false, code: "wrong_scope" });
    });
  });

  it("does not serve logins when the routine's intent names none", async () => {
    await withReleases(async ({ keys, person, backend }) => {
      const now = new Date(Date.now() + 60_000);
      const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
      const occurrence = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), now.getUTCMinutes());
      const live = await released(
        keys,
        person,
        backend,
        person.routineIntent({ schedule: { tz: "UTC", at: [minute] }, scopes: ["conversation", "core", "profile"] }, { nbf: occurrence - 3_600_000 }),
        occurrence,
      );
      expect(live.kind).toBe("routine");
      expect(keys.liveFor("logins")).toBeUndefined();
    });
  });
});

describe("a move back's record sealed again (client protocol, rule 996)", { timeout: 60_000 }, () => {
  it("is refused under a routine's release, which holds the scope's keys, and made under a device's own session", async () => {
    await withReleases(async ({ keys, person, backend }) => {
      const now = new Date(Date.now() + 60_000);
      const minute = now.getUTCHours() * 60 + now.getUTCMinutes();
      const occurrence = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), now.getUTCHours(), now.getUTCMinutes());
      const live = await released(
        keys,
        person,
        backend,
        person.routineIntent({ schedule: { tz: "UTC", at: [minute] }, scopes: ["conversation", "core", "profile"] }, { nbf: occurrence - 3_600_000 }),
        occurrence,
      );
      // No device's intent names `profile`: the routine's release holds its keys, so a record of it seals and opens, but is never sealed again.
      expect([live.kind, keys.liveFor("profile")?.receipt === undefined]).toEqual(["routine", false]);
      const profile = keys.seal({ use: "record", scope: "profile", kind: "profile", id: "p-1", version: 1 }, new TextEncoder().encode("a profile"));
      expect(keys.resealRecord({ scope: "profile", kind: "profile", id: "p-1", envelope: profile, version: 5 })).toEqual({
        ok: false,
        code: "scope_not_granted",
      });
      // `core`, which the device's session names, is.
      const device = keys.seal({ use: "record", scope: "core", kind: "device", id: "d-1", version: 1 }, new TextEncoder().encode("a label"));
      expect(keys.resealRecord({ scope: "core", kind: "device", id: "d-1", envelope: device, version: 5 }).ok).toBe(true);
    });
  });
});
