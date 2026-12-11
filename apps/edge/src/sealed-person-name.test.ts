// The person's name as the sealed store holds it to read their notes by (`SealedProfile.personNameNow`), in workerd: a note kept of them by name is
// marked theirs under the name the profile holds, a rename reads the notes again, a profile that will not open reads as no name, and no name
// is held once the keys are gone or a history is read back.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { SealedStore, SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const person = new TestPerson();
const AT = 1_700_000_000_000;

function anyStorage(): DurableObjectStub<import("./sylo.ts").Sylo> {
  return syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
}

function bytes(text: string): Uint8Array {
  const decoded = decodeBase64url(text);
  if (decoded === undefined) {
    throw new Error("not base64url");
  }
  return decoded;
}

async function open(storage: DurableObjectStorage): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey);
  const opened = await keys.openSession(bytes(frame.intent), bytes(frame.sealedKeys), async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

/** What the store holds of a note for the page gate: whether it is all the person's. */
function ofPerson(store: SealedStore, id: number): boolean {
  const live = (store.notes as unknown as { live(id: number): { readonly ofPerson?: true } | undefined }).live(id);
  return live?.ofPerson === true;
}

/** Whether the store holds anything read of its notes, the expressions made for the person's name among it. */
function holds(store: SealedStore): boolean {
  return (store.notes as unknown as { holds(): boolean }).holds();
}

const profile = (personName?: string) => ({ name: "Sylo", character: "calm", ...(personName === undefined ? {} : { personName }), at: AT });

describe("the name the sealed store reads the person's notes by", () => {
  it("marks a fact said of the person by name theirs, and reads the notes again when the name changes", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.profile.set(profile("Mira"));
      const note = await store.notes.add("Mira lives in Porto.", AT, { outside: false, by: "sylo" });
      expect(ofPerson(store, note.id)).toBe(true);
      // a rename: the note is no longer said of them by the name they go by, and reads as somebody's else
      await store.profile.set(profile("Maya"));
      expect(ofPerson(store, note.id)).toBe(false);
      await store.profile.set(profile("Mira"));
      expect(ofPerson(store, note.id)).toBe(true);
    });
  });

  it("does not read a name shared with somebody else the note is about as the person", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.profile.set(profile("Mira"));
      const note = await store.notes.add("Mira Souza lives in Lisbon.", AT, { outside: false, by: "sylo", about: [{ name: "Mira Souza", kind: "person" }] });
      expect(ofPerson(store, note.id)).toBe(false);
    });
  });

  it("reads a profile that will not open as no name, once, and reads the notes by the name a later write gives", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.profile.set(profile("Mira"));
      const note = await store.notes.add("Mira lives in Porto.", AT, { outside: false, by: "sylo" });
      expect(ofPerson(store, note.id)).toBe(true);
      // the profile's sealed words damaged, and everything held dropped as a history read back drops it
      state.storage.sql.exec("UPDATE profile SET sealed = zeroblob(length(sealed)) WHERE id = 1");
      (store.profile as unknown as { forget(): void }).forget();
      (store.notes as unknown as { forget(): void }).forget();
      // no throw: the notes read as no name's, and the profile is not opened again for each of them
      expect(ofPerson(store, note.id)).toBe(false);
      expect(ofPerson(store, note.id)).toBe(false);
      // a written profile is read again: the notes follow the name it holds
      await store.profile.set(profile("Mira"));
      expect(ofPerson(store, note.id)).toBe(true);
    });
  });

  it("holds nothing of the name once the keys are gone: its expressions go with them, and a locked store says so", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const keys = await open(state.storage);
      const store = new SealedStore(state.storage, keys);
      await store.profile.set(profile("Mira"));
      const note = await store.notes.add("Mira lives in Porto.", AT, { outside: false, by: "sylo" });
      expect(ofPerson(store, note.id)).toBe(true);
      expect(holds(store)).toBe(true);
      keys.dropKeys();
      // the keys changing is what drops them, before any read finds the store locked
      expect(holds(store)).toBe(false);
      expect(() => ofPerson(store, note.id)).toThrow(SealedStoreLocked);
    });
  });

  it("holds nothing of the name once a history is read back over the store", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.profile.set(profile("Mira"));
      const note = await store.notes.add("Mira lives in Porto.", AT, { outside: false, by: "sylo" });
      expect(ofPerson(store, note.id)).toBe(true);
      (store.notes as unknown as { forget(): void }).forget();
      expect(holds(store)).toBe(false);
    });
  });

  it("keeps nothing of one store's name for the next in the isolate: a store that is left as it is leaves no expression behind to read by", async () => {
    // a Durable Object cannot reach another's storage, so the stores are made one after the other, the first never forgotten or locked
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      await store.profile.set(profile("Mira"));
      const note = await store.notes.add("Mira lives in Porto.", AT, { outside: false, by: "sylo" });
      expect(ofPerson(store, note.id)).toBe(true);
      expect(holds(store)).toBe(true);
    });
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const store = new SealedStore(state.storage, await open(state.storage));
      // a new store holds nothing, and the same words are another person's under another name
      expect(holds(store)).toBe(false);
      await store.profile.set(profile("Maya"));
      const note = await store.notes.add("Mira lives in Porto.", AT, { outside: false, by: "sylo" });
      expect(ofPerson(store, note.id)).toBe(false);
      await store.profile.set(profile("Mira"));
      expect(ofPerson(store, note.id)).toBe(true);
    });
  });
});
