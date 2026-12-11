// The pairing that starts by itself (pair-host.ts): named from the machine, handed to the Sylo app on this computer when one is running, shown as a QR
// when none is, never renewed for no one to look at, and not started again soon after it was left unanswered, or for a day after it was declined.
import type { SyloCrypto } from "@sylo/crypto";
import { describe, expect, it } from "vitest";
import type { KeptPair, KeyShelf } from "../../app/src/core/companion/session-key.ts";
import { endpointsFor } from "../../app/src/core/config/endpoints.ts";
import { ownAddresses, pairBuild } from "../src/pair-build.ts";
import {
  APP_PAIRING_MAX_MS,
  AUTO_AFTER_ENDED_MS,
  AUTO_AGAIN_MS,
  AUTO_KEY,
  AUTO_RUN_KEY,
  AUTO_TRIES_KEY,
  AUTO_WAITS_MS,
  NOT_CONNECTED_LINE,
  PairHost,
  type PairHostInput,
  type PopupState,
} from "../src/pair-host.ts";

// A clock that moves only when something waits on it, so a code's minute passes in no time.
function world(
  options: {
    app?: "running" | "closed" | "elsewhere" | "unnamed" | "absent" | "none";
    /** What the app answers to the first offer, the second and so on; the last answer stands after that. */
    answers?: readonly ("running" | "closed" | "elsewhere" | "unnamed" | "absent" | "none")[];
    computer?: string;
    laterComputer?: string;
    poll?: "open" | "declined" | "answered";
    /** The offers from this one on (0 is the first) wait for `release()` before they answer. */
    holdFrom?: number;
    /** Where the session key is kept (none: the browser's IndexedDB, which Node has not). */
    shelf?: KeyShelf;
    /** Runs before each write to the extension's storage lands. */
    beforeSet?: (items: Record<string, unknown>) => void;
  } = {},
) {
  let pollNow: "open" | "declined" | "answered" = options.poll ?? "open";
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let clock = Date.UTC(2026, 9, 24, 12, 0, 0);
  const kept = new Map<string, unknown>();
  const joined: string[] = [];
  const posts: number[] = [];
  let looked = 0;
  // Once the phone answered and the offer went, the person approves: the grant comes back, as the core opens it, and the session with it.
  let offered = false;
  const crypto = {
    createPairing: () => ({
      pairing: {
        drop: () => undefined,
        finish: () => ({ ok: true }),
        offerBrowser: () => ({ ok: true, box: new Uint8Array([1]) }),
        openTransfer: () => ({
          ok: true,
          joined: "browser",
          kind: "hands",
          account: new Uint8Array(32).fill(1),
          grant: new Uint8Array([4, 4]),
          id: new Uint8Array(32).fill(2),
          exp: clock + 180 * 86_400_000,
          head: new Uint8Array(32).fill(5),
          label: "Mac",
          pin: null,
        }),
      },
      id: new Uint8Array(16),
      share: new Uint8Array(32),
      secret: "ABCDE",
    }),
  } as unknown as SyloCrypto;
  const fetched = async (url: string): Promise<Response> => {
    if (url.endsWith("/v1/pairings")) {
      posts.push(clock);
      const lookup = posts.length % 2 === 0 ? "K7MP" : "9WX4";
      return Response.json({ id: "AAAAAAAAAAAAAAAAAAAAAA", lookup, exp: clock + 60_000 });
    }
    if (url.endsWith("/v1/place")) {
      return Response.json({ place: { country: "MX", at: clock, key: "place-key", sig: "A".repeat(86) } });
    }
    if (url.endsWith("/offer")) {
      offered = true;
      return Response.json({});
    }
    if (pollNow === "answered" && offered) {
      const session = { session: "A".repeat(43), backendToken: "backend", edgeToken: "edge", expires: clock + 300_000, user: "user-1" };
      return Response.json({ state: "claimed", transfer: "AAAA", session });
    }
    // The phone's share once the person typed the code (32 bytes, base64url).
    return Response.json(pollNow === "answered" ? { state: pollNow, share: "A".repeat(43) } : { state: pollNow });
  };
  const endpoints = endpointsFor({ env: "local" }, "web");
  const input: PairHostInput = {
    build: { endpoints, linkHost: "link.example.test" },
    own: async () => ownAddresses(endpoints),
    store: {
      get: async (keys) => Object.fromEntries(keys.filter((key) => kept.has(key)).map((key) => [key, kept.get(key)])),
      set: async (items) => {
        options.beforeSet?.(items);
        for (const [key, value] of Object.entries(items)) {
          kept.set(key, value);
        }
      },
      remove: async () => undefined,
    },
    crypto: async () => crypto,
    linked: () => undefined,
    now: () => clock,
    wait: async (ms) => {
      clock += ms;
      await new Promise((resolve) => setTimeout(resolve, 0));
    },
    fetch: fetched,
    computer: async () => (joined.length > 0 ? (options.laterComputer ?? options.computer) : options.computer),
    platform: async () => "Mac",
    join: async (code) => {
      joined.push(code);
      looked += 1;
      if (options.holdFrom !== undefined && joined.length > options.holdFrom) {
        await gate;
      }
      return options.answers?.[Math.min(joined.length - 1, options.answers.length - 1)] ?? options.app ?? "none";
    },
    appRetryMs: 5,
    ...(options.shelf === undefined ? {} : { shelf: options.shelf }),
  };
  // what lives as long as one browser run: a second map stands for it, and a new one for a new run of Chrome
  const run = new Map<string, unknown>();
  const sessionStore = {
    get: async (keys: string[]) => Object.fromEntries(keys.filter((key) => run.has(key)).map((key) => [key, run.get(key)])),
    set: async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) {
        run.set(key, value);
      }
    },
    remove: async () => undefined,
  };
  return {
    input,
    withRun: (): PairHostInput => ({ ...input, session: sessionStore }),
    newRun: () => run.clear(),
    run,
    kept,
    joined,
    posts,
    looked: () => looked,
    setPoll: (state: "open" | "declined") => {
      pollNow = state;
    },
    release: () => release(),
    advance: (ms: number) => (clock += ms),
    now: () => clock,
  };
}

