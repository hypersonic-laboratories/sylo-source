/**
 * A bundle is the one thing AppHost runs, and the verifier (./bundle.ts) is the one place a Hub bundle is made: from an index whose head verified against the build's pin,
 * with the code, manifest and day that signed index names. What each case here pins comes back different if it were broken: a bundle made from a string or a forged index,
 * a review lent to other code, a forged value a host would take, a dev-only maker that works in a production build, a hash that is not read, an expired head that runs code.
 */

import { bundleHash } from "@sylo/bundle/check";
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SeedBundle } from "@/features/hub/catalogue";
import type { PinnedKey } from "@/features/hub/pinned-keys";
import fixture from "@/features/hub/seed/tool-app.fixture.json";
import { at, blobOf, holdClock, releaseClock, sha256HexOf, testSigner } from "@/features/hub/sign.testing";
import type { AppHostProps } from "./AppHost.types";
import {
  codeHashOf,
  mintDevBundle,
  mintHubBundle,
  mintPodBundle,
  openBundle,
  podFilesHash,
  type SignedIndex,
  type VerifiedBundle,
  verifyHubSeed,
} from "./bundle";
import type { HostManifest } from "./manifest";
import * as probe from "./probe";
import { DAY, ISSUED, MANIFEST_TEXT, NOW, signedApps, signedBundle } from "./signedApps.testing";
import { mayRun } from "./surface";

// the verifier reads the build's pin and takes no keys: the test key stands in for it here, as the pinned-keys module
const pin = vi.hoisted(() => ({ staging: [] as readonly PinnedKey[], production: [] as readonly PinnedKey[] }));
vi.mock("@/features/hub/pinned-keys", () => ({ PINNED_KEYS: pin }));

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const nodeCrypto = node.getBuiltinModule("node:crypto") as { createHash(alg: string): { update(data: Uint8Array): { digest(encoding: "hex"): string } } };

const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
const signer = testSigner(crypto);
pin.staging = signer.pin;

const CODE = "<!doctype html><p>a signed app</p>";
const SEED = signedApps(signer, [
  { id: "notes", code: CODE, reviewed: "2026-10-23" },
  { id: "other", code: "<p>another</p>", reviewed: "2026-10-24" },
]);
const verified = await at(NOW, () => verifyHubSeed(SEED, "staging"));
if (!verified.ok) throw new Error(`refused: ${verified.code}`);
const INDEX: SignedIndex = verified.index;
const SIGNED_MANIFEST: HostManifest = { name: "notes", capabilities: ["ai"], tables: {} };
const hubBundle = (id = "notes", code = CODE, manifest = MANIFEST_TEXT): VerifiedBundle => mintHubBundle(INDEX, id, { code, manifest });

// a test reads the clock at the time its head was signed for, never at the wall clock the suite happens to run on
beforeEach(() => holdClock(NOW));
afterEach(() => {
  vi.unstubAllGlobals();
  releaseClock();
});

const MANIFEST: HostManifest = { name: "notes", capabilities: ["ai"], tables: {} };

