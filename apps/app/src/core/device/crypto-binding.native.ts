// The crypto core's native binding on a phone, loaded on first use. A `require`, not an `import()`: in a development build Metro serves an
// `import()` as a bundle of its own, fetched when it first runs, and fetching one while the app has lost Metro's live-reload socket (the
// person was away in their mail app reading their sign-in code) makes Expo reload the whole app (expo/src/async-require/hmr.ts,
// registerBundleEntryPoints). The first sign-in code of a new install loads the binding, so that reload threw the code away mid-check and
// put the person back on the code step (Oct 19: Metro's log has the binding's bundle, then the app's own bundle again 1.3 s later). A
// `require` keeps the binding in the app's bundle; it still runs only here, on first use, and throws where the binding isn't linked.
export type CryptoBinding = typeof import("@sylo/crypto-mobile");

/** The binding's module; rejects where it isn't linked. */
// biome-ignore lint/style/noCommonJs: a require is bundled with the app, where an import() is a bundle of its own in a development build.
export const loadCryptoBinding = async (): Promise<CryptoBinding> => require("@sylo/crypto-mobile") as CryptoBinding;
