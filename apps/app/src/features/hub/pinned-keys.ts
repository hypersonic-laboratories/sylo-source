/**
 * The keys this build trusts to sign a Hub head (hub spec, rule 6), written into the build and nothing else. The verifier (../apps-host/bundle.ts, `verifyHubSeed`) checks a
 * seed's head against these, and refuses a seed that names a key not listed here, so a seed that is fetched, or swapped in, cannot bring its own keys and certify itself: the trust
 * anchor is this source file, reviewed with the app, and not the seed's own text.
 *
 * The record, each list and each key are frozen as the module loads, so nothing that runs in the app can add a key to the pin, replace a list or change a key: a push, an
 * assignment or a `defineProperty` throws (pinned-keys.test.ts).
 *
 * `apps/hub/keys/<env>.json` is the publisher's copy of the same keys (what `pnpm bundle` writes into the seed); pinned-keys.test.ts fails when the two differ, so a key is rotated
 * by changing both in one reviewed change. Production's key was made on 2026-11-07 (apps/hub/SIGNING.md).
 */

export interface PinnedKey {
  readonly generation: number;
  /** The Ed25519 public key as 64 lowercase hex digits. */
  readonly publicKey: string;
}

const pin = (...keys: PinnedKey[]): readonly PinnedKey[] =>
  Object.freeze(keys.map((key) => Object.freeze({ generation: key.generation, publicKey: key.publicKey })));

export const PINNED_KEYS: Readonly<Record<"production" | "staging", readonly PinnedKey[]>> = Object.freeze({
  production: pin({ generation: 1, publicKey: "d160892d58d4b9e3f60e0a0be1c78beef77864054617daeaa5b251c40067c490" }),
  staging: pin({ generation: 1, publicKey: "b7aace9fd5f3353ccb0bfc04efbd5effcbf0aab033385f6bddb4402aa51a827d" }),
});
