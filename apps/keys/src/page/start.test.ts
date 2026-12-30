// The page's script (start.ts) run whole against stand-ins for the browser: where it runs, that it fetches the crypto core's module only
// checked against the build's hash, and that the top-level page is only ever the ceremony window, given its nonce.

import { randomBytes } from "node:crypto";
import { loadKeyPageModule } from "@sylo/crypto/node";
import { PRODUCTION_HQ_ORIGIN, STAGING_APP_ORIGIN, STAGING_EDGE_ORIGIN, STAGING_KEY_PAGE, STAGING_PASSKEY_DOMAIN } from "@sylo/protocol/deployments";
import { describe, expect, it, vi } from "vitest";
import { Authenticator } from "./authenticator.fixture.ts";
import { CEREMONY_PATH, type ChannelLike } from "./ceremony.ts";
import { FakeSheet } from "./harness.fixture.ts";
import { FakeIdb } from "./indexeddb.fixture.ts";
import type { Answer } from "./protocol.ts";
import { FakeSocket } from "./socket.fixture.ts";
import { type Browser, type KeysBuild, start, underAppAlone } from "./start.ts";
import type { Observe, VisibilityGate } from "./visible.ts";

const BUILD: KeysBuild = {
  environment: "staging",
  keyPage: STAGING_KEY_PAGE,
  rpId: STAGING_PASSKEY_DOMAIN,
  app: STAGING_APP_ORIGIN,
  api: "https://api.staging.example",
  edge: STAGING_EDGE_ORIGIN,
  core: { path: "/core.0123456789abcdef.wasm", integrity: "sha384-pinnedByTheBuild" },
  serviceWorker: false,
};

interface More {
  origin?: string;
  top?: boolean;
  pathname?: string;
  hash?: string;
  cancel?: boolean;
  fetch?: Browser["fetch"];
  observe?: Observe;
  ancestors?: readonly string[] | undefined;
  parentIsTop?: boolean;
}

function setUp(more: More = {}) {
  let gate: VisibilityGate | undefined;
  const windowTarget = new EventTarget();
  const documentTarget = new EventTarget();
  const answers: { answer: Answer; origin: string }[] = [];
  const parent = { postMessage: (answer: Answer, origin: string) => answers.push({ answer, origin }) };
  const fetched = vi.fn(async (_input: string, _init: unknown) => new Response(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])));
  let channels = 0;
  const posted: unknown[] = [];
  const sockets: FakeSocket[] = [];
  const channel: ChannelLike = {
    postMessage: (message) => posted.push(message),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    close: () => undefined,
  };
  const authenticator = new Authenticator(more.cancel === true ? { cancel: true } : {});
  const browser: Browser = {
    origin: more.origin ?? BUILD.keyPage,
    top: more.top ?? false,
    pathname: more.pathname ?? "/",
    hash: more.hash ?? "",
    window: {
      parent,
      addEventListener: (type, listener) => windowTarget.addEventListener(type, listener as unknown as EventListener),
      document: { addEventListener: (type, listener) => documentTarget.addEventListener(type, listener as unknown as EventListener) },
    },
    fetch: more.fetch ?? fetched,
    compile: async () => loadKeyPageModule(),
    indexed: new FakeIdb().asFactory(),
    credentials: authenticator,
    random: (length) => new Uint8Array(randomBytes(length)),
    setTimeout: () => 1,
    clearTimeout: () => {},
    relayFetch: async () => new Response("no relay in this test", { status: 599 }),
    createSocket: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    now: () => Date.now(),
    observe: more.observe,
    // the app's own frame, the app the top-level page, unless a test says otherwise
    ancestors: "ancestors" in more ? more.ancestors : [BUILD.app],
    parentIsTop: more.parentIsTop ?? true,
    sheet: (given) => {
      gate = given;
      return new FakeSheet();
    },
    channel: () => {
      channels += 1;
      return channel;
    },
    openWindow: () => null,
    platformAvailable: async () => true,
    ceremonyWindow: { button: async () => undefined, close: () => undefined },
  };
  const ask = async (op: string) => {
    windowTarget.dispatchEvent(Object.assign(new Event("message"), { origin: BUILD.app, source: parent, data: { v: 1, id: `r${answers.length}`, op } }));
    await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
    return answers.splice(0).map((reply) => reply.answer)[0];
  };
  return { browser, fetched, answers, ask, windowTarget, documentTarget, posted, sockets, channels: () => channels, gate: () => gate };
}

/**
 * Whether anything is listening: a started page answers a message once its module has loaded, which takes as long as the machine takes, so
 * it is waited for (never a fixed pause that a loaded machine outruns). A page that did not start has registered no listener to wait on.
 */
async function listening(run: ReturnType<typeof setUp>, started: boolean): Promise<boolean> {
  run.windowTarget.dispatchEvent(
    Object.assign(new Event("message"), { origin: BUILD.app, source: run.browser.window.parent, data: { v: 1, id: "p", op: "status" } }),
  );
  if (started) {
    await vi.waitFor(() => expect(run.answers.length).toBeGreaterThan(0));
    return true;
  }
  // Nothing was started, so nothing can answer later: the message is dispatched synchronously and a turn of the event loop shows any reply.
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  return run.answers.length > 0;
}

