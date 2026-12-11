// The extension's pairing pieces that need no Chrome: the words the popup says, what the popup may ask, the frames the edge and the extension
// exchange, and what counts as a link.

import type { SyloCrypto } from "@sylo/crypto";
import { DEV_EDGE_CONNECT } from "@sylo/protocol/deployments-dev";
import { describe, expect, it, vi } from "vitest";
import { endpointsFor } from "../../app/src/core/config/endpoints.ts";
import type { BrowserLogin } from "../../app/src/core/pairing/browser-join.ts";
import { forgetLink, isLink, type Link, type LinkStore, readStoredLink } from "../src/link.ts";
import { type BuildChoice, ownAddresses, pairBuild } from "../src/pair-build.ts";
import { cleanName, keptLink, NOT_CONNECTED_LINE, PairHost, type PopupState, syloOf } from "../src/pair-host.ts";
import { readAsk } from "../src/pair-port.ts";
import { admitFrame, readWelcome } from "../src/pair-prove.ts";
import { platformName, TAGLINE, viewOf } from "../src/popup-model.ts";

const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);

describe("the name this computer has when no app names it", () => {
  it("is the platform's own word, and Computer for one it does not know", () => {
    expect(["mac", "win", "linux", "cros", "android"].map(platformName)).toEqual(["Mac", "Windows", "Linux", "ChromeOS", "Computer"]);
  });

  it("is cleaned as the grant holds it: one line, no control characters, at most 64 characters", () => {
    expect(cleanName("  Work\u0000 \n Mac  ")).toBe("Work Mac");
    expect([...cleanName("x".repeat(100))]).toHaveLength(64);
    expect(cleanName(" \n ")).toBe("");
  });

  it("holds none of the invisible formatting that reorders the text around it", () => {
    expect(cleanName(["Work", "\u202E", " Mac", "\u2066", "\u200F"].join(""))).toBe("Work Mac");
  });
});

