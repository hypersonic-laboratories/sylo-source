// The key page's script, as boot.ts runs it: it loads the crypto core's module, checked against the hash the build wrote into this script,
// opens the origin's own storage, and answers the app (frame.ts). The page it runs in names this script with its own hash (SRI), so the page's
// HTML pins the script and the script pins the module.
//
// It runs only on the key page's origin: in the app's frame, and, at `/ceremony`, as the top-level window that runs one passkey ceremony the
// frame asked for (ceremony.ts). Anywhere else it does nothing. Messages that come while the module loads wait for it: they are answered once
// it has, or `damaged` if it never does. It takes the browser's globals as arguments, so a test runs it whole.

import { SyloCrypto } from "@sylo/crypto";
import { socketOrigin } from "../headers.ts";
import { CEREMONY_PATH, Ceremonies, type ChannelLike, serveCeremony, type WindowLike, type Words } from "./ceremony.ts";
import type { SocketLike } from "./connection.ts";
import { realCore } from "./core.ts";
import { startFilling } from "./filling.ts";
import { type AppLink, type FrameWindow, listen } from "./frame.ts";
import { KeyPage } from "./key-page.ts";
import type { Bytes, Passkeys } from "./passkey.ts";
import { httpRelay } from "./relay.ts";
import type { Sheet } from "./sheet.ts";
import { indexedStore } from "./store.ts";
import { type Observe, VisibilityGate } from "./visible.ts";

/** What the build writes in: the deployment's environment and origins, and where the crypto core's module is with its hash. */
export interface KeysBuild {
  readonly environment: "production" | "staging" | "preview" | "local";
  /** The environment the crypto core serves where it differs from the build's: a personal dev environment runs as staging. */
  readonly coreEnvironment?: "staging";
  readonly keyPage: string;
  readonly rpId: string;
  readonly app: string;
  /** The backend's and the edge's origins, which the page's content policy lets it fetch. */
  readonly api: string;
  readonly edge: string;
  readonly core: { readonly path: string; readonly integrity: string };
  /** Whether the build pins release keys, and so has a service worker (src/sw/). */
  readonly serviceWorker: boolean;
}

/** The browser, as far as the page uses it. */
export interface Browser {
  readonly origin: string;
  /** Whether the page is the top-level one: only the ceremony window is meant to be. */
  readonly top: boolean;
  /** The top-level page's path. */
  readonly pathname: string;
  /** The top-level page's fragment: the ceremony window's nonce. */
  readonly hash: string;
  readonly window: FrameWindow;
  readonly fetch: (input: string, init: { integrity: string; credentials: "omit"; redirect: "error" }) => Promise<Response>;
  /** The page's fetch for the backend and the edge. */
  readonly relayFetch: (url: string, init: RequestInit) => Promise<Response>;
  /** A WebSocket to the edge, with the subprotocols its bearer rides in. */
  readonly createSocket: (url: string, protocols: readonly string[]) => SocketLike;
  readonly now: () => number;
  readonly compile: (bytes: ArrayBuffer) => Promise<WebAssembly.Module>;
  readonly indexed: IDBFactory;
  readonly credentials: {
    create(options: PublicKeyCredentialCreationOptions): Promise<unknown>;
    get(options: PublicKeyCredentialRequestOptions): Promise<unknown>;
  };
  readonly random: (length: number) => Bytes;
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
  /** IntersectionObserver version 2, where the browser has it. */
  readonly observe: Observe | undefined;
  /** The frame's ancestors' origins, nearest first (`location.ancestorOrigins`), or undefined where the browser doesn't say (Firefox). */
  readonly ancestors: readonly string[] | undefined;
  /** Whether the frame's parent is the top-level page. */
  readonly parentIsTop: boolean;
  /** The sheet the frame shows, given the gate that watches its buttons. */
  readonly sheet: (gate: VisibilityGate) => Sheet;
  readonly channel: () => ChannelLike;
  readonly openWindow: (url: string) => WindowLike | null;
  readonly platformAvailable: () => Promise<boolean>;
  /** The ceremony window: shows the action's button, resolving on its click, and closes the window. */
  readonly ceremonyWindow: {
    readonly button: (action: { readonly words: Words; readonly kind: "create" | "get" }) => Promise<void>;
    readonly close: () => void;
  };
}

