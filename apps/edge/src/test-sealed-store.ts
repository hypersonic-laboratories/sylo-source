// What the sealed store's test files share: a Durable Object's storage, a person's keys on it, and a fresh sealed store for the store contract.

import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { SealedStore } from "./sealed-store.ts";
import type { WithStore } from "./store-contract.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import type { TestPerson } from "./test-backend.ts";

/** A Sylo object's storage to try a store on: named as an account's, so the object itself keeps no plaintext tables there. */
export function anyStorage(): DurableObjectStub<import("./sylo.ts").Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

export function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

/** Keys for `owner`'s account on `storage`, with a session's keys opened unless `locked`. */
export async function keysFor(owner: TestPerson, storage: DurableObjectStorage, locked = false): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", owner.account, storage);
  const heads = async () => owner.heads;
  if (locked) {
    await keys.loadChain(heads);
    return keys;
  }
  const frame = owner.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

/** The store contract's way to a fresh, empty sealed store with `person`'s keys. */
export function withSealedStore(person: TestPerson): WithStore {
  return (use) =>
    runInDurableObject(anyStorage(), async (_instance, state) =>
      use(
        Object.assign(new SealedStore(state.storage, await keysFor(person, state.storage)), {
          storage: state.storage,
          eraseUnseen: (thread: string, at: number) =>
            void state.storage.sql.exec("INSERT INTO erasures (seq, at, thread, record) VALUES (?, ?, ?, ?)", 900, at, thread, `e900-${thread}`),
        }),
      ),
    );
}