describe("a popup opened on a worker that has not read its link yet", () => {
  const staging = endpointsFor({ env: "staging" }, "web");
  const kept = (edge: string) => ({ edge, token: "token", hostId: "host", grant: "grant", label: "Bison", exp: NOW + 3650 * 86_400_000 });

  it("shows the kept link as paired and starts no pairing: a paired Chrome is never asked to approve on the phone again", async () => {
    const link = kept(staging.connectUrl);
    let cores = 0;
    const host = new PairHost({
      build: { endpoints: staging, linkHost: undefined },
      own: async () => ownAddresses(staging),
      store: { get: async (keys) => (keys.includes("link") ? { link } : {}), set: async () => undefined, remove: async () => undefined },
      crypto: async () => {
        cores += 1;
        return {} as SyloCrypto;
      },
      linked: () => undefined,
      platform: async () => "Mac",
    });
    // The popup's port comes first, before the runner adopts the link.
    host.look();
    await vi.waitFor(() => expect(host.state().phase).toBe("paired"));
    expect(host.state()).toMatchObject({ phase: "paired", label: "Bison" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.state().phase).toBe("paired");
    expect(cores).toBe(0);
  });

  it("does not show another build's link as paired: the popup of a build updated in place over another environment's pairs anew", async () => {
    const link = kept(endpointsFor({ env: "production" }, "web").connectUrl);
    let cores = 0;
    const host = new PairHost({
      build: { endpoints: staging, linkHost: undefined },
      own: async () => ownAddresses(staging),
      store: { get: async (keys) => (keys.includes("link") ? { link } : {}), set: async () => undefined, remove: async () => undefined },
      crypto: async () => {
        cores += 1;
        throw new Error("no core here");
      },
      linked: () => undefined,
      platform: async () => "Mac",
    });
    host.look();
    await vi.waitFor(() => expect(cores).toBe(1));
    expect(host.state().phase).not.toBe("paired");
    host.cancel();
  });

  it("starts nothing while the kept link can't be read", async () => {
    let cores = 0;
    const host = new PairHost({
      build: { endpoints: staging, linkHost: undefined },
      own: async () => ownAddresses(staging),
      store: { get: async () => Promise.reject(new Error("busy")), set: async () => undefined, remove: async () => undefined },
      crypto: async () => {
        cores += 1;
        return {} as SyloCrypto;
      },
      linked: () => undefined,
      platform: async () => "Mac",
    });
    host.look();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(host.state()).toEqual({ phase: "idle" });
    expect(cores).toBe(0);
  });
});

describe("what the popup says", () => {
  it("says what it is while the pairing starts by itself, with nothing to fill in, and tells why when a pairing ended", () => {
    expect(viewOf({ phase: "idle" }, NOW)).toMatchObject({ kind: "starting", title: "Connecting…", body: "Let your Sylo control your browser." });
    expect(viewOf({ phase: "idle", ended: { line: "Declined on the phone." } } as PopupState, NOW)).toMatchObject({
      kind: "ended",
      body: "Declined on the phone.",
    });
  });

  it("says in words that the Sylo app on this computer is for another Sylo, and shows the phone's code only when asked", () => {
    const showing: PopupState = { phase: "pairing", step: "showing", label: "Bison", code: "K7MPQ-9WX4J", expires: NOW + 59_400, host: "elsewhere" };
    const view = viewOf(showing, NOW);
    expect(view).toMatchObject({ kind: "elsewhere", title: "This Mac has a different Sylo", phone: { button: "Use my phone" } });
    expect(view.body).toBe(
      "The Sylo app here connects to a different Sylo than this Chrome extension does, so it can't approve this one. Install the matching Sylo app, or use your phone.",
    );
    // No QR, no code: nothing a phone could scan is on the view until the person chooses the phone.
    expect(view.code).toBeUndefined();
    expect(view.link).toBeUndefined();
    expect(viewOf(showing, NOW, { phone: true })).toMatchObject({ kind: "code", title: "Approve on your phone", code: "K7MPQ-9WX4J" });
    // The words follow the house's: never an agent, assistant, bot or worker, and no dash for a pause.
    for (const line of [view.title, view.body, view.phone?.button ?? ""]) {
      expect(line).not.toMatch(/agent|assistant|\bbot\b|worker|\u2014|\u2013/i);
    }
  });

  it("asks to be approved in the Sylo app when the app has the code, and shows the QR and the code when it does not", () => {
    const showing: PopupState = { phase: "pairing", step: "showing", label: "Bison", code: "K7MPQ-9WX4J", expires: NOW + 59_400 };
    expect(viewOf({ ...showing, app: true }, NOW)).toMatchObject({
      kind: "waiting",
      title: "Approve it in Sylo on this computer",
      body: "Sylo asks if Chrome on Bison may use your Sylo.",
    });
    // the approval may not be in front of the person: the code is one press away, and is typed in the app
    expect(viewOf({ ...showing, app: true }, NOW).phone).toEqual({ button: "Show the code instead" });
    expect(viewOf({ ...showing, app: true }, NOW, { phone: true })).toMatchObject({ kind: "code", title: "Type this code in Sylo", code: "K7MPQ-9WX4J" });
    const qr = viewOf(showing, NOW);
    expect(qr).toMatchObject({ kind: "code", title: "Approve on your phone", code: "K7MPQ-9WX4J", secondsLeft: 60 });
    expect(qr.body).toBe("Scan this with your phone's camera, then approve.");
    expect(qr.also).toBe("Or in Sylo on a device you're signed in on: Settings, Devices, Add a device, then type this code.");
    // A Sylo app that is on this computer but not open: said, with the phone's code still there.
    const closed = viewOf({ ...showing, host: "closed" }, NOW);
    expect(closed).toMatchObject({ kind: "code", title: "Open Sylo to approve", code: "K7MPQ-9WX4J" });
    expect(closed.body).toBe("Open Sylo on this Mac and approve there. Or scan this with your phone's camera, then approve.");
    expect(viewOf({ phase: "pairing", step: "waiting", label: "Bison" }, NOW)).toMatchObject({
      kind: "waiting",
      title: "Approve it in Sylo",
      body: "Your Sylo is asking you to approve this Chrome.",
    });
    expect(viewOf({ phase: "pairing", step: "waiting", label: "Bison", app: true }, NOW)).toMatchObject({
      kind: "waiting",
      title: "Approve it in Sylo on this computer",
      body: "Sylo asks if Chrome on Bison may use your Sylo.",
    });
  });

  it("says Connected to your Sylo, without a computer's name that a rename may have made stale, with how the link stands, a Disconnect and no date", () => {
    const view = viewOf({ phase: "paired", label: "Bison", exp: NOW + 604_800_000, connection: "online" }, NOW);
    expect(view).toMatchObject({ kind: "connected", title: "Connected to your Sylo", isOnline: true, standing: "Online" });
    // One press does it: there is no question first, an Undo follows.
    expect(view.disconnect).toEqual({ button: "Disconnect" });
    expect(viewOf({ phase: "paired", label: "Bison", exp: NOW + 1, connection: "offline" }, NOW)).toMatchObject({
      isOnline: false,
      standing: "Offline",
    });
    // Nothing of the connected view says when the link ends, names a site list, or links to one: the link stays until the person disconnects it.
    const said = JSON.stringify(viewOf({ phase: "paired", label: "Bison", exp: NOW + 1, connection: "online" }, NOW));
    expect(said).not.toMatch(/allowed until|until|sites|allow|expire/i);
    expect(view).not.toHaveProperty("until");
  });

  it("says a web login is watching, and until when, only while it is, so the person can see it", () => {
    const base = { phase: "paired", label: "Bison", exp: NOW + 604_800_000, connection: "online" } as const;
    const zone = { timeZone: "UTC" };
    expect(viewOf({ ...base, watchedUntil: NOW + 3_600_000 }, NOW, zone)).toMatchObject({ watching: "Watched from a web login, until 1:00 PM." });
    expect(viewOf(base, NOW, zone)).not.toHaveProperty("watching");
    expect(viewOf({ ...base, watchedUntil: NOW }, NOW, zone)).not.toHaveProperty("watching");
  });

  it("says Disconnected with an Undo for the few seconds after Disconnect, and the plain connected view once they pass", () => {
    const state = { phase: "paired", label: "Bison", exp: NOW + 604_800_000, connection: "ended", undoUntil: NOW + 10_000 } as const;
    expect(viewOf(state, NOW)).toMatchObject({
      kind: "connected",
      title: "Disconnected",
      isOnline: false,
      undo: { button: "Undo" },
      hint: "Undo is there for a few seconds.",
    });
    // The headline is not said a second time as a status line.
    expect(viewOf(state, NOW).standing).toBeUndefined();
    expect(viewOf(state, NOW).disconnect).toBeUndefined();
    expect(viewOf(state, NOW + 10_000).undo).toBeUndefined();
  });

  it("says Disconnecting, with no button, while the edge is yet to hear a Disconnect whose time to undo has passed", () => {
    const state = { phase: "paired", label: "Bison", exp: NOW + 604_800_000, connection: "ended", undoUntil: NOW - 1, leaving: true } as const;
    const view = viewOf(state, NOW);
    expect(view).toMatchObject({ kind: "connected", title: "Disconnecting…", isOnline: false, hint: "This finishes as soon as Chrome can reach Sylo." });
    expect(view.standing).toBeUndefined();
    // It is also said while the computer is online and the edge is being told, so it never claims the computer is offline.
    expect(JSON.stringify(view)).not.toMatch(/offline|back online/i);
    expect(view.disconnect).toBeUndefined();
    expect(view.undo).toBeUndefined();
    expect(JSON.stringify(view)).not.toMatch(/\b(agent|assistant|bot)s?\b|\u2014/i);
  });

  it("says Not connected, with the way to connect again, once the link is gone", () => {
    expect(viewOf({ phase: "idle", ended: { code: "signed_out", line: NOT_CONNECTED_LINE } }, NOW)).toEqual({
      kind: "ended",
      title: "Not connected",
      body: "This Chrome is no longer connected to your Sylo.",
      again: "Connect again",
    });
    expect(viewOf({ phase: "pairing", step: "ended", label: "Bison", ended: { code: "x", line: "That didn't work." } }, NOW)).toMatchObject({
      kind: "ended",
      body: "That didn't work.",
    });
  });

  it("never says agent, assistant or bot", () => {
    const words = [
      TAGLINE,
      ...[
        viewOf({ phase: "idle" }, NOW),
        viewOf({ phase: "pairing", step: "showing", label: "Bison", code: "K7MPQ-9WX4J", expires: NOW + 1 }, NOW),
        viewOf({ phase: "pairing", step: "showing", label: "Bison", app: true }, NOW),
        viewOf({ phase: "paired", label: "Bison", exp: NOW + 1, connection: "online" }, NOW),
        viewOf({ phase: "idle", ended: { code: "signed_out", line: NOT_CONNECTED_LINE } }, NOW),
        viewOf({ phase: "paired", label: "Bison", exp: NOW + 1, connection: "ended", undoUntil: NOW + 10_000 }, NOW),
        viewOf({ phase: "paired", label: "Bison", exp: NOW + 1, connection: "ended", leaving: true }, NOW),
      ].flatMap((view) => [
        view.title,
        view.body,
        view.also ?? "",
        view.again ?? "",
        view.hint ?? "",
        ...Object.values(view.disconnect ?? {}),
        ...Object.values(view.undo ?? {}),
      ]),
    ].join(" ");
    expect(words).not.toMatch(/\b(agent|assistant|bot)s?\b/i);
  });
});

describe("what the popup may ask of the service worker", () => {
  it("is to try again, to disconnect or to undo that, and nothing else: it can no longer name the computer or start by a click", () => {
    expect(readAsk({ type: "retry", extra: 1 })).toEqual({ type: "retry" });
    expect(readAsk({ type: "disconnect", extra: 1 })).toEqual({ type: "disconnect" });
    expect(readAsk({ type: "undo", extra: 1 })).toEqual({ type: "undo" });
    for (const message of [
      { type: "start", name: "Work Mac" },
      { type: "cancel" },
      { type: "navigate", url: "https://example.com" },
      { type: "Disconnect" },
      { type: "allow", host: "example.com" },
    ]) {
      expect(readAsk(message)).toBeUndefined();
    }
    expect([null, "retry", 7, []].map(readAsk)).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe("the frames with the edge", () => {
  it("reads the welcome's activation key and challenge, and nothing that is not one", () => {
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG"}')).toEqual({
      activation: "QUJD",
      challenge: "REVG",
      machine: false,
      views: false,
      sync: false,
      calls: false,
      resumes: false,
      desired: false,
      moves: false,
    });
    // An edge that asks a call again by its id after the link was away says so with exactly `true`.
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG","calls":true}')?.calls).toBe(true);
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG","calls":"true"}')?.calls).toBe(false);
    // An edge that reads the windows an admission lists and the note that a view ended here says so with exactly `true`.
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG","sync":true}')?.sync).toBe(true);
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG","sync":"true"}')?.sync).toBe(false);
    // An edge that keeps the views of a link that dropped says so with exactly `true`, as it does for `machine`.
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG","views":true}')?.views).toBe(true);
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG","views":"true"}')?.views).toBe(false);
    // An edge that takes the page-moved note says so with exactly `true`.
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG","moves":true}')?.moves).toBe(true);
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG","moves":"true"}')?.moves).toBe(false);
    // An edge that reads a `machine` in the answer says so with exactly `true` (the client protocol, rule 825).
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG","machine":true}')?.machine).toBe(true);
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":"QUJD","challenge":"REVG","machine":"true"}')?.machine).toBe(false);
    expect(readWelcome('{"v":1,"type":"box_open"}')).toBeUndefined();
    expect(readWelcome('{"v":2,"type":"box_welcome","activation":"a","challenge":"b"}')).toBeUndefined();
    expect(readWelcome('{"v":1,"type":"box_welcome","activation":1,"challenge":"b"}')).toBeUndefined();
    expect(readWelcome("not json")).toBeUndefined();
  });

  it("answers with the grant, the proof and the start, and no secret", () => {
    const frame = JSON.parse(admitFrame({ hostId: "h", grant: "g", proof: "p", start: "s" }));
    expect(frame).toEqual({ v: 1, type: "box_admit", hostId: "h", grant: "g", proof: "p", start: "s" });
  });

  it("adds the machine only when it has one", () => {
    expect(JSON.parse(admitFrame({ hostId: "h", grant: "g", proof: "p", start: "s", machine: "m" }))).toEqual({
      v: 1,
      type: "box_admit",
      hostId: "h",
      grant: "g",
      proof: "p",
      start: "s",
      machine: "m",
    });
    expect(Object.keys(JSON.parse(admitFrame({ hostId: "h", grant: "g", proof: "p", start: "s", machine: undefined })))).not.toContain("machine");
  });

  it("lists the views it keeps only when asked to, so an edge that does not know the member never sees it", () => {
    expect(JSON.parse(admitFrame({ hostId: "h", grant: "g", proof: "p", start: "s", views: ["c1"] })).views).toEqual(["c1"]);
    expect(JSON.parse(admitFrame({ hostId: "h", grant: "g", proof: "p", start: "s", views: [] })).views).toEqual([]);
    expect(Object.keys(JSON.parse(admitFrame({ hostId: "h", grant: "g", proof: "p", start: "s" })))).not.toContain("views");
  });
});

describe("which Sylo the popup says it joined", () => {
  it("names the backend's host and a short tag of the account, and nothing when it is not known", () => {
    expect(syloOf({ edge: "wss://edge.example.com/connect", token: "t", hostId: "h", api: "https://api.example.com", user: "user-1234-xyz" })).toEqual({
      host: "api.example.com",
      tag: "user-123",
    });
    expect(syloOf({ edge: "wss://edge.example.com/connect", token: "t", hostId: "h" })).toEqual({ host: "edge.example.com" });
    const paired = { phase: "paired", label: "Work Mac", exp: NOW + 1, connection: "online", sylo: { host: "api.example.com", tag: "user-123" } } as const;
    expect(viewOf(paired, NOW, { technical: true }).joined).toBe("Joined to the Sylo at api.example.com, account user-123.");
    expect(viewOf({ phase: "paired", label: "Work Mac", exp: NOW + 1, connection: "online" }, NOW, { technical: true }).joined).toBeUndefined();
  });

  it("says nothing of the backend or the account to a customer: only a development build does", () => {
    const paired = { phase: "paired", label: "Work Mac", exp: NOW + 1, connection: "online", sylo: { host: "api.example.com", tag: "user-123" } } as const;
    expect(viewOf(paired, NOW).joined).toBeUndefined();
    expect(viewOf(paired, NOW, { technical: false }).joined).toBeUndefined();
    expect(JSON.stringify(viewOf(paired, NOW))).not.toMatch(/api\.example\.com|user-123/);
  });

  it("is forgotten with the pairing, and so are the sites the person allowed: the next pairing starts with none", async () => {
    const kept = new Map<string, unknown>([
      ["link", {}],
      ["pairing.head", "h"],
      ["pairing.account", "a"],
      ["sites", ["mail.example.com"]],
      ["other", 1],
    ]);
    await forgetLink({
      get: async () => ({}),
      set: async () => undefined,
      remove: async (keys) => {
        for (const key of keys) {
          kept.delete(key);
        }
      },
    });
    expect([...kept.keys()]).toEqual(["other"]);
  });
});

describe("a link", () => {
  const link = { edge: "wss://edge.example.com/connect", token: "t", hostId: "h", exp: NOW + 1 };

  it("names a host, an edge the bearer may be sent to (wss, or ws to this computer) and an end", () => {
    expect(isLink(link)).toBe(true);
    expect(isLink({ ...link, edge: "ws://127.0.0.1:8787/connect" })).toBe(true);
    expect(isLink({ ...link, edge: "ws://192.0.2.1/connect" })).toBe(false);
    expect(isLink({ ...link, edge: "https://edge.example.com/connect" })).toBe(false);
    expect(isLink({ ...link, token: "" })).toBe(false);
    expect(isLink({ ...link, exp: undefined })).toBe(false);
    expect(isLink({ ...link, exp: Number.NaN })).toBe(false);
    expect(isLink(undefined)).toBe(false);
  });
});

describe("a build that names no backend", () => {
  it("ends the pairing saying the build has nowhere to connect, not that the browser can't run it", async () => {
    const crypto = {
      createPairing: () => ({ pairing: { drop: () => undefined }, id: new Uint8Array(16), share: new Uint8Array(32) }),
    } as unknown as SyloCrypto;
    const endpoints = endpointsFor({ env: "staging" }, "web");
    const host = new PairHost({
      build: { endpoints, linkHost: undefined },
      own: async () => ownAddresses(endpoints),
      store: { get: async () => ({}), set: async () => undefined, remove: async () => undefined },
      crypto: async () => crypto,
      linked: () => undefined,
    });
    const ended = new Promise<PopupState>((resolve) =>
      host.subscribe(() => {
        const state = host.state();
        if (state.phase === "pairing" && state.ended !== undefined) {
          resolve(state);
        }
      }),
    );
    host.look();
    const state = await ended;
    host.cancel();
    expect(state.phase === "pairing" ? state.ended : undefined).toEqual({
      code: "no_backend",
      line: "This copy of Sylo wasn't built with an address to connect to, so it can't pair. Install a fresh copy.",
    });
  });
});

describe("the link a pairing keeps, read back by each kind of build", () => {
  // Each kind a build is made as: local, local with its own edge (the e2e harnesses'), staging with its backend, the dev environment's (a staging build
  // with the dev backend and edge), and production.
  const kinds: readonly (readonly [string, BuildChoice])[] = [
    ["local", { env: "local" }],
    ["local --edge", { env: "local", edgeUrl: "ws://127.0.0.1:20550/" }],
    ["staging --api", { env: "staging", apiUrl: "https://api.staging.example.com" }],
    ["the dev environment's", { env: "staging", apiUrl: "https://api.dev.example.com", edgeUrl: DEV_EDGE_CONNECT }],
    ["production", { env: "production" }],
  ];
  const hands = { head: "head", label: "Work Mac", edgeToken: "edge-token", edgeExpires: NOW + 300_000 };
  const login: BrowserLogin = { account: "account", grant: "grant", id: "grant-id", exp: NOW + 180 * 86_400_000, session: "session", user: "user-1234", hands };
  const storeOf = (value: unknown): LinkStore => ({
    get: async (keys) => (keys.includes("link") ? { link: value } : {}),
    set: async () => undefined,
    remove: async () => undefined,
  });
  const madeBy = (choice: BuildChoice): Link => keptLink(pairBuild(choice).endpoints, login, hands);

  it.each(kinds)("%s reads its own link back, with its own backend whatever the stored link names", async (_, choice) => {
    const { endpoints } = pairBuild(choice);
    const own = ownAddresses(endpoints);
    const link = madeBy(choice);
    expect(link.edge).toBe(endpoints.connectUrl);
    expect(await readStoredLink(storeOf(link), own)).toEqual(link);
    const read = await readStoredLink(storeOf({ ...link, api: "https://elsewhere.example.invalid" }), own);
    expect(read?.api).toBe(endpoints.apiOrigin);
    expect(read).toEqual(link);
  });

  it.each(kinds)("%s reads no other kind's link", async (name, choice) => {
    const own = ownAddresses(pairBuild(choice).endpoints);
    for (const [other, made] of kinds.filter(([each]) => each !== name)) {
      expect(await readStoredLink(storeOf(madeBy(made)), own), other).toBeUndefined();
    }
  });

  it("drops a stored backend a build has none of, rather than keep the stored one", async () => {
    const endpoints = endpointsFor({ env: "staging" }, "web");
    expect(endpoints.apiOrigin).toBeUndefined();
    const link = { edge: endpoints.connectUrl, token: "t", hostId: "h", exp: NOW + 1, api: "https://elsewhere.example.invalid", session: "s" };
    expect(await readStoredLink(storeOf(link), ownAddresses(endpoints))).not.toHaveProperty("api");
  });

  it("lists the build's own address first, so a link at an edge its link file also names renews at the build's backend", async () => {
    const { endpoints } = pairBuild({ env: "local" });
    const file = { edge: endpoints.connectUrl, api: "https://file.example.invalid" };
    const own = ownAddresses(endpoints, file);
    expect(own[0]).toEqual({ edge: endpoints.connectUrl, api: endpoints.apiOrigin });
    expect(await readStoredLink(storeOf(madeBy({ env: "local" })), own)).toMatchObject({ api: endpoints.apiOrigin });
  });

  it("reads a development build's link at its link file's edge with that file's backend, and the build's own with the build's", async () => {
    const { endpoints } = pairBuild({ env: "local" });
    const dev = { edge: "ws://127.0.0.1:20871/", api: "http://127.0.0.1:20872" };
    const own = ownAddresses(endpoints, dev);
    const renewed = { edge: dev.edge, token: "renewed", hostId: "dev-host", secret: "s", exp: NOW + 1, session: "s", api: "https://elsewhere.example.invalid" };
    expect(await readStoredLink(storeOf(renewed), own)).toMatchObject({ edge: dev.edge, api: dev.api });
    expect(await readStoredLink(storeOf(madeBy({ env: "local" })), own)).toMatchObject({ api: endpoints.apiOrigin });
    // A release build has no link file: the same link is another build's to it.
    expect(await readStoredLink(storeOf(renewed), ownAddresses(endpoints))).toBeUndefined();
  });
});
