// Documents in Trash (capability `doc_trash`) at the documents' desk: a move to Trash and back, what your Sylo's own reads see, a device's delete that takes only
// what is in Trash, `sylo doc delete` going through Trash, and the 30 days kept with no key. The sealed store keeps the mark in the words, refilling the clear column.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { ArtifactDesk, DOC_TRASH_MS } from "./artifacts.ts";
import { Allowance } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStore } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { SyloKeys } from "./sylo-keys.ts";
import { TestPerson } from "./test-backend.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const SOCKET = {} as WebSocket;
const OLDER = {} as WebSocket;
const NOW = Date.UTC(2026, 11, 8, 12);

interface World {
  readonly desk: ArtifactDesk;
  readonly store: PlainStore;
  readonly sent: ServerFrame[];
  readonly told: ServerFrame[];
  readonly state: { now: number; keepsTrash: boolean; forgot: number; gone: string[]; wakes: number[] };
}

async function inWorld(use: (world: World) => Promise<void>): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`doc-trash-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const sent: ServerFrame[] = [];
    const told: ServerFrame[] = [];
    const held = { now: NOW, keepsTrash: true, forgot: 0, gone: [] as string[], wakes: [] as number[] };
    const desk = new ArtifactDesk({
      store: store.artifacts,
      now: () => held.now,
      ready: () => true,
      ops: new Allowance(100),
      broadcast: (frame) => void told.push(frame),
      sendTo: (_socket, frame) => void sent.push(frame),
      rekey: () => undefined,
      failed: (error) => {
        throw error;
      },
      gone: (id) => void held.gone.push(id),
      forget: () => {
        held.forgot += 1;
      },
      keepsTrash: () => held.keepsTrash,
      speaksTrash: (socket) => socket === SOCKET,
      wakeAt: (at) => void held.wakes.push(at),
      log: () => undefined,
    });
    await use({ desk, store, sent, told, state: held });
  });
}

const turn = { key: "turn:t1", thread: () => undefined, owners: () => true, outside: () => false };

async function written(world: World, title: string): Promise<string> {
  const made = await world.desk.documentsFor(turn).write({ title, text: `# ${title}\n\nWords.`, append: false, more: false });
  return made.entry.id;
}

