// The crypto core's native binding, loaded on first use (crypto.native.ts). This file is what the tests and the type checker read: Node
// imports it, so a test's stand-in for the binding takes its place. A phone build takes crypto-binding.native.ts instead, which keeps the
// binding in the app's own bundle.
export type CryptoBinding = typeof import("@sylo/crypto-mobile");

/** The binding's module; rejects where it isn't linked. */
export const loadCryptoBinding = (): Promise<CryptoBinding> => import("@sylo/crypto-mobile");