/**
 * Whether the frame is the app's own, with the app as the top-level page: only then is an assertion made in it one a verifier takes (crypto objects rule
 * 249 takes a framed one only under the app's top origin), so only then may a ceremony run in the frame. Under the app inside HQ, or wherever the browser
 * doesn't say who its ancestors are, every ceremony runs in the page's own window, as where the browser can't report the frame visible (rule 147).
 */
export function underAppAlone(keys: Pick<KeysBuild, "app">, browser: Pick<Browser, "ancestors" | "parentIsTop">): boolean {
  return browser.parentIsTop && browser.ancestors !== undefined && browser.ancestors.length === 1 && browser.ancestors[0] === keys.app;
}

/** The page, once the module has loaded and matched its hash. */
async function load(
  keys: KeysBuild,
  browser: Browser,
  link: { readonly ask: (run: string) => Promise<boolean>; readonly forward: (wire: string) => void },
): Promise<KeyPage> {
  // A module that doesn't match the hash fails the fetch itself: no byte of it is compiled.
  const response = await browser.fetch(keys.core.path, { integrity: keys.core.integrity, credentials: "omit", redirect: "error" });
  if (!response.ok) {
    throw new Error(`the crypto core's module answered ${response.status}`);
  }
  const compiled = await browser.compile(await response.arrayBuffer());
  const crypto = SyloCrypto.instantiate(compiled, { environment: keys.coreEnvironment ?? keys.environment });
  const passkeys: Passkeys = { create: (options) => browser.credentials.create(options), get: (options) => browser.credentials.get(options) };
  const gate = new VisibilityGate(underAppAlone(keys, browser) ? browser.observe : undefined);
  const sheet = browser.sheet(gate);
  const timers = { setTimeout: (run: () => void, ms: number) => browser.setTimeout(run, ms), clearTimeout: (timer: unknown) => browser.clearTimeout(timer) };
  const ceremonies = new Ceremonies({
    passkeys,
    gate,
    openWindow: (nonce) => browser.openWindow(`${keys.keyPage}${CEREMONY_PATH}#${nonce}`),
    channel: browser.channel,
    random: browser.random,
    ...timers,
  });
  const store = indexedStore(browser.indexed);
  const page = new KeyPage({
    crypto,
    core: realCore(crypto),
    store,
    relay: httpRelay({ api: keys.api, edge: keys.edge, fetch: browser.relayFetch }),
    sheet,
    ceremonies,
    random: browser.random,
    rpId: keys.rpId,
    timers,
    environment: keys.environment,
    signed: keys.serviceWorker,
    platformAvailable: browser.platformAvailable,
  });
  // While unlocked the page answers sign-in requests by itself over its own edge connection (fill.ts); the lock takes it all away.
  startFilling(page, {
    crypto,
    api: keys.api,
    edge: socketOrigin(keys.edge),
    fetch: (url, init) => browser.relayFetch(url, init),
    createSocket: browser.createSocket,
    ask: link.ask,
    forward: link.forward,
    onRemoved: () => void page.removed(),
    onLocked: () => page.lock(),
    now: browser.now,
    ...timers,
  });
  // A retire an earlier sign-out left unsent goes now; it never holds the page up.
  void page.resendPending();
  return page;
}

/** Starts the key page in `browser` when it is the key page's origin in a frame (or its ceremony window at the top level), and does nothing
 * anywhere else. Whether it started. */
export function start(keys: KeysBuild, browser: Browser): boolean {
  if (browser.origin !== keys.keyPage) {
    return false;
  }
  if (browser.top) {
    if (browser.pathname !== CEREMONY_PATH) {
      return false;
    }
    const nonce = browser.hash.replace(/^#/, "");
    if (!/^[0-9a-f]{32}$/.test(nonce)) {
      return false;
    }
    void serveCeremony({
      nonce,
      channel: browser.channel(),
      passkeys: { create: (options) => browser.credentials.create(options), get: (options) => browser.credentials.get(options) },
      button: (action) => browser.ceremonyWindow.button(action),
      close: () => browser.ceremonyWindow.close(),
    });
    return true;
  }
  let link: AppLink | undefined;
  const page = load(keys, browser, { ask: (run) => link?.ask(run) ?? Promise.resolve(false), forward: (wire) => link?.relay(wire) });
  link = listen(browser.window, page, keys.app);
  return true;
}
