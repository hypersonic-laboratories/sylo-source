// What the key page's service worker does with the browser's events (worker.ts wires it to the real global scope; the tests give it a fake).
//
// - install: ask for the first signed release, and install only if one is held afterwards. A service worker that holds no release would
//   have nothing to serve, so the install fails and the browser keeps no service worker: the page then runs from the network as on a first
//   load (trust on first use, which is all the design promises), and tries again at its next load. The same holds where WebCrypto has no
//   Ed25519, since nothing can be checked there. It never installs a service worker that passes requests through.
// - fetch: every request to this origin is answered by the keeper from the release held, or refused (keeper.ts). Only requests to other
//   origins are left to the browser, and the page's own policy (src/headers.ts) allows none that matter.

import type { Keeper } from "./keeper.ts";

/** The parts of an event the keeper's handlers use. */
export interface WaitEvent {
  waitUntil(promise: Promise<unknown>): void;
}
export interface FetchEvent extends WaitEvent {
  readonly request: Request;
  respondWith(response: Promise<Response>): void;
}
/** The parts of the service worker's global scope they use: the repository's TypeScript has the DOM's types, not a worker's. */
export interface Scope {
  readonly location: Location;
  skipWaiting(): Promise<void>;
  addEventListener(type: "install" | "activate", listener: (event: WaitEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchEvent) => void): void;
}

export function wire(scope: Scope, keeper: Keeper): void {
  scope.addEventListener("install", (event) => {
    event.waitUntil(
      (async () => {
        await keeper.update();
        if ((await keeper.current()) === undefined) {
          throw new Error("no signed release to serve: not installing");
        }
        await scope.skipWaiting();
      })(),
    );
  });

  scope.addEventListener("fetch", (event) => {
    const { request } = event;
    const url = new URL(request.url);
    if (url.origin !== scope.location.origin) {
      return;
    }
    event.respondWith(keeper.answer(request.method, url.pathname));
    if (request.method === "GET" && url.pathname === "/") {
      // The next load runs what this one finds, once it has been checked whole.
      event.waitUntil(keeper.update());
    }
  });
}
