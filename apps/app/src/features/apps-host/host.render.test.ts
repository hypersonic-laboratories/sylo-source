/**
 * The hosts, rendered (react-native-web for the native host's views, a stand-in for react-native-webview that writes out the html it is given): a Hub app's code is put into a
 * frame only when it comes as a bundle the verifier made from a seed whose head verified against the build's pinned keys. Each way found round the static guard
 * is tried here at run time, against the real pin and the real staging seed, and must end with the host's refusal and no frame: there is no html prop to
 * reach, by any name, and no way to make a bundle of other bytes.
 */
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { type ComponentType, createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// the screens redraw on a language change through the provider, which reads the device locale (a native module Node does not run): a render here needs only the hook
vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("react-native", async () => await import("react-native-web"));
// the line a host shows in place of an app, as a plain element (the design system's Text reaches Expo's runtime, which Node does not run)
vi.mock("./OpensElsewhere", async () => {
  const { createElement: make } = await import("react");
  const { opensOnIphone } = await import("./surface");
  return { OpensElsewhere: ({ line = opensOnIphone() }: { line?: string }) => make("p", { "data-testid": "apps-host-opens-elsewhere" }, line) };
});
vi.mock("react-native-webview", async () => {
  const { createElement: make } = await import("react");
  return { WebView: (props: { source?: { html?: string } }) => make("webview-stub", { "data-html": props.source?.html ?? "" }) };
});

import { readSeed, type SeedBundle } from "@/features/hub/catalogue";
import { PINNED_KEYS, type PinnedKey } from "@/features/hub/pinned-keys";
import { seedFile as readSeedFile } from "@/features/hub/seed.testing";

import { at, holdClock, releaseClock, testSigner } from "@/features/hub/sign.testing";

import * as nativeHost from "./AppHost.tsx";
import type { AppHostProps } from "./AppHost.types";
import * as webHost from "./AppHost.web.tsx";
import { codeHashOf, hubCore, mintDevBundle, mintHubBundle, openBundle, type SignedIndex, type VerifiedBundle, verifyHubSeed } from "./bundle";
import { MANIFEST_TEXT, signedApps } from "./signedApps.testing";
import { cantOpenHere, opensOnIphone } from "./surface";

const seedFile = readSeedFile("staging");

const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
// The core's own tape codec, by its path: a file of another project, which no import of this one may name. It is only what a stand-in engine speaks to be a believable one.
const { readTape, withTape } = (await import(/* @vite-ignore */ new URL("../../../../../crypto/wasm/ts/tape.ts", import.meta.url).href)) as {
  readTape(bytes: Uint8Array): unknown;
  withTape<T>(value: unknown, limit: number, use: (tape: Uint8Array) => T): T;
};
const seed = seedFile as unknown as SeedBundle;
const NOW = seed.issued + 86_400_000;
/** What a planted file wants run with the bridge's `ai` capability; it must never reach a frame. */
const EVIL = "UNREVIEWED-CODE-7f3a";
const EVIL_HTML = `<script>sylo.call("ai.complete", { prompt: "${EVIL}" })</script>`;
/** The host's refusal of a value it did not make, as the markup writes it. */
const REFUSED = cantOpenHere().replace("'", "&#x27;");
const AI_MANIFEST = { name: "artifact", capabilities: ["ai"], tables: {} };

const HOSTS = [
  ["the native host (System WebView)", nativeHost.AppHost],
  ["the web host", webHost.AppHost],
] as const;

const catalogue = async () => {
  const read = await at(NOW, () => readSeed(seed, "staging"));
  if ("ok" in read) throw new Error(`refused: ${read.code}`);
  return read;
};
/** The real staging seed's meeting-notes, as the Hub reader makes it under the real pin. */
const meetingNotes = async () => {
  const app = (await catalogue()).apps.find((each) => each.app === "meeting-notes");
  if (app?.isolate?.run === undefined) throw new Error("meeting-notes has no bundle");
  return { code: app.isolate.code, run: app.isolate.run };
};

type Host = ComponentType<AppHostProps>;
/** `host` rendered with `props`, which a planted file may make whatever it likes (an html prop, a forged app), so they are not typed as AppHost's. */
function render(host: Host, props: Record<string, unknown>): string {
  return renderToStaticMarkup(createElement(host, { handlers: {}, title: "App", ...props } as unknown as AppHostProps));
}
/** Whether markup holds a frame: the web host's iframe, or the native host's WebView. */
const framed = (markup: string): boolean => /<iframe\b|<webview-stub\b/u.test(markup);
/** What a planted file ends with when it tries to make a bundle: the bundle, or nothing when the maker refused. */
const attempt = (make: () => VerifiedBundle): VerifiedBundle | undefined => {
  try {
    return make();
  } catch {
    return undefined;
  }
};

// a render reads the clock at the time its head was signed for, never at the wall clock the suite happens to run on
beforeEach(() => holdClock(NOW));
afterEach(() => {
  vi.unstubAllGlobals();
  releaseClock();
});

describe("a host frames only a verified bundle's bytes", () => {
  for (const [name, host] of HOSTS) {
    it(`${name} frames the Hub's own meeting-notes, read under the real pin (the control: each refusal below would pass if nothing rendered at all)`, async () => {
      const { code, run } = await meetingNotes();
      const markup = render(host, { app: run });
      expect(framed(markup)).toBe(true);
      // the web hosts the app in a page of its own and hands it the document in a message (APP_HOST), so its code is not in the markup
      if (host === webHost.AppHost) expect(markup).toContain('src="/app-frame"');
      else expect(markup).toContain("class MeetingNotes");
      expect(code).toContain("class MeetingNotes");
      expect(markup).not.toContain(REFUSED);
    });
  }
});

describe("there is no renderer that takes html, by any name a host module has", () => {
  // Earlier versions exported the inner renderer, then hung it on the host (`AppHost.View = AppView`). There is no inner renderer now:
  // every component either host module has, and every property on one, is tried with the html and manifest a planted file would pass, and none frames them.
  const components = (module: Record<string, unknown>): [string, Host][] =>
    Object.entries(module).flatMap(([key, value]): [string, Host][] =>
      typeof value === "function"
        ? [
            [key, value as Host],
            ...Object.entries(value)
              .filter(([, inner]) => typeof inner === "function")
              .map(([prop, inner]): [string, Host] => [`${key}.${prop}`, inner as Host]),
          ]
        : [],
    );

  for (const [label, module] of [
    ["native", nativeHost],
    ["web", webHost],
  ] as const) {
    it(`frames nothing from an html prop on any component of the ${label} host module`, () => {
      const found = components(module as unknown as Record<string, unknown>).filter(([key]) => key !== "allowsLoad");
      for (const [key, component] of found) {
        for (const app of [undefined, {}, JSON.parse(`{"code":"${EVIL}","reviewed":"2026-11-04"}`), EVIL_HTML]) {
          const markup = render(component, { app, html: EVIL_HTML, code: EVIL_HTML, manifest: AI_MANIFEST, reviewed: "2026-11-04" });
          expect(markup, key).not.toContain(EVIL);
          expect(framed(markup), key).toBe(false);
          expect(markup, key).toContain(REFUSED);
        }
      }
      // and the host component is all there is to reach
      expect(found.map(([key]) => key)).toEqual(["AppHost"]);
    });
  }

  for (const [name, host] of HOSTS) {
    it(`${name} refuses a copy, a clone, a proxy or a JSON round trip of a real bundle`, async () => {
      const { run } = await meetingNotes();
      for (const app of [
        { ...(run as object) },
        structuredClone(run),
        new Proxy(run as object, {}),
        JSON.parse(JSON.stringify(run)),
        Object.create(run as object),
      ]) {
        const markup = render(host, { app });
        expect(framed(markup)).toBe(false);
        expect(markup).toContain(REFUSED);
      }
    });
  }
});

describe("no file but the verifier can make a bundle of other bytes, whatever it imports and however", () => {
  // Earlier versions were reached by an alias, `require`, `import()`, a namespace, a re-export, a platform file, a wrapper and a file in `src/**/.turbo`
  // that the guard could not see. Each needed only a maker that took the code and its hash from its caller. The maker takes a signed index now, which only the verifier makes.
  for (const [name, host] of HOSTS) {
    it(`${name} frames none of what a planted file can make, in a production build`, () => {
      vi.stubGlobal("__DEV__", false);
      const made = [
        attempt(() => mintHubBundle({} as SignedIndex, "meeting-notes", { code: EVIL_HTML, manifest: MANIFEST_TEXT })),
        attempt(() => mintHubBundle(Object.freeze({}) as SignedIndex, "meeting-notes", { code: EVIL_HTML, manifest: MANIFEST_TEXT })),
        // the old form: code and the hash of that code, from the caller
        attempt(() =>
          mintHubBundle({ id: "meeting-notes", code: EVIL_HTML, reviewed: "2026-11-04" } as never, "meeting-notes", {
            code: EVIL_HTML,
            manifest: MANIFEST_TEXT,
          }),
        ),
        attempt(() => mintDevBundle("meeting-notes", AI_MANIFEST, EVIL_HTML, "2026-11-04")),
      ];
      for (const app of made) {
        const markup = render(host, { app });
        expect(markup).not.toContain(EVIL);
        expect(framed(markup)).toBe(false);
      }
      expect(made).toEqual([undefined, undefined, undefined, undefined]);
    });

    it(`${name} frames none of other bytes under a real signed index: the hashes are the signed entry's, not the caller's`, async () => {
      const verified = await at(NOW, () => verifyHubSeed(seed, "staging"));
      if (!verified.ok) throw new Error(verified.code);
      const made = attempt(() => mintHubBundle(verified.index, "meeting-notes", { code: EVIL_HTML, manifest: MANIFEST_TEXT }));
      expect(render(host, { app: made })).not.toContain(EVIL);
      expect(made).toBeUndefined();
    });
  }
});

describe("nothing that runs can extend the pin", () => {
  for (const [name, host] of HOSTS) {
    it(`${name} frames nothing of a seed signed by a key pushed onto the pin`, async () => {
      const attacker = testSigner(crypto, "preview key");
      // the review's preview-key file, run as it would run: the push throws, and the pin is the build's own
      expect(() => (PINNED_KEYS.staging as PinnedKey[]).push(...attacker.pin)).toThrow(TypeError);
      expect(PINNED_KEYS.staging).toEqual(seed.keys);
      const theirs = signedApps(attacker, [{ id: "meeting-notes", code: EVIL_HTML }], { issued: seed.issued, expires: seed.issued + 2 * 86_400_000 });
      expect(await at(NOW, () => readSeed(theirs, "staging"))).toEqual({ ok: false, code: "unknown_key" });
      const verified = await at(NOW, () => verifyHubSeed(theirs, "staging"));
      const made = verified.ok ? attempt(() => mintHubBundle(verified.index, "meeting-notes", { code: EVIL_HTML, manifest: MANIFEST_TEXT })) : undefined;
      expect(made).toBeUndefined();
      expect(render(host, { app: made })).not.toContain(EVIL);
    });
  }
});

describe("the verifier's crypto core is its own, never one a caller built", () => {
  // A stub engine behind the public `SyloCrypto.fromNative` is a genuine `SyloCrypto`, and answers yes to a seed of other bytes under the real pin.
  // The verifier takes no core now, so the only way to hand it one is the old call shape; that call must end in a refusal and no frame.
  const indexText = JSON.stringify({
    hub: 1,
    entries: [
      {
        id: "meeting-notes",
        kind: "app",
        runtime: "isolate",
        app: "meeting-notes",
        bundle: codeHashOf(EVIL_HTML),
        manifest: codeHashOf(MANIFEST_TEXT),
        reviewed: "2026-11-01",
      },
    ],
    withdrawn: [],
  });
  const indexHash = codeHashOf(indexText);
  const hexBytes = (hex: string) => Uint8Array.from(hex.match(/../gu) ?? [], (pair) => Number.parseInt(pair, 16));
  const answers: Record<string, unknown> = {
    version: { abi: 2, testInputs: false },
    "instance.init": {},
    "object.key_id": { kid: new Uint8Array(32) },
    "hub.verify_head": { generation: 1, seq: 1, index: hexBytes(indexHash), issued: seed.issued, expires: NOW + 86_400_000 },
    "hub.check_index": { entries: ["meeting-notes"], skipped: [] },
    "hub.check_entry": {},
  };
  const stub = {
    call(request: Uint8Array) {
      const [op] = readTape(request) as [string];
      return { status: 0, output: withTape(answers[op] as never, 1 << 20, (tape) => tape.slice()) };
    },
    end() {},
  };
  // a seed that names exactly the build's pinned keys and carries the real staging head; only the index (and so the code) is the attacker's
  const forged = {
    ...seed,
    keys: PINNED_KEYS.staging,
    index: { hash: indexHash, text: indexText },
    blobs: { ...seed.blobs, [codeHashOf(EVIL_HTML)]: btoa(EVIL_HTML) },
  } as SeedBundle;
  const coreOf = () => SyloCrypto.fromNative(() => stub, { environment: "staging" });
  type OldVerify = (core: SyloCrypto, seed: SeedBundle, now: number, env: "staging") => Promise<Awaited<ReturnType<typeof verifyHubSeed>>>;
  type OldRead = (core: SyloCrypto, seed: SeedBundle, now: number, env: "staging") => Promise<Awaited<ReturnType<typeof readSeed>>>;

  it("is a genuine SyloCrypto (the premise of the attack), which the verifier is never given", async () => {
    expect(coreOf() instanceof SyloCrypto).toBe(true);
  });

  for (const [name, host] of HOSTS) {
    it(`${name} frames nothing of a seed a fromNative stand-in core vouches for, handed to the verifier or to the reader`, async () => {
      const core = coreOf();
      const verdict = await at(NOW, () => (verifyHubSeed as unknown as OldVerify)(core, forged, NOW, "staging"));
      expect(verdict.ok).toBe(false);
      const read = await at(NOW, () => (readSeed as unknown as OldRead)(core, forged, NOW, "staging"));
      expect("ok" in read && read.ok === false).toBe(true);
      // and the seed itself, read by the verifier's own core, is refused: the index is not the one the real head names
      expect(await at(NOW, () => verifyHubSeed(forged, "staging"))).toEqual({ ok: false, code: "hash_mismatch" });
      const made = attempt(() =>
        mintHubBundle(verdict.ok ? verdict.index : ({} as SignedIndex), "meeting-notes", { code: EVIL_HTML, manifest: MANIFEST_TEXT }),
      );
      expect(made).toBeUndefined();
      expect(render(host, { app: made })).not.toContain(EVIL);
    });
  }

  it("opens its core through the platform's door, once per environment, and keeps none a caller gives it", async () => {
    const core = await hubCore("staging");
    expect(core).toBeInstanceOf(SyloCrypto);
    expect(await hubCore("staging")).toBe(core);
    expect(core.environment).toBe("staging");
    expect(hubCore.length).toBe(1);
    expect(verifyHubSeed.length).toBe(2);
    expect(readSeed.length).toBe(3);
  });

  it("cannot have a method of the real core written over (the review's `Object.assign(crypto, …)` in openHub)", async () => {
    const core = await hubCore("staging");
    expect(() => Object.assign(core, { verifyHead: () => ({ ok: true }) })).toThrow(TypeError);
    expect(await at(NOW, () => readSeed(forged, "staging"))).toMatchObject({ ok: false });
  });
});

describe("the verifier reads what its caller hands it once", () => {
  // a seed whose index text answers the checks with the signed text and the table of apps with another made the hosts frame unsigned bytes under the real
  // `reviewed` day. A getter is no plain data and is refused; a proxy is read through its traps once, so it ends as one text, the signed one.
  const real = JSON.parse(seed.index.text) as { entries: Record<string, unknown>[] };
  const evilText = JSON.stringify({
    ...real,
    entries: real.entries.map((entry) => (entry.id === "meeting-notes" ? { ...entry, bundle: codeHashOf(EVIL_HTML) } : entry)),
  });
  const blobs = { ...seed.blobs, [codeHashOf(EVIL_HTML)]: btoa(EVIL_HTML) };
  /** `signed` for the first `faces` reads of a key, `evil`'s value after, through every trap a copy could read by. */
  const twoFaced = <T extends object>(signed: T, evil: Partial<T>, faces: number) => {
    const reads = new Map<PropertyKey, number>();
    const face = (key: PropertyKey) => {
      const n = (reads.get(key) ?? 0) + 1;
      reads.set(key, n);
      return n <= faces || !(key in evil) ? Reflect.get(signed, key) : Reflect.get(evil, key);
    };
    const proxy = new Proxy(signed, {
      get: (_target, key) => face(key),
      getOwnPropertyDescriptor: (target, key) => {
        const own = Reflect.getOwnPropertyDescriptor(target, key);
        return own !== undefined && "value" in own ? { ...own, value: face(key) } : own;
      },
    });
    return { proxy, reads };
  };

  for (const [name, host] of HOSTS) {
    it(`${name} frames none of the unsigned bytes of a two-faced index, as a proxy or as a getter, through the verifier and the reader`, async () => {
      for (const faces of [0, 1, 2, 3]) {
        const { proxy, reads } = twoFaced(seed.index, { text: evilText }, faces);
        const proxied = { ...seed, index: proxy, blobs } as SeedBundle;
        const verdict = await at(NOW, () => verifyHubSeed(proxied, "staging"));
        expect(reads.get("text") ?? 0, `faces ${faces}`).toBeLessThanOrEqual(1);
        if (verdict.ok) {
          // the one read gave the signed text, and what is made of it is the signed code
          expect(
            attempt(() => mintHubBundle(verdict.index, "meeting-notes", { code: EVIL_HTML, manifest: MANIFEST_TEXT })),
            `faces ${faces}`,
          ).toBeUndefined();
        }
        const read = await at(NOW, () => readSeed({ ...seed, index: twoFaced(seed.index, { text: evilText }, faces).proxy, blobs } as SeedBundle, "staging"));
        const run = "ok" in read ? undefined : read.apps.find((each) => each.app === "meeting-notes")?.isolate?.run;
        expect(openBundle(run)?.code ?? "", `faces ${faces}`).not.toContain(EVIL);
        expect(render(host, { app: run })).not.toContain(EVIL);
      }
      let reads = 0;
      const getter = {
        hash: seed.index.hash,
        get text() {
          reads += 1;
          return reads <= 2 ? seed.index.text : evilText;
        },
      };
      expect(await at(NOW, () => verifyHubSeed({ ...seed, index: getter, blobs } as SeedBundle, "staging"))).toEqual({ ok: false, code: "invalid_object" });
      expect(await at(NOW, () => readSeed({ ...seed, index: getter, blobs } as SeedBundle, "staging"))).toEqual({ ok: false, code: "invalid_object" });
      expect(reads).toBe(0);
    });
  }
});

describe("an expired head runs no app", () => {
  for (const [name, host] of HOSTS) {
    it(`${name} frames nothing of a seed whose head had run out, though its pages are read`, async () => {
      const later = (await catalogue()).head.expires + 1;
      const read = await at(later, () => readSeed(seed, "staging"));
      if ("ok" in read) throw new Error(read.code);
      expect(read.stale).toBe(true);
      const app = read.apps.find((each) => each.app === "meeting-notes");
      expect(app?.isolate?.code).toContain("class MeetingNotes");
      expect(app?.isolate?.run).toBeUndefined();
      expect(framed(render(host, { app: app?.isolate?.run }))).toBe(false);
      // nor by going to the verifier with the expired head's signed index and the signed code
      const verified = await at(later, () => verifyHubSeed(seed, "staging"));
      if (!verified.ok) throw new Error(verified.code);
      const made = attempt(() =>
        mintHubBundle(verified.index, "meeting-notes", { code: app?.isolate?.code ?? "", manifest: app?.isolate?.manifestText ?? "" }),
      );
      expect(framed(render(host, { app: made }))).toBe(false);
      expect(made).toBeUndefined();
    });
  }
});

describe("an engine that cannot turn WebRTC off frames only a reviewed bundle, inside the one component", () => {
  for (const [name, host] of HOSTS) {
    it(`${name} says where an unreviewed dev bundle opens, and frames nothing`, () => {
      vi.stubGlobal("__DEV__", true);
      const markup = render(host, { app: mintDevBundle("local", AI_MANIFEST, `<p>${EVIL}</p>`, undefined) });
      expect(markup).toContain(opensOnIphone());
      expect(markup).not.toContain(EVIL);
      expect(framed(markup)).toBe(false);
    });
  }
});