describe("documents in Trash at the desk", () => {
  it("moves documents to Trash and back all or none, tells each as the document with or without `trashed`, and wakes the alarm for day 30", async () => {
    await inWorld(async (world) => {
      const a = await written(world, "One");
      const b = await written(world, "Two");
      world.told.length = 0;
      const trash = world.desk.docTrash;
      expect(await trash.move([a, "A".repeat(22)], true)).toBe("not_found");
      expect(world.told).toEqual([]);
      expect(await trash.move([a, b], true)).toBe("ok");
      expect(world.told.map((frame) => (frame.type === "artifact" ? frame.artifact.trashed : undefined))).toEqual([NOW, NOW]);
      expect(world.state.wakes).toEqual([NOW + DOC_TRASH_MS, NOW + DOC_TRASH_MS]);
      expect(await trash.move([a], true)).toBe("not_found");
      expect((await trash.inTrash(10)).map((ref) => ref.id).sort()).toEqual([a, b].sort());
      expect(await trash.held()).toBe(2 * "# One\n\nWords.".length);
      world.told.length = 0;
      expect(await trash.move([a], false)).toBe("ok");
      expect(world.told).toMatchObject([{ type: "artifact", artifact: { id: a } }]);
      expect(world.told[0]?.type === "artifact" && world.told[0].artifact.trashed).toBeUndefined();
      expect(await trash.move([a], false)).toBe("not_found");
    });
  });

  it("hides what is in Trash from your Sylo's list, read and revise, and `sylo doc delete` moves to Trash where the Drive keeps one", async () => {
    await inWorld(async (world) => {
      const a = await written(world, "One");
      const docs = world.desk.documentsFor(turn);
      expect(await docs.remove?.([a])).toMatchObject([{ id: a, outcome: "trashed" }]);
      expect(await world.store.artifacts.get(a)).toBeDefined();
      expect(await docs.list(10)).toEqual([]);
      expect(await docs.read(a)).toBeUndefined();
      await expect(docs.write({ id: a, text: "again", append: false, more: false })).rejects.toMatchObject({ error: { code: "not_found" } });
      expect(await docs.remove?.([a])).toEqual([{ id: a, outcome: "not_found" }]);
      expect(world.state.forgot).toBe(0);
    });
  });

  it("deletes for good where the Drive keeps no Trash, as before", async () => {
    await inWorld(async (world) => {
      world.state.keepsTrash = false;
      const a = await written(world, "One");
      expect(await world.desk.documentsFor(turn).remove?.([a])).toMatchObject([{ id: a, outcome: "deleted" }]);
      expect(await world.store.artifacts.get(a)).toBeUndefined();
      expect(world.state.forgot).toBe(1);
    });
  });

  it("takes a device's delete of a document out of Trash as `invalid` from a connection that said `doc_trash`, and from an older one as rule 439 has it", async () => {
    await inWorld(async (world) => {
      const a = await written(world, "One");
      const b = await written(world, "Two");
      await world.desk.op(SOCKET, { type: "artifact_delete", opId: "o1", id: a });
      expect(world.sent.at(-1)).toEqual({ type: "artifact_result", opId: "o1", outcome: "refused", code: "invalid" });
      expect(await world.store.artifacts.get(a)).toBeDefined();
      await world.desk.docTrash.move([a], true);
      await world.desk.op(SOCKET, { type: "artifact_delete", opId: "o2", id: a });
      expect(world.sent.at(-1)).toEqual({ type: "artifact_result", opId: "o2", outcome: "done" });
      expect(world.state.gone).toEqual([a]);
      await world.desk.op(OLDER, { type: "artifact_delete", opId: "o3", id: b });
      expect(world.sent.at(-1)).toEqual({ type: "artifact_result", opId: "o3", outcome: "done" });
    });
  });

  it("deletes for good what has been in Trash 30 days, with no key, and answers when the next is due, a minute on at the soonest", async () => {
    await inWorld(async (world) => {
      const a = await written(world, "One");
      const b = await written(world, "Two");
      await world.desk.docTrash.move([a], true);
      world.state.now = NOW + 1000;
      await world.desk.docTrash.move([b], true);
      world.state.now = NOW + DOC_TRASH_MS - 120_000;
      expect(await world.desk.trashSweep()).toBe(NOW + DOC_TRASH_MS);
      world.state.now = NOW + DOC_TRASH_MS - 1;
      expect(await world.desk.trashSweep()).toBe(NOW + DOC_TRASH_MS - 1 + 60_000);
      world.state.now = NOW + DOC_TRASH_MS;
      world.told.length = 0;
      expect(await world.desk.trashSweep()).toBe(NOW + DOC_TRASH_MS + 60_000);
      expect(world.told).toEqual([{ type: "artifact_gone", id: a }]);
      expect(world.state.gone).toEqual([a]);
      expect(world.state.forgot).toBe(1);
      world.state.now = NOW + 1000 + DOC_TRASH_MS;
      expect(await world.desk.trashSweep()).toBeUndefined();
      world.state.keepsTrash = false;
      expect(await world.desk.trashSweep()).toBeUndefined();
    });
  });

  it("answers a connection that did not say doc_trash, reading a document in Trash, that it is gone", async () => {
    await inWorld(async (world) => {
      const a = await written(world, "One");
      await world.desk.docTrash.move([a], true);
      await world.desk.get(OLDER, { type: "artifact_get", requestId: "g1", id: a });
      expect(world.sent.slice(-2)).toEqual([
        { type: "artifact_gone", id: a },
        { type: "artifact_body", requestId: "g1", id: a, code: "not_found" },
      ]);
      await world.desk.get(SOCKET, { type: "artifact_get", requestId: "g2", id: a });
      expect(world.sent.at(-1)).toMatchObject({ type: "artifact_body", requestId: "g2", id: a, text: "# One\n\nWords." });
    });
  });

  it("empties Trash of documents for good", async () => {
    await inWorld(async (world) => {
      const a = await written(world, "One");
      const b = await written(world, "Two");
      await world.desk.docTrash.move([a], true);
      expect(await world.desk.docTrash.empty()).toEqual([]);
      expect(await world.store.artifacts.get(a)).toBeUndefined();
      expect(await world.store.artifacts.get(b)).toBeDefined();
    });
  });
});

describe("documents in Trash in the sealed store", () => {
  const person = new TestPerson();

  async function keysFor(storage: DurableObjectStorage): Promise<SyloKeys> {
    const keys = new SyloKeys(cryptoModule, "local", person.account, storage);
    const frame = person.session(keys.activationKey);
    const opened = await keys.openSession(
      decodeBase64url(frame.intent) as Uint8Array,
      decodeBase64url(frame.sealedKeys) as Uint8Array,
      async () => person.heads,
    );
    if (!opened.ok) {
      throw new Error(`the session was refused: ${opened.code}`);
    }
    return keys;
  }

  it("writes the words at version 2 exactly while in Trash, and refills the clear mark from them when it is out of step", async () => {
    const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
    await runInDurableObject(stub, async (_instance, state) => {
      const store = new SealedStore(state.storage, await keysFor(state.storage));
      const id = "D".padEnd(22, "0");
      await store.artifacts.create({ id, title: "One", text: "# One", state: "ready", now: NOW, outside: false });
      const rev = () => state.storage.sql.exec("SELECT rev, trashed FROM artifacts WHERE id = ?", id).one();
      expect(rev()).toEqual({ rev: 1, trashed: null });
      expect((await store.artifacts.trash(id, NOW + 5))?.trashed).toBe(NOW + 5);
      expect(rev()).toEqual({ rev: 2, trashed: NOW + 5 });
      // a clear mark lost (an object restored without it) comes back at the next read of the words
      state.storage.sql.exec("UPDATE artifacts SET trashed = NULL WHERE id = ?", id);
      expect(await store.artifacts.list({ limit: 5 })).toEqual([]);
      expect((await store.artifacts.refs([id]))[0]?.trashed).toBe(NOW + 5);
      expect(rev()).toEqual({ rev: 2, trashed: NOW + 5 });
      expect((await store.artifacts.trash(id, undefined))?.trashed).toBeUndefined();
      expect(rev()).toEqual({ rev: 3, trashed: null });
      expect((await store.artifacts.list({ limit: 5 })).map((ref) => ref.id)).toEqual([id]);
    });
  });
});