describe("a Hub bundle is made only from a signed index, of the code that index names", () => {
  it("hashes code the way the Hub names a file: SHA-256 of its UTF-8", () => {
    expect(codeHashOf("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(codeHashOf("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    // UTF-8, not UTF-16 or code units: what Node's own digest says of the same bytes
    for (const text of ["é", "日本語 \u{1F600}", CODE]) {
      expect(codeHashOf(text), text).toBe(nodeCrypto.createHash("sha256").update(new TextEncoder().encode(text)).digest("hex"));
    }
  });

  it("is opened as the code, the day and the manifest the signed entry names", async () => {
    expect(openBundle(hubBundle())).toEqual({ code: CODE, reviewed: "2026-10-23", provenance: "hub", id: "notes", manifest: SIGNED_MANIFEST });
    expect(openBundle(hubBundle("other", "<p>another</p>"))).toEqual({
      code: "<p>another</p>",
      reviewed: "2026-10-24",
      provenance: "hub",
      id: "other",
      manifest: { ...SIGNED_MANIFEST, name: "other" },
    });
  });

  it("is not made from code or a manifest that is not the file the signed entry names: a review cannot be lent to other code", async () => {
    expect(() => hubBundle("notes", `${CODE}<script>steal()</script>`)).toThrow(RangeError);
    expect(() => hubBundle("notes", "<p>another</p>")).toThrow(RangeError);
    expect(() => hubBundle("notes", CODE, MANIFEST_TEXT.replace('"ai"', '"task"'))).toThrow(RangeError);
    expect(() => hubBundle("notes", CODE, "")).toThrow(RangeError);
  });

  it("is not made for an id that is not a sandboxed app of the signed index", async () => {
    expect(() => hubBundle("missing")).toThrow(RangeError);
    expect(() => hubBundle("")).toThrow(RangeError);
    expect(() => hubBundle("__proto__")).toThrow(RangeError);
  });

  it("is not made from an index this module did not verify: a string with its own hash is no way in", async () => {
    const forged: unknown[] = [
      {},
      Object.freeze({}),
      { ...(INDEX as object) },
      Object.create(INDEX as object),
      structuredClone(INDEX),
      JSON.parse('{"fresh":true,"apps":{"notes":{"bundle":"x"}}}'),
      new Proxy(INDEX as object, {}),
      null,
      undefined,
      "notes",
    ];
    forged.forEach((index, n) => {
      expect(() => mintHubBundle(index as SignedIndex, "notes", { code: CODE, manifest: MANIFEST_TEXT }), `forged index ${n}`).toThrow(RangeError);
    });
    // the maker of rounds 1 to 4, which took the code and the hash it names from its caller, is gone: the old call throws, and tsc refuses it (below)
    expect(() =>
      mintHubBundle({ id: "notes", manifest: MANIFEST, code: "<p>x</p>", codeHash: codeHashOf("<p>x</p>"), reviewed: "2026-11-04" } as never, "notes", {
        code: "<p>x</p>",
        manifest: MANIFEST_TEXT,
      }),
    ).toThrow(RangeError);
  });

  it("is not made under a head that had run out: its pages are read, its apps do not run", async () => {
    const old = signedApps(signer, [{ id: "notes", code: CODE }], { issued: ISSUED - 40 * DAY, expires: ISSUED - 10 * DAY });
    const read = await at(NOW, () => verifyHubSeed(old, "staging"));
    expect(read).toMatchObject({ ok: true, stale: true });
    if (!read.ok) throw new Error("refused");
    expect(() => mintHubBundle(read.index, "notes", { code: CODE, manifest: MANIFEST_TEXT })).toThrow(/run out/u);
    // the same seed read while it was current makes one
    const current = await signedBundle(old, "notes", ISSUED - 20 * DAY);
    expect(await at(ISSUED - 20 * DAY, () => openBundle(current)?.code)).toBe(CODE);
  });

  it("is not made from a seed whose head a key this build does not pin signed", async () => {
    const stranger = testSigner(crypto, "another key");
    const theirs = signedApps(stranger, [{ id: "notes", code: "<p>theirs</p>" }]);
    expect(await at(NOW, () => verifyHubSeed(theirs, "staging"))).toEqual({ ok: false, code: "unknown_key" });
    // nor when it names the pinned key but is signed by another
    expect(await at(NOW, () => verifyHubSeed({ ...theirs, keys: SEED.keys }, "staging"))).toMatchObject({ ok: false });
  });

  it("is a different object each time, and a copy of one is not one", () => {
    const one = hubBundle();
    expect(hubBundle()).not.toBe(one);
    expect(openBundle({ ...(one as object) })).toBeUndefined();
    expect(openBundle(Object.create(one as object))).toBeUndefined();
    expect(openBundle(structuredClone(one))).toBeUndefined();
    expect(openBundle(Object.freeze({}))).toBeUndefined();
    expect(Object.isFrozen(one)).toBe(true);
    expect(Reflect.ownKeys(one as object)).toEqual([]);
  });
});

describe("the minter reads what its caller hands it once, and seals what it checked", () => {
  // a signed app whose manifest declares no `uses`, and a `files` whose manifest answered the checks with that text and the parse with another
  // (declaring `ai`), sealed the second: the app got Sparks spend and AI calls its signed manifest never asked for.
  const base = fixture as unknown as SeedBundle;
  const baseIndex = JSON.parse(base.index.text) as { entries: Record<string, unknown>[] };
  const template = baseIndex.entries.find((each) => each.id === "meeting-notes") as Record<string, unknown>;
  const NO_AI = JSON.stringify({ ...JSON.parse(MANIFEST_TEXT), uses: [] });
  const QUIET = "<p>signed code</p>";
  const quietBlobs = { ...base.blobs, [sha256HexOf(QUIET)]: blobOf(QUIET), [sha256HexOf(NO_AI)]: blobOf(NO_AI) };
  const quietEntry = { ...template, id: "quiet", app: "quiet", bundle: sha256HexOf(QUIET), manifest: sha256HexOf(NO_AI), reviewed: "2026-11-01" };
  const quietSeed = signer.seed({ ...baseIndex, entries: [quietEntry] }, quietBlobs, { issued: ISSUED, expires: ISSUED + 30 * DAY });
  const quietIndex = async (): Promise<SignedIndex> => {
    const verdict = await at(NOW, () => verifyHubSeed(quietSeed, "staging"));
    if (!verdict.ok) throw new Error(verdict.code);
    return verdict.index;
  };

  it("is the control: an app whose signed manifest declares no `ai` is sealed with no capability", async () => {
    expect(openBundle(mintHubBundle(await quietIndex(), "quiet", { code: QUIET, manifest: NO_AI }))?.manifest.capabilities).toEqual([]);
  });

  it("seals the manifest it checked when `files.manifest` answers differently the second time (a proxy), and refuses a getter", async () => {
    const index = await quietIndex();
    for (const faces of [0, 1, 2, 3]) {
      const reads = new Map<PropertyKey, number>();
      const face = (key: PropertyKey) => {
        const n = (reads.get(key) ?? 0) + 1;
        reads.set(key, n);
        return key === "manifest" && n > faces ? MANIFEST_TEXT : key === "manifest" ? NO_AI : QUIET;
      };
      const files = new Proxy(
        { code: QUIET, manifest: NO_AI },
        {
          get: (_target, key) => face(key),
          getOwnPropertyDescriptor: (target, key) => {
            const own = Reflect.getOwnPropertyDescriptor(target, key);
            return own !== undefined && "value" in own ? { ...own, value: face(key) } : own;
          },
        },
      );
      let bundle: VerifiedBundle | undefined;
      try {
        bundle = mintHubBundle(index, "quiet", files);
      } catch (error) {
        expect(error, `faces ${faces}`).toBeInstanceOf(RangeError);
      }
      // sealed from the one read: the manifest that was checked, which declares no capability
      if (bundle !== undefined) expect(openBundle(bundle)?.manifest.capabilities, `faces ${faces}`).toEqual([]);
      expect(reads.get("manifest") ?? 0, `faces ${faces}`).toBeLessThanOrEqual(1);
    }
    let reads = 0;
    const files = {
      code: QUIET,
      get manifest() {
        reads += 1;
        return reads <= 2 ? NO_AI : MANIFEST_TEXT;
      },
    };
    expect(() => mintHubBundle(index, "quiet", files)).toThrow(RangeError);
    expect(reads).toBe(0);
  });

  it("seals a dev bundle's manifest from one read of it: a getter is refused", () => {
    vi.stubGlobal("__DEV__", true);
    let reads = 0;
    const manifest = {
      name: "notes",
      get capabilities() {
        reads += 1;
        return reads <= 1 ? [] : ["ai"];
      },
    };
    expect(() => mintDevBundle("notes", manifest as HostManifest, CODE, undefined)).toThrow(RangeError);
    expect(reads).toBe(0);
  });
});

describe("the time is the verifier's own", () => {
  it("reads a head as of the clock it keeps, whatever time a caller offers: an expired head makes no app", async () => {
    const lateIn = SEED.issued + 90 * DAY;
    const offered = verifyHubSeed as unknown as (seed: unknown, env: string, floor: unknown) => ReturnType<typeof verifyHubSeed>;
    // the old call shape handed the time over beside the floor; a time that arrives there is not read
    const withTime = (now: number) => ({ generation: 0, seq: 0, now });
    const verdict = await at(lateIn, () => offered(SEED, "staging", withTime(NOW)));
    expect(verdict).toMatchObject({ ok: true, stale: true });
    if (!verdict.ok) throw new Error(verdict.code);
    expect(() => mintHubBundle(verdict.index, "notes", { code: CODE, manifest: MANIFEST_TEXT })).toThrow(/run out/u);
    // and a head read while it is current is not stale, by the same call
    expect(await at(NOW, () => offered(SEED, "staging", withTime(lateIn)))).toMatchObject({ ok: true, stale: false });
  });
});

describe("a bundle holds the manifest its code was signed with, and a host runs it under no other", () => {
  it("opens with its signed id and manifest, deeply frozen, the same every time", () => {
    const bundle = hubBundle();
    const opened = openBundle(bundle);
    expect(opened?.id).toBe("notes");
    expect(opened?.manifest).toStrictEqual(SIGNED_MANIFEST);
    expect(Object.isFrozen(opened?.manifest)).toBe(true);
    expect(Object.isFrozen(opened?.manifest.capabilities)).toBe(true);
    expect(Object.isFrozen(opened?.manifest.tables)).toBe(true);
    const capabilities = opened?.manifest.capabilities as string[];
    expect(() => capabilities.push("files")).toThrow(TypeError);
    expect(openBundle(bundle)?.manifest).toBe(opened?.manifest);
  });

  it("seals a dev bundle's manifest as a frozen copy that the maker's own object cannot change", () => {
    vi.stubGlobal("__DEV__", true);
    const given: HostManifest = { name: "notes", capabilities: ["ai"], tables: { items: {} } };
    const bundle = mintDevBundle("notes", given, CODE, undefined);
    given.capabilities = ["ai", "files"];
    (given.tables as Record<string, unknown>).secrets = {};
    expect(openBundle(bundle)?.manifest).toEqual({ name: "notes", capabilities: ["ai"], tables: { items: {} } });
  });

  it("is not made without an id and a manifest", () => {
    vi.stubGlobal("__DEV__", true);
    expect(() => mintDevBundle("", MANIFEST, CODE, undefined)).toThrow(RangeError);
    expect(() => mintDevBundle("x", undefined as never, CODE, undefined)).toThrow(RangeError);
    expect(() => mintDevBundle("x", {} as never, CODE, undefined)).toThrow(RangeError);
  });

  it("is what the hosts take: AppHost has no manifest prop", () => {
    // @ts-expect-error manifest is not a prop: it comes only inside the bundle
    const props: AppHostProps = { handlers: {}, title: "x", app: hubBundle(), manifest: { name: "other", capabilities: ["ai"] } };
    expect(props.title).toBe("x");
  });
});

describe("only what this module made is run", () => {
  // The compiler cannot see through an `any` (JSON.parse answers one) or a cast, so the registry is what refuses these at run time, whatever they look like.
  const forged: unknown[] = [
    JSON.parse('{"code":"<p>x</p>","reviewed":"2026-10-23"}'),
    JSON.parse('{"code":"<p>x</p>","codeHash":"","reviewed":"2026-10-23","brand":true}'),
    { code: CODE, codeHash: codeHashOf(CODE), reviewed: "2026-10-23" },
    "2026-10-23",
    CODE,
    null,
    undefined,
    42,
    [],
    () => undefined,
    {} as VerifiedBundle,
    new Proxy({}, { get: () => "2026-10-23" }),
  ];

  it("answers undefined for anything it did not make, so the host shows a refusal and makes no view", () => {
    forged.forEach((value, at) => expect(openBundle(value), `forged value ${at}`).toBeUndefined());
  });

  it("has no skeleton key: a bundle made for one app is of that app's code only, whoever holds it", () => {
    const mine = hubBundle();
    const other = hubBundle("other", "<p>another</p>");
    expect(openBundle(mine)?.code).toBe(CODE);
    expect(openBundle(other)?.code).toBe("<p>another</p>");
    // the day goes with its code and cannot be read apart from it
    expect(Object.keys(openBundle(mine) ?? {}).sort()).toEqual(["code", "id", "manifest", "provenance", "reviewed"]);
  });

  it("gives an unreviewed bundle no review, which android and the web do not run", () => {
    vi.stubGlobal("__DEV__", true);
    const none = mintDevBundle("local", MANIFEST, "<p>local</p>", undefined);
    expect(openBundle(none)).toEqual({ code: "<p>local</p>", reviewed: undefined, provenance: "dev", id: "local", manifest: MANIFEST });
    expect(mayRun("android", openBundle(none)?.reviewed)).toBe(false);
    expect(mayRun("web", openBundle(none)?.reviewed)).toBe(false);
    expect(mayRun("ios", openBundle(none)?.reviewed)).toBe(true);
    expect(mayRun("android", openBundle(hubBundle())?.reviewed)).toBe(true);
  });
});

describe("an index is current only while its head is", () => {
  it("makes a bundle while the head is current, and refuses once the verifier's own clock reaches its expiry", async () => {
    const expires = ISSUED + 30 * DAY;
    // verified while current, then held: INDEX is the one signed index of this file
    expect(await at(expires - 1, () => mintHubBundle(INDEX, "notes", { code: CODE, manifest: MANIFEST_TEXT }))).toBeDefined();
    const mint = () => mintHubBundle(INDEX, "notes", { code: CODE, manifest: MANIFEST_TEXT });
    // the verifier expires a head at the instant of `expires`, so does the mint
    await expect(at(expires, mint)).rejects.toThrow(/run out/u);
    await expect(at(expires + 90 * DAY, mint)).rejects.toThrow(RangeError);
  });
});

describe("a bundle is opened only while the head it was minted under is current", () => {
  it("opens while the head is current, and not once the verifier's own clock reaches its expiry, whenever it was minted", async () => {
    const expires = ISSUED + 30 * DAY;
    const bundle = hubBundle();
    expect(openBundle(bundle)?.code).toBe(CODE);
    expect(await at(expires - 1, () => openBundle(bundle)?.code)).toBe(CODE);
    // a bundle kept past the head's expiry opens as nothing; a host frames nothing for it
    expect(await at(expires, () => openBundle(bundle))).toBeUndefined();
    expect(await at(expires + 90 * DAY, () => openBundle(bundle))).toBeUndefined();
    // the dev probe's bundle has no head, so no expiry
    vi.stubGlobal("__DEV__", true);
    const dev = mintDevBundle("probe", MANIFEST, CODE, undefined);
    expect(await at(expires + 90 * DAY, () => openBundle(dev))).toBeDefined();
  });
});

describe("the dev probe's bundle exists in development builds only", () => {
  it("is made in a development build, with a review or without one", () => {
    vi.stubGlobal("__DEV__", true);
    expect(openBundle(probe.probeBundle("escape", { run: 1, reviewed: true }))?.reviewed).toBe("2026-11-05");
    expect(openBundle(probe.probeBundle("navigate", { run: 2, reviewed: false }))?.reviewed).toBeUndefined();
    expect(openBundle(mintDevBundle("x", MANIFEST, "<p>x</p>", "2026-11-05"))?.code).toBe("<p>x</p>");
  });

  it("is not made in any other build: the probe's bundle and the dev maker both refuse", () => {
    vi.stubGlobal("__DEV__", false);
    expect(() => probe.probeBundle("escape", { run: 1, reviewed: true })).toThrow(/development builds only/u);
    expect(() => mintDevBundle("x", MANIFEST, "<p>x</p>", "2026-11-05")).toThrow(/development builds only/u);
    expect(() => mintDevBundle("x", MANIFEST, "<p>x</p>", undefined)).toThrow(/development builds only/u);
  });

  it("is not made where __DEV__ is not defined at all", () => {
    vi.stubGlobal("__DEV__", undefined);
    expect(() => mintDevBundle("x", MANIFEST, "<p>x</p>", undefined)).toThrow(/development builds only/u);
  });

  it("does not leave the Hub's maker to a caller that has only a string, in any build", () => {
    for (const dev of [false, true]) {
      vi.stubGlobal("__DEV__", dev);
      expect(() => mintHubBundle({} as SignedIndex, "notes", { code: "<p>x</p>", manifest: MANIFEST_TEXT })).toThrow(RangeError);
    }
  });
});

describe("the probe checks what it puts into its page, whoever calls it", () => {
  it("takes an origin as `target` and one word as `only`", () => {
    expect(probe.probeApp("escape", "http://localhost:8080", "fetch")).toContain('var ONLY = "fetch";');
    expect(probe.probeApp("escape", "http://localhost:8080")).toContain("http://localhost:8080/leak");
    expect(probe.probeTarget("https://example.com")).toBe("https://example.com");
    expect(probe.probeTarget("https://example.com/path")).toBeUndefined();
    expect(probe.probeOnly("fetch")).toBe("fetch");
    expect(probe.probeOnly('x";alert(1);"')).toBeUndefined();
  });

  it("throws, and makes no page or bundle, for a script-injecting `only` or an `only` that is not a word, in the page and in the bundle", () => {
    vi.stubGlobal("__DEV__", true);
    for (const only of ['x";sylo.call("kv.set");"', "a b", 'a"', "a;b", "a\nb", "</script>"]) {
      expect(() => probe.probeApp("escape", undefined, only), only).toThrow(RangeError);
      expect(() => probe.probeBundle("escape", { only, run: 1, reviewed: true }), only).toThrow(RangeError);
    }
  });

  it("throws for a `target` that is not an origin, a phase that is not one, and a run that is not a number", () => {
    vi.stubGlobal("__DEV__", true);
    for (const target of [
      'https://x.test"><script>alert(1)</script>',
      "javascript:alert(1)",
      "https://x.test/path",
      "https://x.test?q=1",
      "ftp://x.test",
      "",
      "x.test",
    ]) {
      expect(() => probe.probeApp("escape", target), target).toThrow(RangeError);
      expect(() => probe.probeBundle("navigate", { target, run: 1, reviewed: true }), target).toThrow(RangeError);
    }
    expect(() => probe.probeApp("elsewhere" as never)).toThrow(RangeError);
    expect(() => probe.probeBundle("escape", { run: Number.NaN, reviewed: true })).toThrow(RangeError);
  });
});

describe("the compiler refuses the ways a review was lent or forged (tsc -b covers this file)", () => {
  const base = { handlers: {}, title: "x" } as const;
  // made while the suite is collected, before any test holds the clock
  holdClock(NOW);
  const app: VerifiedBundle = hubBundle();
  releaseClock();

  it("takes a bundle and nothing else as the app", () => {
    const props: AppHostProps = { ...base, app };
    expect(props.app).toBe(app);
  });

  it("has no `html` and no `reviewed` to pair: a day can be neither lent to other code nor passed beside it", () => {
    // @ts-expect-error html is not a prop: the code comes only inside the bundle
    const withHtml: AppHostProps = { ...base, app, html: "<p>not that entry's code</p>" };
    // @ts-expect-error reviewed is not a prop: the day comes only inside the bundle
    const withDay: AppHostProps = { ...base, app, reviewed: "2026-10-23" };
    // @ts-expect-error a day beside html is not an app
    const pair: AppHostProps = { ...base, html: "<p>x</p>", reviewed: "2026-10-23" };
    expect([withHtml, withDay, pair]).toHaveLength(3);
  });

  it("takes no string, no day and no entry's own `reviewed` as the app", () => {
    // @ts-expect-error a string of code is not a bundle
    const code: AppHostProps = { ...base, app: CODE };
    // @ts-expect-error a day is not a bundle
    const day: AppHostProps = { ...base, app: "2026-10-23" };
    // @ts-expect-error a plain object is not a bundle
    const literal: AppHostProps = { ...base, app: { code: CODE, reviewed: "2026-10-23" } };
    // @ts-expect-error no app at all
    const none: AppHostProps = { ...base };
    expect([code, day, literal, none]).toHaveLength(4);
  });

  it("exports no reviewed probe: PROBE_REVIEWED, the skeleton key of the first host, is gone", () => {
    // @ts-expect-error probe.ts exports no PROBE_REVIEWED
    expect(probe.PROBE_REVIEWED).toBeUndefined();
    expect(Object.keys(probe).sort()).toEqual(["probeApp", "probeBundle", "probeOnly", "probeTarget"]);
  });

  it("has no Hub maker that takes code with a hash or a day of the caller's", () => {
    // @ts-expect-error the maker of rounds 1 to 4 took `{ id, manifest, code, codeHash, reviewed }`: it takes a signed index now
    expect(() => mintHubBundle({ id: "notes", manifest: MANIFEST, code: CODE, codeHash: codeHashOf(CODE), reviewed: "2026-10-23" })).toThrow(RangeError);
    // @ts-expect-error a plain object is not a signed index
    const index: SignedIndex = { fresh: true };
    expect(index).toBeDefined();
  });

  it("makes no bundle from a literal", () => {
    // @ts-expect-error a bundle is not an object literal
    const literal: VerifiedBundle = { code: CODE };
    // @ts-expect-error a bundle is not a string
    const text: VerifiedBundle = CODE;
    expect([literal, text]).toHaveLength(2);
  });
});

describe("a pod bundle", () => {
  const enc = (text: string) => new TextEncoder().encode(text);
  const manifest = {
    sylo: 1,
    kind: "app",
    id: "usage",
    version: 2,
    title: "Usage",
    subtitle: "Limits",
    description: "Shows use.",
    by: "Your Sylo",
    can: ["Read"],
    cannot: ["Write"],
    app: {
      view: "view/index.html",
      capabilities: [
        { api: "host.fetch", why: "Read your Mac" },
        { api: "ai", why: "Summarise" },
      ],
      tables: { notes: { fields: { text: { type: "text" } } } },
    },
  };
  const files = (): Record<string, Uint8Array> => ({
    "sylo.json": enc(JSON.stringify(manifest)),
    "view/index.html": enc('<link rel="stylesheet" href="app.css"><body><img src="dot.png"><script src="app.js"></script></body>'),
    "view/app.css": enc("body{color:red}"),
    "view/app.js": enc("document.title='x';//</script>"),
    "view/dot.png": new Uint8Array([1, 2, 3, 4]),
  });
  const item = (given: Record<string, Uint8Array>, version = 2) => ({ id: "usage", version, hash: podFilesHash(given) });

  it("hashes files exactly as the bundle standard does", async () => {
    expect(podFilesHash(files())).toBe(await bundleHash(files()));
  });

  it("is made from files that hash to the registry's hash, never reviewed, and is of provenance pod", () => {
    const given = files();
    const opened = openBundle(mintPodBundle(item(given), given, ["host.fetch"]));
    expect(opened?.reviewed).toBeUndefined();
    expect(opened?.provenance).toBe("pod");
    expect(opened?.id).toBe("usage");
    expect(opened?.manifest).toEqual({ name: "usage", capabilities: ["host.fetch"], tables: { notes: {} } });
  });

  it("holds only the capabilities the person granted and the app declared", () => {
    const given = files();
    expect(openBundle(mintPodBundle(item(given), given, ["files", "ai"]))?.manifest.capabilities).toEqual(["ai"]);
    expect(openBundle(mintPodBundle(item(given), given))?.manifest.capabilities).toEqual([]);
  });

  it("makes one document of the view: the script, the stylesheet and the picture are in it, and a script cannot close its own tag", () => {
    const given = files();
    const code = openBundle(mintPodBundle(item(given), given))?.code ?? "";
    expect(code).toContain("<style>body{color:red}</style>");
    expect(code).toContain("data:image/png;base64,AQIDBA==");
    expect(code).toContain("document.title='x';//<\\/script>");
    expect(code).not.toContain('src="app.js"');
  });

  it("puts the picture in at the src attribute, even when the same text appears earlier in the tag", () => {
    const given = files();
    given["view/index.html"] = enc('<img alt="dot.png" src="dot.png"><script src="app.js"></script>');
    given["view/app.js"] = enc("1");
    const code = openBundle(mintPodBundle(item(given), given))?.code ?? "";
    expect(code).toContain('alt="dot.png" src="data:image/png;base64,AQIDBA=="');
  });

  it("throws for files that do not hash to the registry's hash, a changed byte included", () => {
    const given = files();
    const wanted = item(given);
    given["view/app.js"] = enc("document.title='y';");
    expect(() => mintPodBundle(wanted, given)).toThrow(RangeError);
    expect(() => mintPodBundle({ ...wanted, hash: "nope" }, files())).toThrow(RangeError);
  });

  it("throws when the manifest is not the app and version the registry named", () => {
    const given = files();
    expect(() => mintPodBundle(item(given, 3), given)).toThrow(RangeError);
    expect(() => mintPodBundle({ ...item(given), id: "other" }, given)).toThrow(RangeError);
  });

  it("runs on android and the web only while the build flag is on, and a Hub app no one read never does", () => {
    expect(mayRun("android", undefined, "pod", true)).toBe(true);
    expect(mayRun("web", undefined, "pod", true)).toBe(true);
    expect(mayRun("android", undefined, "pod", false)).toBe(false);
    expect(mayRun("android", undefined, "hub", true)).toBe(false);
    expect(mayRun("web", undefined, "dev", true)).toBe(false);
    expect(mayRun("ios", undefined, undefined, false)).toBe(true);
  });
});