describe("the key page's script", () => {
  it("runs only on the key page's own origin, inside a frame", async () => {
    for (const [name, more, started] of [
      ["the key page in the app's frame", {}, true],
      ["another origin", { origin: "https://evil.example" }, false],
      ["the app's origin", { origin: BUILD.app }, false],
      ["the key page loaded as the top-level page", { top: true }, false],
    ] as const) {
      const run = setUp(more);
      expect([name, start(BUILD, run.browser)]).toEqual([name, started]);
      expect([name, await listening(run, started)]).toEqual([name, started]);
    }
  });

  // An assertion made in a frame is taken only under the app's own top origin (crypto objects rule 249), so the frame runs a ceremony only directly
  // under the app; under the app inside HQ, or where the browser doesn't name the ancestors, the click goes to the page's own window.
  it("runs a ceremony in its frame only directly under the app, and in its own window under the app inside HQ or when it can't tell", async () => {
    // a browser that reports the button visible from the start: a trusted click 500 ms on may run in the frame wherever the frame is allowed to
    const observe: Observe = (_element, listener) => {
      listener({ time: 0, intersectionRatio: 1, isVisible: true });
      return () => undefined;
    };
    for (const [name, more, inFrame] of [
      ["directly under the app", {}, true],
      ["under the app inside HQ", { ancestors: [BUILD.app, PRODUCTION_HQ_ORIGIN], parentIsTop: false }, false],
      ["ancestors unknown", { ancestors: undefined }, false],
      ["ancestors unknown, under something else", { ancestors: undefined, parentIsTop: false }, false],
    ] as const) {
      const run = setUp({ ...more, observe });
      start(BUILD, run.browser);
      expect(await run.ask("status")).toMatchObject({ ok: true });
      const gate = run.gate();
      gate?.watch({});
      expect([name, gate?.supported, gate?.clickAllowed({ timeStamp: 600, isTrusted: true })]).toEqual([name, inFrame, inFrame]);
    }
  });

  it("is directly under the app only when its one ancestor is the app and the app is the top-level page", () => {
    const app = BUILD.app;
    expect(underAppAlone(BUILD, { ancestors: [app], parentIsTop: true })).toBe(true);
    for (const [name, ancestors, parentIsTop] of [
      ["the app inside HQ", [app, PRODUCTION_HQ_ORIGIN], false],
      ["HQ framing the page itself", [PRODUCTION_HQ_ORIGIN], true],
      ["an ancestor masked", ["null"], true],
      ["no ancestor named", [], true],
      ["unknown ancestors", undefined, true],
      ["the app's origin named, but its parent not the top", [app], false],
    ] as const) {
      expect([name, underAppAlone(BUILD, { ancestors, parentIsTop })]).toEqual([name, false]);
    }
  });

  it("fetches the crypto core's module checked against the build's hash, with no credentials and no redirect", async () => {
    const run = setUp();
    start(BUILD, run.browser);
    expect(await run.ask("status")).toMatchObject({ ok: true, result: { state: "empty" } });
    expect(run.fetched).toHaveBeenCalledTimes(1);
    expect(run.fetched.mock.calls[0]).toEqual([BUILD.core.path, { integrity: BUILD.core.integrity, credentials: "omit", redirect: "error" }]);
  });

  it("answers `damaged` when the module doesn't load: the fetch fails its hash, or answers with an error", async () => {
    for (const fetch of [
      async () => {
        throw new TypeError("Failed to find a valid digest in the 'integrity' attribute");
      },
      async () => new Response("no", { status: 404 }),
    ]) {
      const run = setUp({ fetch });
      start(BUILD, run.browser);
      expect(await run.ask("status")).toMatchObject({ ok: false, code: "damaged" });
    }
  });

  it("answers the join of a module without the web device's operations as `unsupported`, and the old register as a bad request", async () => {
    const run = setUp();
    start(BUILD, run.browser);
    expect(await run.ask("register")).toMatchObject({ ok: false, code: "bad_request" });
    expect(await run.ask("unlock")).toMatchObject({ ok: false, code: "not_registered" });
  });

  it("runs the top-level page only as the ceremony window, with a nonce in its address, and joins the channel there", () => {
    // biome-ignore lint/security/noSecrets: a test's nonce.
    const nonce = "0123456789abcdef0123456789abcdef";
    for (const [name, more, started] of [
      ["the ceremony window", { top: true, pathname: CEREMONY_PATH, hash: `#${nonce}` }, true],
      ["the ceremony path with no nonce", { top: true, pathname: CEREMONY_PATH, hash: "" }, false],
      ["a short nonce", { top: true, pathname: CEREMONY_PATH, hash: "#abc" }, false],
      ["the root path at the top level", { top: true, pathname: "/", hash: `#${nonce}` }, false],
      ["another origin's ceremony path", { top: true, origin: BUILD.app, pathname: CEREMONY_PATH, hash: `#${nonce}` }, false],
    ] as const) {
      const run = setUp(more);
      expect([name, start(BUILD, run.browser)]).toEqual([name, started]);
      expect([name, run.channels() > 0]).toEqual([name, started]);
    }
  });
});
