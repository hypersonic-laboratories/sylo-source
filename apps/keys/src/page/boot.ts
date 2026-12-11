// The key page's script, as the build bundles it (build.mjs): start.ts, given this browser's globals and the build's origins and hash.

// The first import: the route schemas parse without the compiler the page's content policy forbids.
import "@sylo/protocol/jitless";
import { CHANNEL } from "./ceremony.ts";
import type { SocketLike } from "./connection.ts";
import { registerWorker, type WorkerGlobals } from "./register.ts";
import { ceremonyButton, DomSheet } from "./sheet.ts";
import { type Browser, type KeysBuild, start } from "./start.ts";
import { browserObserve } from "./visible.ts";

declare const __SYLO_KEYS__: KeysBuild;
declare const __SYLO_KEYS_CSS__: string;

// The page's styles, written into the script by the build: a constructed stylesheet, which the policy's `style-src 'self'` lets be (it allows no
// inline style element or attribute, and the release stays the four files it signs).
if (typeof __SYLO_KEYS_CSS__ === "string" && typeof CSSStyleSheet === "function" && "adoptedStyleSheets" in document) {
  const styles = new CSSStyleSheet();
  styles.replaceSync(__SYLO_KEYS_CSS__);
  document.adoptedStyleSheets = [styles];
}

/** The page's WebSocket as the connection uses it: its handlers set and called with no event but the message's. */
function socketOf(socket: WebSocket): SocketLike {
  return {
    get readyState() {
      return socket.readyState;
    },
    set onopen(handler: SocketLike["onopen"]) {
      socket.onopen = handler === null ? null : () => handler();
    },
    set onmessage(handler: SocketLike["onmessage"]) {
      socket.onmessage = handler === null ? null : (event) => handler({ data: event.data });
    },
    set onclose(handler: SocketLike["onclose"]) {
      socket.onclose = handler === null ? null : () => handler();
    },
    set onerror(handler: SocketLike["onerror"]) {
      socket.onerror = handler === null ? null : () => handler();
    },
    send: (text) => socket.send(text),
    close: (code, reason) => socket.close(code, reason),
  };
}

const platform = (navigator as { userAgentData?: { platform?: string } }).userAgentData?.platform ?? navigator.platform ?? "";

const browser: Browser = {
  origin: location.origin,
  top: window.parent === window,
  pathname: location.pathname,
  hash: location.hash,
  window: {
    parent: window.parent,
    addEventListener: (type, listener) => window.addEventListener(type, listener as unknown as EventListener),
    // Chrome fires `freeze` at the document, and it doesn't bubble.
    document: { addEventListener: (type, listener) => document.addEventListener(type, listener as unknown as EventListener) },
  },
  fetch: (input, init) => fetch(input, init),
  relayFetch: (url, init) => fetch(url, init),
  createSocket: (url, protocols) => socketOf(new WebSocket(url, [...protocols])),
  now: () => Date.now(),
  compile: (bytes) => WebAssembly.compile(bytes),
  indexed: indexedDB,
  credentials: {
    create: (options) => navigator.credentials.create({ publicKey: options }),
    get: (options) => navigator.credentials.get({ publicKey: options }),
  },
  random: (length) => crypto.getRandomValues(new Uint8Array(length)),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  observe: browserObserve(window),
  ancestors: "ancestorOrigins" in location ? Array.from(location.ancestorOrigins) : undefined,
  parentIsTop: window.parent === window.top,
  sheet: (gate) => new DomSheet(document, gate, platform),
  channel: () => new BroadcastChannel(CHANNEL),
  openWindow: (url) => window.open(url, "_blank", "popup,width=420,height=520"),
  platformAvailable: async () =>
    typeof PublicKeyCredential !== "undefined" && (await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable().catch(() => false)),
  ceremonyWindow: {
    button: (action) =>
      ceremonyButton(
        {
          document,
          hasFocus: () => document.hasFocus(),
          addEventListener: (type, listener) => window.addEventListener(type, listener),
          timers: { setTimeout: (run, ms) => setTimeout(run, ms) },
          now: () => performance.now(),
        },
        action,
        platform,
      ),
    close: () => window.close(),
  },
};

// The service worker is registered only where the page started, and only by a build that pins release keys.
if (start(__SYLO_KEYS__, browser) && __SYLO_KEYS__.serviceWorker) {
  registerWorker(globalThis as unknown as WorkerGlobals);
}
