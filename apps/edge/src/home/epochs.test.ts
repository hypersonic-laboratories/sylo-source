// The epochs a take-in turns (crypto objects spec, rules 290 to 292), in workerd with a real crypto core: what the home seals after the head
// that took it in, a backup's parts and records among it, goes to epochs no activation before the move held, so an edge that kept the secrets
// it was released then opens none of it; what moved in, sealed before, still opens at home under a session naming only the turned epochs,
// through the head's links; and a Sylo that never moved is as it was.
import { runInDurableObject } from "cloudflare:test";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it } from "vitest";
import { exportPackage, importPackage } from "../package.ts";
import type { RecordContext } from "../sealed-store.ts";
import type { Sylo } from "../sylo.ts";
import { SyloKeys } from "../sylo-keys.ts";
import { TestPerson } from "../test-backend.ts";
import { anyStub, Blobs, fill, homePerson, homeSigner, keysFor, makeEveryTable, packageKeys, restart } from "../test-package.ts";

const used: DurableObjectStub<Sylo>[] = [];

afterEach(async () => {
  for (const each of used.splice(0)) {
    await restart(each);
  }
});

function stub(): DurableObjectStub<Sylo> {
  const made = anyStub();
  used.push(made);
  return made;
}

/** What the cloud's object was released before the move: `conversation` and `core` at the epochs a take-in turns. */
const BEFORE = [
  { scope: "conversation", epoch: 1 },
  { scope: "core", epoch: 1 },
];

/** Keys over `storage` holding a session that names `scopes`, as a device signed one before the take-in (or after it, naming the turned ones). */
async function keysNaming(storage: DurableObjectStorage, person: TestPerson, scopes: readonly { scope: string; epoch: number }[]): Promise<SyloKeys> {
  const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
  const frame = person.session(keys.activationKey, { scopes });
  const opened = await keys.openSession(decodeBase64url(frame.intent) as Uint8Array, decodeBase64url(frame.sealedKeys) as Uint8Array, async () => person.heads);
  if (!opened.ok) {
    throw new Error(`the session was refused: ${opened.code}`);
  }
  return keys;
}

function note(id: string): RecordContext {
  return { use: "record", scope: "core", kind: "note", id, version: 1 };
}

/** A record of `core` the person's device seals now, to the epoch its chain makes current. */
function sealed(person: TestPerson, ctx: RecordContext, text: string): Uint8Array {
  const made = person.device.seal({ chain: person.chain, scope: ctx.scope, ctx: { ...ctx }, plaintext: new TextEncoder().encode(text), now: Date.now() });
  if (!made.ok) {
    throw new Error(made.code);
  }
  return made.envelope;
}

/** A filled storage at home, exported as the home device signs a backup, its blobs in `blobs`. */
async function homeBackup(person: TestPerson, blobs: Blobs): Promise<Uint8Array> {
  return runInDurableObject(stub(), async (_instance, state) => {
    const keys = await keysFor(state.storage, person);
    makeEveryTable(state.storage);
    fill(state.storage);
    const done = await exportPackage({
      storage: state.storage,
      keys: packageKeys(keys, person),
      signer: homeSigner(person),
      sink: blobs,
      purpose: "backup",
      now: () => Date.now(),
    });
    if (!done.ok) {
      throw new Error(`the export was refused: ${done.code}`);
    }
    return done.manifest;
  });
}

describe("after a take-in", () => {
  it("the head turns every Sylo scope but the vault and links each new epoch back", () => {
    const person = homePerson(new TestPerson(["connectors", "conversation", "core", "files", "vault"]));
    for (const scope of ["connectors", "conversation", "core", "files"]) {
      expect(person.chain.links()).toContainEqual({ scope, epoch: 1, to: 2 });
      expect(person.current(scope)).toEqual({ scope, epoch: 2 });
    }
    expect(person.chain.links().some((link) => link.scope === "vault")).toBe(false);
    expect(person.current("vault")).toEqual({ scope: "vault", epoch: 1 });
  });

  it("a backup the home makes opens with the turned core, and not with the secrets the cloud held before the move", async () => {
    const person = homePerson();
    const blobs = new Blobs();
    const manifest = await homeBackup(person, blobs);
    const refused = await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysNaming(state.storage, person, BEFORE);
      makeEveryTable(state.storage);
      return importPackage({ storage: state.storage, keys: packageKeys(keys, person), source: blobs, manifest, expected: { purpose: "backup" } });
    });
    expect(refused).toMatchObject({ ok: false, code: "wrong_recipient" });
    const taken = await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysFor(state.storage, person);
      makeEveryTable(state.storage);
      return importPackage({ storage: state.storage, keys: packageKeys(keys, person), source: blobs, manifest, expected: { purpose: "backup" } });
    });
    expect(taken).toMatchObject({ ok: true });
  });

  it("what moved in opens at home under a session naming only the turned epochs, and what the home writes doesn't open with the old ones", async () => {
    const person = new TestPerson();
    const before = sealed(person, note("n-1"), "written in the cloud");
    homePerson(person);
    const after = sealed(person, note("n-2"), "written at home");
    await runInDurableObject(stub(), async (_instance, state) => {
      const home = await keysNaming(state.storage, person, [person.current("conversation"), person.current("core")]);
      expect(new TextDecoder().decode(home.open(note("n-1"), before))).toBe("written in the cloud");
      expect(new TextDecoder().decode(home.open(note("n-2"), after))).toBe("written at home");
    });
    await runInDurableObject(stub(), async (_instance, state) => {
      const cloud = await keysNaming(state.storage, person, BEFORE);
      expect(new TextDecoder().decode(cloud.open(note("n-1"), before))).toBe("written in the cloud");
      expect(() => cloud.open(note("n-2"), after)).toThrow(/wrong_recipient/);
    });
  });
});

describe("a Sylo that never moved", () => {
  it("has no links, its epochs as they were, and its keys open what they always did", async () => {
    const person = new TestPerson();
    expect(person.chain.links()).toEqual([]);
    expect(person.current("core")).toEqual({ scope: "core", epoch: 1 });
    const record = sealed(person, note("n-3"), "in the cloud");
    await runInDurableObject(stub(), async (_instance, state) => {
      const keys = await keysNaming(state.storage, person, BEFORE);
      expect(new TextDecoder().decode(keys.open(note("n-3"), record))).toBe("in the cloud");
    });
  });
});