async function until(host: PairHost, ok: (state: PopupState) => boolean): Promise<PopupState> {
  for (let turn = 0; turn < 400; turn += 1) {
    const state = host.state();
    if (ok(state)) {
      return state;
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`never: ${JSON.stringify(host.state())}`);
}

describe("a pairing that starts by itself", () => {
  it("is named from the machine and handed to the app on it, which asks the person there: no typing, nothing to press", async () => {
    const w = world({ app: "running", computer: "Bison" });
    const host = new PairHost(w.input);
    expect(await host.auto()).toBe("app");
    const state = await until(host, (s) => s.phase === "pairing" && s.app === true);
    expect(state).toMatchObject({ phase: "pairing", step: "showing", label: "Bison", app: true });
    // The code the app was given is the one the phone would scan, with no hyphen, and it was given once.
    expect(w.joined).toHaveLength(1);
    expect(w.joined[0]).toMatch(/^[2-9A-HJKMNP-Z]{10}$/);
    host.cancel();
  });

  it("takes the computer's name from the app once it answers, when the name was not known as the pairing began", async () => {
    // a fresh install asks before the app has made its host known to this Chrome: the platform's word, then the app's name once it holds the code
    const w = world({ app: "running", laterComputer: "Bison" });
    const host = new PairHost(w.input);
    expect(await host.auto()).toBe("app");
    expect(await until(host, (s) => s.phase === "pairing" && s.app === true)).toMatchObject({ label: "Bison" });
    host.cancel();
  });

  it("is named by the platform when no app names the computer, and shows the QR and the code when no app takes it", async () => {
    const w = world({ app: "none" });
    const host = new PairHost(w.input);
    expect(await host.auto()).toBe("none");
    const state = await until(host, (s) => s.phase === "pairing" && s.code !== undefined);
    expect(state).toMatchObject({ phase: "pairing", label: "Mac" });
    expect(state.phase === "pairing" ? state.app : undefined).toBeUndefined();
    expect(state.phase === "pairing" ? state.link : "").toMatch(/^https:\/\/link\.example\.test\/p#/);
    host.cancel();
  });

  it("shows the QR on a staging build made with no --link-host: the link names the environment's own host, and carries the same code the popup types", async () => {
    // The build the self-updating folder is made with: `--env staging --api <backend>` and nothing else.
    const w = world({ app: "none" });
    const host = new PairHost({ ...w.input, build: pairBuild({ env: "staging", apiUrl: "https://backend.example" }) });
    await host.auto();
    const state = await until(host, (s) => s.phase === "pairing" && s.code !== undefined);
    const code = state.phase === "pairing" ? (state.code ?? "") : "";
    const link = state.phase === "pairing" ? (state.link ?? "") : "";
    expect(link).toMatch(/^https:\/\/link\.staging\.sylo\.im\/p#[0-9A-Z]{10}$/);
    expect(link.split("#")[1]).toBe(code.replaceAll("-", ""));
    host.cancel();
  });

  it("offers the code again, to an app that has just been installed, until one takes it", async () => {
    const w = world({ app: "closed" });
    const host = new PairHost(w.input);
    const off = host.watch(() => undefined);
    await host.auto();
    await until(host, () => w.looked() >= 3);
    off();
    expect(w.joined.length).toBeGreaterThanOrEqual(3);
    host.cancel();
  });

  it("says what the app on this computer said when it did not take the code, and stops saying it once it does", async () => {
    for (const [app, host] of [
      ["closed", "closed"],
      ["unnamed", "closed"],
      ["elsewhere", "elsewhere"],
    ] as const) {
      const w = world({ app });
      const pairing = new PairHost(w.input);
      const off = pairing.watch(() => undefined);
      await pairing.auto();
      const state = await until(pairing, (s) => s.phase === "pairing" && s.host === host);
      expect(state).toMatchObject({ phase: "pairing", step: "showing", host });
      expect(state).not.toHaveProperty("app");
      off();
      pairing.cancel();
    }
    // An absent host, or one that did not answer, is no word on the app: the phone's QR is what there is.
    for (const app of ["absent", "none"] as const) {
      const w = world({ app });
      const pairing = new PairHost(w.input);
      await pairing.auto();
      const state = pairing.state();
      expect(state.phase === "pairing" && state.host).toBeFalsy();
      pairing.cancel();
    }
    // An app that was elsewhere and is then the right one (it was opened, or updated) takes the code, and the word goes.
    const w = world({ answers: ["elsewhere", "running"] });
    const pairing = new PairHost(w.input);
    const off = pairing.watch(() => undefined);
    await pairing.auto();
    const taken = await until(pairing, (s) => s.phase === "pairing" && s.app === true);
    expect(taken).not.toHaveProperty("host");
    off();
    pairing.cancel();
  });

  it("keeps offering the code to a host that is not there yet (the app makes its host known to a new Chrome within seconds), page or no page; a host that answers wrongly or late is not started over and over with no page", async () => {
    const quiet = world({ app: "none" });
    const silent = new PairHost(quiet.input);
    await silent.auto();
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(quiet.looked()).toBe(1);
    silent.cancel();
    const w = world({ app: "absent" });
    const host = new PairHost(w.input);
    await host.auto();
    await until(host, () => w.looked() >= 3);
    host.cancel();
  });

  it("is not started again within 15 minutes, and not for a day after the person declined", async () => {
    const w = world({ app: "none" });
    const host = new PairHost(w.input);
    await host.auto();
    host.cancel();
    expect(w.kept.get(AUTO_KEY)).toBeGreaterThan(w.now());
    expect(await new PairHost(w.input).auto()).toBe("later");
    w.advance(AUTO_AGAIN_MS + 1);
    const again = new PairHost(w.input);
    expect(await again.auto()).toBe("none");
    again.cancel();

    const declined = world({ app: "none", poll: "declined" });
    const host2 = new PairHost(declined.input);
    // A pairing the approver said no to ends, and the next start by itself waits a day.
    host2.look();
    await until(host2, (s) => s.phase === "pairing" && s.ended?.code === "declined");
    host2.cancel();
    expect(declined.kept.get(AUTO_KEY)).toBe(declined.now() + AUTO_AFTER_ENDED_MS);
  });

  it("starts by itself once per browser run: the worker waking again in the same run, with the 15 minutes long gone, does not ask again", async () => {
    const w = world({ app: "none" });
    const first = new PairHost(w.withRun());
    expect(await first.auto()).toBe("none");
    first.cancel();
    expect(w.run.get(AUTO_RUN_KEY)).toBe(true);
    w.advance(AUTO_AFTER_ENDED_MS * 2);
    expect(await new PairHost(w.withRun()).auto()).toBe("later");
    // Chrome started again: a new run may ask
    w.newRun();
    const next = new PairHost(w.withRun());
    expect(await next.auto()).toBe("none");
    next.cancel();
  });

  it("waits longer after each pairing nobody answered: 15 minutes, an hour, then a day", async () => {
    const w = world({ app: "none" });
    for (const [at, wait] of AUTO_WAITS_MS.entries()) {
      w.newRun();
      const host = new PairHost(w.withRun());
      const began = w.now();
      expect(await host.auto()).toBe("none");
      host.cancel();
      expect(w.kept.get(AUTO_TRIES_KEY)).toBe(at + 1);
      expect(w.kept.get(AUTO_KEY)).toBe(began + wait);
      w.newRun();
      w.advance(began + wait - w.now() - 1);
      expect(await new PairHost(w.withRun()).auto()).toBe("later");
      w.advance(2);
    }
    // a fourth keeps the day
    w.newRun();
    const host = new PairHost(w.withRun());
    const began = w.now();
    await host.auto();
    host.cancel();
    expect(w.kept.get(AUTO_KEY)).toBe(began + AUTO_AFTER_ENDED_MS);
  });

  it("does not believe a wait kept further off than a day: it is a clock that was wrong", async () => {
    const w = world({ app: "none" });
    w.kept.set(AUTO_KEY, w.now() + 365 * 24 * 60 * 60_000);
    const host = new PairHost(w.input);
    expect(await host.auto()).toBe("none");
    host.cancel();
    expect(w.kept.get(AUTO_KEY)).toBeLessThanOrEqual(w.now() + AUTO_AFTER_ENDED_MS);
  });

  it("ends a grant on purpose with a day's quiet, and one that ran out with none", () => {
    const w = world();
    new PairHost(w.input).forgetLocal("expired");
    expect(w.kept.has(AUTO_KEY)).toBe(false);
    new PairHost(w.input).forgetLocal("signed_out");
    expect(w.kept.get(AUTO_KEY)).toBe(w.now() + AUTO_AFTER_ENDED_MS);
  });

  it("goes on showing a pairing already under way when another build's link is forgotten, rather than say the Chrome is not connected", async () => {
    const w = world({ app: "none" });
    const host = new PairHost(w.input);
    host.look();
    const before = await until(host, (s) => s.phase === "pairing" && s.code !== undefined);
    host.forgetLocal("other_edge");
    expect(host.state()).toMatchObject({ phase: "pairing", step: "showing", code: before.phase === "pairing" ? before.code : "" });
    expect(host.state()).not.toHaveProperty("ended");
    expect(w.kept.has(AUTO_KEY)).toBe(false);
    host.cancel();
  });

  it("says a link another build made is gone, and sets no day's quiet: the person ended nothing, so pairing again keeps its usual limits", () => {
    const w = world();
    const host = new PairHost(w.input);
    host.forgetLocal("other_edge");
    expect(host.state()).toEqual({ phase: "idle", ended: { code: "other_edge", line: NOT_CONNECTED_LINE } });
    expect(w.kept.has(AUTO_KEY)).toBe(false);
    // and the worker that starts after it says so again, writing nothing
    const next = new PairHost(w.input);
    next.recall("other_edge");
    expect(next.state()).toMatchObject({ phase: "idle", ended: { code: "other_edge", line: NOT_CONNECTED_LINE } });
    expect(w.kept.has(AUTO_KEY)).toBe(false);
  });

  it("says again, once the worker has started anew, that the last link ended and why it did, and says nothing for one that only ran out", () => {
    const w = world();
    const host = new PairHost(w.input);
    host.recall("refused");
    expect(host.state()).toMatchObject({ phase: "idle", ended: { code: "refused" } });
    const quiet = new PairHost(w.input);
    quiet.recall("expired");
    expect(quiet.state()).toEqual({ phase: "idle" });
    // writes nothing: no day's quiet is set again
    expect(w.kept.has(AUTO_KEY)).toBe(false);
  });

  it("is not renewed for no one to look at: a code that lapses with no page showing it ends the pairing", async () => {
    const w = world({ app: "none" });
    const host = new PairHost(w.input);
    await host.auto();
    await until(host, (s) => s.phase === "pairing" && s.code !== undefined);
    // The code's minute passes with nobody watching: the pairing stops where it is, instead of making a new one each minute.
    await until(host, (s) => s.phase === "idle");
    expect(w.posts.length).toBeLessThanOrEqual(2);
  });

  it("is renewed while a page shows it, and the new code goes to the app as well", async () => {
    const w = world({ app: "running" });
    const host = new PairHost(w.input);
    const off = host.watch(() => undefined);
    await host.auto();
    await until(host, () => w.posts.length >= 2);
    await until(host, () => new Set(w.joined).size >= 2);
    const state = await until(host, (s) => s.phase === "pairing" && s.code !== undefined);
    expect(state.phase).toBe("pairing");
    off();
    host.cancel();
  });
});

describe("the order of things does not matter to a pairing the app is to approve", () => {
  it("offers the code again to an app that was not ready, with no page showing it, until the app takes it", async () => {
    // the app is closed, or not signed in yet, as the extension makes its code; it is there a few seconds later
    const w = world({ answers: ["closed", "closed", "running"] });
    const host = new PairHost(w.input);
    await host.auto();
    const state = await until(host, (s) => s.phase === "pairing" && s.app === true);
    expect(state).toMatchObject({ phase: "pairing", step: "showing", app: true });
    expect(w.joined).toHaveLength(3);
    expect(new Set(w.joined).size).toBe(1);
    host.cancel();
  });

  it("keeps offering the same code while it is the one shown, even after the app said it holds it: a code can be lost between the app's host and a screen", async () => {
    const w = world({ app: "running" });
    const host = new PairHost(w.input);
    await host.auto();
    await until(host, () => w.looked() >= 4);
    expect(new Set(w.joined.slice(0, 4)).size).toBe(1);
    host.cancel();
  });

  it("stops offering when the pairing is cancelled, and asks nothing more", async () => {
    const w = world({ app: "running" });
    const host = new PairHost(w.input);
    await host.auto();
    await until(host, () => w.looked() >= 2);
    host.cancel();
    const asked = w.looked();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(w.looked()).toBe(asked);
  });

  it("replaces a code the app held and nobody answered, with no page showing, and gives up after ten minutes", async () => {
    const w = world({ app: "running" });
    const host = new PairHost(w.input);
    await host.auto();
    await until(host, () => new Set(w.joined).size >= 2);
    // it is the app that asks the person, so no popup has to be open for the next code
    expect(host.state()).toMatchObject({ phase: "pairing" });
    // ten minutes of codes at a minute each, and it ends where it is rather than go on for ever
    await until(host, (s) => s.phase === "idle");
    expect(w.posts.length).toBeGreaterThanOrEqual(3);
    expect(w.posts.length).toBeLessThanOrEqual(Math.ceil(APP_PAIRING_MAX_MS / 60_000) + 2);
  });

  it("does not offer a declined code again when an offer of it comes back after the decline", async () => {
    // the second offer is still on its way when the person says no in the app; it comes back only afterwards
    const w = world({ app: "running", holdFrom: 1 });
    const host = new PairHost(w.input);
    const off = host.watch(() => undefined);
    await host.auto();
    await until(host, () => w.looked() >= 2);
    w.setPoll("declined");
    await until(host, (s) => s.phase === "pairing" && s.ended?.code === "declined");
    const asked = w.looked();
    w.release();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(w.looked()).toBe(asked);
    off();
    host.cancel();
  });
});

describe("the session key while a pairing is under way", () => {
  /** A shelf whose `put` waits until released: the pairing stands at the step where it is making its own key. */
  function shelf() {
    const deleted: number[] = [];
    let release: () => void = () => undefined;
    const stored = new Promise<void>((resolve) => {
      release = resolve;
    });
    let puts = 0;
    const kept: KeyShelf = {
      get: async () => undefined,
      put: async () => {
        puts += 1;
        await stored;
      },
      delete: async () => void deleted.push(puts),
    };
    return { kept, deleted, puts: () => puts, release: () => release() };
  }

  it("goes when the link is forgotten while the pairing shows its code: the key kept then is the old link's", async () => {
    const keys = shelf();
    const w = world({ app: "none", shelf: keys.kept });
    const host = new PairHost(w.input);
    host.look();
    await until(host, (s) => s.phase === "pairing" && s.code !== undefined);
    await host.dropKey();
    expect(keys.deleted).toEqual([0]);
    host.cancel();
  });

  it("is kept once the pairing has made its own, so a popup opened as the worker starts does not lose it to the forgetting of another build's link", async () => {
    const keys = shelf();
    const w = world({ app: "none", shelf: keys.kept, poll: "answered" });
    const host = new PairHost(w.input);
    host.look();
    await until(host, (s) => s.phase === "pairing" && s.step === "waiting");
    await until(host, () => keys.puts() === 1);
    await host.dropKey();
    expect(keys.deleted).toEqual([]);
    host.cancel();
    keys.release();
  });
});

describe("a pairing that keeps its login", () => {
  it("says it is keeping one before it writes the link, so a forgetting that read the link before cannot take it", async () => {
    let key: KeptPair | undefined;
    const shelf: KeyShelf = {
      get: async () => key,
      put: async (pair) => {
        key = pair;
      },
      delete: async () => {
        key = undefined;
      },
    };
    let keepsAtWrite: number | undefined;
    let host: PairHost | undefined;
    const w = world({
      app: "none",
      poll: "answered",
      shelf,
      beforeSet: (items) => {
        if (items.link !== undefined) {
          keepsAtWrite = host?.keeps();
        }
      },
    });
    host = new PairHost(w.input);
    expect(host.keeps()).toBe(0);
    host.look();
    await until(host, (s) => s.phase === "paired");
    expect(keepsAtWrite).toBe(1);
    expect(host.keeps()).toBe(1);
    expect(w.kept.get("link")).toMatchObject({ edge: endpointsFor({ env: "local" }, "web").connectUrl, hostId: expect.any(String) });
    expect(key).toBeDefined();
  });
});
