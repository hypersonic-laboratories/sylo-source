// The key page's service worker, as the build bundles it to /sw.js (build.mjs), with the deployment and its pinned release keys written in. It
// serves the page and its files from the release it holds (keeper.ts, handlers.ts), and asks for a newer release at each load of the page; the
// next load runs it, once it has been checked whole.

import { type Scope, wire } from "./handlers.ts";
import { Keeper, type KeeperConfig } from "./keeper.ts";

declare const __SYLO_KEYS_SW__: KeeperConfig;

const scope = globalThis as unknown as Scope & {
  readonly caches: CacheStorage;
  readonly crypto: Crypto;
  fetch(input: RequestInfo, init?: RequestInit): Promise<Response>;
};

wire(scope, new Keeper({ fetch: (input, init) => scope.fetch(input, init), caches: scope.caches, subtle: scope.crypto.subtle }, __SYLO_KEYS_SW__));
