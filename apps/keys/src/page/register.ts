// How the key page registers its service worker (src/sw/), apart from boot.ts so a test can give it a fake browser.

/** The one Trusted Types policy the page's CSP allows (src/headers.ts): it makes a script URL of `/sw.js` and of nothing else. */
// biome-ignore-start lint/style/useNamingConvention: the Trusted Types API's own names.
export interface TrustedTypesApi {
  createPolicy(name: string, rules: { createScriptURL(url: string): string }): { createScriptURL(url: string): unknown };
}
// biome-ignore-end lint/style/useNamingConvention: the Trusted Types API's own names.

/** What registration uses of the page's global scope. */
export interface WorkerGlobals {
  readonly trustedTypes?: TrustedTypesApi | undefined;
  readonly navigator: {
    readonly serviceWorker?: { register(url: string, options: { scope: string; updateViaCache: "none" }): Promise<unknown> } | undefined;
  };
}

/** Registers the service worker, which serves the page from a signed release from the next load on. A browser that refuses it (a private
 * window, storage that is blocked) runs the page from the network, as on a first load. */
export function registerWorker(globals: WorkerGlobals): void {
  const policy = globals.trustedTypes?.createPolicy("keys-sw", {
    // biome-ignore lint/style/useNamingConvention: the Trusted Types API's own name.
    createScriptURL: (asked) => {
      if (asked !== "/sw.js") {
        throw new TypeError("the key page registers /sw.js alone");
      }
      return asked;
    },
  });
  const url = policy === undefined ? "/sw.js" : policy.createScriptURL("/sw.js");
  globals.navigator.serviceWorker?.register(url as string, { scope: "/", updateViaCache: "none" }).catch(() => undefined);
}
