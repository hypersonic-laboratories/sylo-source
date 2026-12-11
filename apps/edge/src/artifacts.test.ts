// The artifact desk's wire, in the order rule 441 gives: no keys, then the minute, then whether there is such a document; the tool that writes
// them with its few, its pieces and its fixed words; and the frames that a message and a replay carry.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { CommandError } from "@sylo/cli/command";
import type { NewRun, RunView } from "@sylo/cli/context";
import { MAX_ARTIFACT_BYTES, MAX_ARTIFACT_PAGE, MAX_ARTIFACTS_PER_WORK } from "@sylo/protocol/client/artifacts";
import { MAX_FRAME_BYTES, type MessageFrame, type ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { ArtifactDesk, appended } from "./artifacts.ts";
import { Allowance } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const SOCKET = {} as WebSocket;
const OTHER = {} as WebSocket;
const MISSING = "A".repeat(22);

interface World {
  readonly desk: ArtifactDesk;
  readonly store: PlainStore;
  /** What went to the asking connection, what went to all, and the asks for keys, in the order they happened. */
  readonly sent: (ServerFrame | "rekey")[];
  readonly told: ServerFrame[];
  readonly failures: unknown[];
  readonly state: { ready: boolean; now: number; ops: Allowance; forgot: number };
}

async function inWorld(use: (world: World) => Promise<void>): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`artifacts-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const sent: (ServerFrame | "rekey")[] = [];
    const told: ServerFrame[] = [];
    const failures: unknown[] = [];
    const held = { ready: true, now: Date.UTC(2026, 9, 16, 12), ops: new Allowance(100), forgot: 0 };
    const desk = new ArtifactDesk({
      store: store.artifacts,
      now: () => held.now,
      ready: () => held.ready,
      get ops() {
        return held.ops;
      },
      broadcast: (frame) => void told.push(frame),
      sendTo: (_socket, frame) => void sent.push(frame),
      rekey: () => void sent.push("rekey"),
      failed: (error) => void failures.push(error),
      forget: () => {
        held.forgot += 1;
      },
      log: () => undefined,
    });
    await use({ desk, store, sent, told, failures, state: held });
  });
}

const turn = (thread?: string, owners = true) => ({ key: "turn:t1", thread: () => thread, owners: () => owners, outside: () => false });
const workOf = (key: string, owners = true) => ({ key, thread: () => undefined, owners: () => owners, outside: () => false });

function last<T extends ServerFrame["type"]>(world: World, type: T): Extract<ServerFrame, { type: T }> {
  const frame = world.sent.at(-1);
  if (frame === undefined || frame === "rekey" || frame.type !== type) {
    throw new Error(`not ${type}: ${JSON.stringify(frame)}`);
  }
  return frame as Extract<ServerFrame, { type: T }>;
}

function cardsOn(frame: ServerFrame | undefined): readonly { readonly id: string }[] | undefined {
  return frame?.type === "message" && frame.from === "sylo" ? frame.artifacts : undefined;
}

function message(seq: number, turnId = "t1"): MessageFrame {
  return { type: "message", seq, at: Date.UTC(2026, 9, 16, 12), from: "sylo", text: "Here.", messageId: `m${seq}`, turn: turnId };
}

describe("the order of the answers", () => {
  it("answers no_keys and asks for keys, reading nothing, before it counts the minute", async () => {
    await inWorld(async (world) => {
      world.state.ready = false;
      await world.desk.list(SOCKET, { type: "artifacts_list", requestId: "r1" });
      expect(world.sent).toEqual([{ type: "artifacts_page", requestId: "r1", artifacts: [], code: "no_keys" }, "rekey"]);
      world.sent.length = 0;
      await world.desk.get(SOCKET, { type: "artifact_get", requestId: "r2", id: MISSING });
      expect(world.sent).toEqual([{ type: "artifact_body", requestId: "r2", id: MISSING, code: "no_keys" }, "rekey"]);
      world.sent.length = 0;
      await world.desk.op(SOCKET, { type: "artifact_delete", opId: "o1", id: MISSING });
      expect(world.sent).toEqual([{ type: "artifact_result", opId: "o1", outcome: "refused", code: "no_keys" }, "rekey"]);
    });
  });

  it("answers a connection's reads without a count, far past the old thirty a minute, and limits its ops to the notes' allowance", async () => {
    await inWorld(async (world) => {
      for (let index = 0; index < 300; index += 1) {
        await world.desk.get(SOCKET, { type: "artifact_get", requestId: `r${index}`, id: MISSING });
      }
      world.sent.length = 0;
      await world.desk.get(SOCKET, { type: "artifact_get", requestId: "over", id: MISSING });
      expect(world.sent).toEqual([{ type: "artifact_body", requestId: "over", id: MISSING, code: "not_found" }]);
      world.sent.length = 0;
      await world.desk.get(OTHER, { type: "artifact_get", requestId: "other", id: MISSING });
      expect(last(world, "artifact_body")).toMatchObject({ code: "not_found" });
      world.state.ops = new Allowance(0);
      await world.desk.op(SOCKET, { type: "artifact_keep", opId: "k", id: MISSING, kept: true });
      expect(last(world, "artifact_result")).toEqual({ type: "artifact_result", opId: "k", outcome: "refused", code: "busy" });
    });
  });

  it("answers not_found for no such document, an unreadable cursor, and a second delete", async () => {
    await inWorld(async (world) => {
      await world.desk.list(SOCKET, { type: "artifacts_list", requestId: "r1", cursor: "not a cursor!" });
      expect(last(world, "artifacts_page")).toMatchObject({ code: "not_found", artifacts: [] });
      await world.desk.op(SOCKET, { type: "artifact_keep", opId: "k", id: MISSING, kept: true });
      expect(last(world, "artifact_result")).toMatchObject({ outcome: "refused", code: "not_found" });
      expect(world.told).toEqual([]);
    });
  });
});

describe("the library", () => {
  it("pages newest change first, fifty at a time, and a page fits a frame at its widest", async () => {
    await inWorld(async (world) => {
      const wide = "\u{1F600}".repeat(120);
      const body = `${"\u{1F600}".repeat(400)}`;
      for (let index = 0; index < MAX_ARTIFACT_PAGE + 5; index += 1) {
        await world.store.artifacts.create({
          outside: false,
          id: `${String(index).padStart(2, "0")}${"x".repeat(20)}`,
          title: wide,
          text: body,
          state: "ready",
          now: world.state.now + index,
        });
      }
      await world.desk.list(SOCKET, { type: "artifacts_list", requestId: "p1" });
      const first = last(world, "artifacts_page");
      expect(first.artifacts).toHaveLength(MAX_ARTIFACT_PAGE);
      expect(first.next).toBeDefined();
      expect(new TextEncoder().encode(JSON.stringify({ v: 1, ...first })).byteLength).toBeLessThan(MAX_FRAME_BYTES);
      await world.desk.list(SOCKET, { type: "artifacts_list", requestId: "p2", ...(first.next === undefined ? {} : { cursor: first.next }) });
      const second = last(world, "artifacts_page");
      expect(second.artifacts).toHaveLength(5);
      expect(second.next).toBeUndefined();
      expect(new Set([...first.artifacts, ...second.artifacts].map((ref) => ref.id)).size).toBe(MAX_ARTIFACT_PAGE + 5);
    });
  });

  it("deletes for good and keeps, telling every connection", async () => {
    await inWorld(async (world) => {
      const ref = await world.store.artifacts.create({ outside: false, id: "k".repeat(22), title: "T", text: "Body.", state: "ready", now: world.state.now });
      await world.desk.op(SOCKET, { type: "artifact_keep", opId: "k", id: ref.id, kept: true });
      expect(last(world, "artifact_result")).toMatchObject({ outcome: "done", artifact: { kept: true } });
      expect(world.told).toEqual([{ type: "artifact", artifact: expect.objectContaining({ id: ref.id, kept: true, version: 1 }) }]);
      await world.desk.op(SOCKET, { type: "artifact_delete", opId: "d", id: ref.id });
      expect(world.told.at(-1)).toEqual({ type: "artifact_gone", id: ref.id });
      expect(await world.store.artifacts.get(ref.id)).toBeUndefined();
    });
  });

  it("gives the body whole, or says the client's version is the one", async () => {
    await inWorld(async (world) => {
      const ref = await world.store.artifacts.create({ outside: false, id: "g".repeat(22), title: "T", text: "A\nB", state: "ready", now: world.state.now });
      await world.desk.get(SOCKET, { type: "artifact_get", requestId: "a", id: ref.id });
      expect(last(world, "artifact_body")).toEqual({ type: "artifact_body", requestId: "a", id: ref.id, version: 1, format: "md", text: "A\nB", bytes: 3 });
      await world.desk.get(SOCKET, { type: "artifact_get", requestId: "b", id: ref.id, have: 1 });
      expect(last(world, "artifact_body")).toEqual({ type: "artifact_body", requestId: "b", id: ref.id, version: 1, unchanged: true });
    });
  });
});

// `sylo doc delete` (the commands spec, rule 277): the step a device's delete takes, for good, reaching what a revise reaches. Breaks if the command's delete
// leaves the document in the store or the library, keeps a card of it, or reaches another work's document from a task that is not the person's.
describe("sylo doc delete", () => {
  it("deletes for good through the device's step: gone from the store and the library, every connection told, a kept one too, and the traces forgotten", async () => {
    await inWorld(async (world) => {
      const ref = await world.store.artifacts.create({
        outside: false,
        id: "s".repeat(22),
        title: "Scholarship A",
        text: "Body.",
        state: "ready",
        now: world.state.now,
      });
      const kept = await world.store.artifacts.create({
        outside: false,
        id: "t".repeat(22),
        title: "Scholarship B",
        text: "Body.",
        state: "ready",
        now: world.state.now,
      });
      await world.store.artifacts.keep(kept.id, true);
      const done = await world.desk.documentsFor(turn()).remove?.([MISSING, ref.id, kept.id]);
      expect(done).toEqual([
        { id: MISSING, outcome: "not_found" },
        { id: ref.id, outcome: "deleted", entry: expect.objectContaining({ id: ref.id, title: "Scholarship A" }) },
        { id: kept.id, outcome: "deleted", entry: expect.objectContaining({ id: kept.id, title: "Scholarship B" }) },
      ]);
      expect(await world.store.artifacts.get(ref.id)).toBeUndefined();
      expect(await world.store.artifacts.get(kept.id)).toBeUndefined();
      expect(world.told).toEqual([
        { type: "artifact_gone", id: ref.id },
        { type: "artifact_gone", id: kept.id },
      ]);
      await world.desk.list(SOCKET, { type: "artifacts_list", requestId: "after" });
      expect(last(world, "artifacts_page").artifacts).toEqual([]);
      expect(world.state.forgot).toBe(1);
      // what is gone is not found again, and nothing more is forgotten
      expect(await world.desk.documentsFor(turn()).remove?.([ref.id])).toEqual([{ id: ref.id, outcome: "not_found" }]);
      expect(world.state.forgot).toBe(1);
    });
  });

  it("reaches what a revise reaches: a task that is not the person's deletes what it wrote, and finds none of another work's, the same as one none has", async () => {
    await inWorld(async (world) => {
      const theirs = await world.desk.documentsFor(turn()).write({ title: "Theirs", text: "x", append: false, more: false });
      const task = world.desk.documentsFor(workOf("run:r1", false));
      const mine = await task.write({ title: "Mine", text: "y", append: false, more: false });
      expect(await task.remove?.([theirs.entry.id, mine.entry.id])).toEqual([
        { id: theirs.entry.id, outcome: "not_found" },
        { id: mine.entry.id, outcome: "deleted", entry: expect.objectContaining({ title: "Mine" }) },
      ]);
      expect(await world.store.artifacts.get(theirs.entry.id)).toBeDefined();
      expect(await world.store.artifacts.get(mine.entry.id)).toBeUndefined();
    });
  });

  it("finds no document in a picture's id", async () => {
    await inWorld(async (world) => {
      const picture = await world.desk.addPicture(turn(), { title: "A cat", webp: new Uint8Array([1, 2, 3]), width: 1, height: 1 });
      expect(await world.desk.documentsFor(turn()).remove?.([picture.id])).toEqual([{ id: picture.id, outcome: "not_found" }]);
      expect(await world.store.artifacts.get(picture.id)).toBeDefined();
    });
  });
});

describe("the tool", () => {
  it("writes, adds to a document with a line feed between, and raises the version each time, telling everyone", async () => {
    await inWorld(async (world) => {
      const documents = world.desk.documentsFor(turn());
      const made = await documents.write({ title: "Report", text: "One", append: false, more: true });
      expect(made.created).toBe(true);
      expect(made.entry).toMatchObject({ version: 1, state: "writing" });
      const added = await documents.write({ id: made.entry.id, text: "Two", append: true, more: false });
      expect(added.entry).toMatchObject({ version: 2, state: "ready" });
      expect((await documents.read(made.entry.id))?.text).toBe("One\nTwo");
      expect(world.told.map((frame) => (frame.type === "artifact" ? frame.artifact.version : 0))).toEqual([1, 2]);
      expect(appended("A\n", "B")).toBe("A\nB");
      expect(appended("", "B")).toBe("B");
    });
  });

  it("a work makes as many new documents as it likes", async () => {
    await inWorld(async (world) => {
      const documents = world.desk.documentsFor(turn());
      for (let index = 0; index <= MAX_ARTIFACTS_PER_WORK + 2; index += 1) {
        await expect(documents.write({ title: `D${index}`, text: "x", append: false, more: false })).resolves.toMatchObject({ created: true });
      }
    });
  });

  // guard 7
  it("lab's page writes: a new write with the title of one the work already made revises that one, and only in its own work, kind and title", async () => {
    await inWorld(async (world) => {
      const documents = world.desk.documentsFor(turn());
      const first = await documents.write({ title: "Heat pumps", text: "# One", append: false, more: false, byTitle: true });
      const second = await documents.write({ title: "Heat pumps", text: "# Two", append: false, more: false, byTitle: true });
      expect(second.created).toBe(false);
      expect(second.entry).toMatchObject({ id: first.entry.id, version: 2 });
      expect((await documents.read(first.entry.id))?.text).toBe("# Two");
      // another title, another kind of the same title and another work each make another; so does a write that did not ask
      const other = await documents.write({ title: "Solar", text: "x", append: false, more: false, byTitle: true });
      const html = await documents.write({ title: "Heat pumps", text: "<!doctype html>", append: false, more: false, html: true, byTitle: true });
      const apart = await world.desk.documentsFor(workOf("turn:t2")).write({ title: "Heat pumps", text: "x", append: false, more: false, byTitle: true });
      const plain = await documents.write({ title: "Heat pumps", text: "# Three", append: false, more: false });
      expect(new Set([first.entry.id, other.entry.id, html.entry.id, apart.entry.id, plain.entry.id]).size).toBe(5);
      expect([other, html, apart, plain].map((each) => each.created)).toEqual([true, true, true, true]);
    });
  });

  it("refuses in fixed words that carry none of the document", async () => {
    await inWorld(async (world) => {
      const documents = world.desk.documentsFor(turn());
      const tooBig = "w".repeat(MAX_ARTIFACT_BYTES + 1);
      const error = await documents.write({ title: "Big", text: tooBig, append: false, more: false }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(CommandError);
      expect(JSON.stringify(error)).not.toContain("ww");
      await expect(documents.write({ title: "Ctl", text: "a\u0001b", append: false, more: false })).rejects.toMatchObject({
        error: { code: "invalid_flag_value" },
      });
      await expect(documents.write({ id: MISSING, text: "x", append: true, more: false })).rejects.toMatchObject({ error: { code: "not_found" } });
      expect(world.failures).toEqual([]);
    });
  });

  it("refuses an empty body once ready, and a write to a document the person kept", async () => {
    await inWorld(async (world) => {
      const documents = world.desk.documentsFor(turn());
      await expect(documents.write({ title: "Empty", text: " \n", append: false, more: false })).rejects.toMatchObject({
        error: { code: "invalid_flag_value" },
      });
      const made = await documents.write({ title: "Mine", text: "Keep this", append: false, more: false });
      await expect(documents.write({ id: made.entry.id, text: "\n", append: false, more: false })).rejects.toMatchObject({
        error: { code: "invalid_flag_value" },
      });
      await world.store.artifacts.keep(made.entry.id, true);
      await expect(documents.write({ id: made.entry.id, text: "gone", append: false, more: false })).rejects.toMatchObject({ error: { code: "not_allowed" } });
      await expect(documents.write({ id: made.entry.id, text: "more", append: true, more: false })).rejects.toMatchObject({ error: { code: "not_allowed" } });
      expect((await documents.read(made.entry.id))?.text).toBe("Keep this");
      expect(world.failures).toEqual([]);
    });
  });

  it("lets the person's own work read and revise any document, and any other work only its own", async () => {
    await inWorld(async (world) => {
      const mine = await world.desk.documentsFor(turn()).write({ title: "From a person's turn", text: "Private", append: false, more: false });
      const reaction = world.desk.documentsFor(workOf("turn:t2", false));
      const task = world.desk.documentsFor(workOf("run:r1", false));
      expect(await reaction.list(10)).toEqual([]);
      expect(await reaction.read(mine.entry.id)).toBeUndefined();
      await expect(task.write({ id: mine.entry.id, text: "x", append: true, more: false })).rejects.toMatchObject({ error: { code: "not_found" } });
      const own = await task.write({ title: "Its own", text: "x", append: false, more: false });
      expect((await task.list(10)).map((entry) => entry.id)).toEqual([own.entry.id]);
      expect((await task.read(own.entry.id))?.text).toBe("x");
      await expect(task.write({ id: own.entry.id, text: "y", append: true, more: false })).resolves.toMatchObject({ created: false });
      // The person's own turn sees both.
      const owner = world.desk.documentsFor(workOf("turn:t3"));
      expect((await owner.list(10)).map((entry) => entry.id).sort()).toEqual([mine.entry.id, own.entry.id].sort());
      expect((await owner.read(own.entry.id))?.text).toBe("x\ny");
      await expect(owner.write({ id: mine.entry.id, text: "edited", append: false, more: false })).resolves.toMatchObject({ created: false });
    });
  });

  it("lets the follow-up of the person's own turn list and read their documents, and revise only the ones it made", async () => {
    await inWorld(async (world) => {
      const mine = await world.desk.documentsFor(turn()).write({ title: "From a person's turn", text: "Private", append: false, more: false });
      const followUp = world.desk.documentsFor({ ...workOf("turn:t4", false), reads: () => true });
      expect((await followUp.list(10)).map((entry) => entry.id)).toEqual([mine.entry.id]);
      expect((await followUp.read(mine.entry.id))?.text).toBe("Private");
      // reading is not revising: a document it did not make stays as it was, and says so as it does for any work
      await expect(followUp.write({ id: mine.entry.id, text: "edited", append: false, more: false })).rejects.toMatchObject({ error: { code: "not_found" } });
      expect((await world.desk.documentsFor(turn()).read(mine.entry.id))?.text).toBe("Private");
      // it still makes its own, and revises that
      const own = await followUp.write({ title: "Its own", text: "x", append: false, more: false });
      await expect(followUp.write({ id: own.entry.id, text: "y", append: true, more: false })).resolves.toMatchObject({ created: false });
      // a work with no `reads` that is not the person's own (a reaction, a task) still sees only what it made
      const reaction = world.desk.documentsFor(workOf("turn:t5", false));
      expect(await reaction.list(10)).toEqual([]);
      expect(await reaction.read(mine.entry.id)).toBeUndefined();
      // and says it is held to its own, which the follow-up and the person's turn do not
      expect(reaction.ownOnly?.()).toBe(true);
      expect(followUp.ownOnly?.()).toBe(false);
      expect(world.desk.documentsFor(turn()).ownOnly?.()).toBe(false);
      expect(world.failures).toEqual([]);
    });
  });
});

describe("cards and replays", () => {
  it("hangs the work's documents under its first Sylo message after the write, once", async () => {
    await inWorld(async (world) => {
      const documents = world.desk.documentsFor(turn());
      expect(world.desk.cardsFor(message(1))).toEqual(message(1));
      const made = await documents.write({ title: "R", text: "x", append: false, more: false });
      const other = world.desk.cardsFor(message(2, "t9"));
      expect(cardsOn(other)).toBeUndefined();
      expect(cardsOn(world.desk.cardsFor(message(3)))).toEqual([expect.objectContaining({ id: made.entry.id, seq: 3 })]);
      expect(cardsOn(world.desk.cardsFor(message(4)))).toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 20));
      // A replay finds it from the store, current.
      const replayed = await world.desk.hydrate([message(3), message(4)]);
      expect(cardsOn(replayed[0])?.map((ref) => ref.id)).toEqual([made.entry.id]);
      expect(cardsOn(replayed[1])).toBeUndefined();
    });
  });

  it("hangs a task's documents under the task's own reply, though that reply names the turn that started it too", async () => {
    await inWorld(async (world) => {
      const task = { key: "run:r1", thread: () => undefined, owners: () => true, outside: () => false };
      const made = await world.desk.documentsFor(task).write({ title: "Made", text: "x", append: false, more: false });
      // The turn's own words come first and carry nothing of the task's.
      expect(cardsOn(world.desk.cardsFor(message(1, "t1")))).toBeUndefined();
      const reply: MessageFrame = {
        type: "message",
        seq: 2,
        at: Date.UTC(2026, 9, 16, 12),
        from: "sylo",
        text: "Here.",
        messageId: "reply-r1",
        runId: "r1",
        turn: "t1",
      };
      expect(cardsOn(world.desk.cardsFor(reply))).toEqual([expect.objectContaining({ id: made.entry.id, seq: 2 })]);
    });
  });

  it("hangs what an ended turn left, and what came after it ended, under the reply of the work that tells how its command came out", async () => {
    await inWorld(async (world) => {
      const before = await world.desk.documentsFor(turn()).write({ title: "Before", text: "x", append: false, more: false });
      world.desk.workEnded("turn:t1", true);
      const after = await world.desk.documentsFor(turn()).write({ title: "After", text: "x", append: false, more: false });
      world.desk.carry("turn:t1", "turn:t2");
      const told = world.desk.cardsFor(message(7, "t2"));
      expect(
        cardsOn(told)
          ?.map((ref) => ref.id)
          .sort(),
      ).toEqual([before.entry.id, after.entry.id].sort());
      // Taken once: a second telling carries nothing.
      world.desk.carry("turn:t1", "turn:t3");
      expect(cardsOn(world.desk.cardsFor(message(8, "t3")))).toBeUndefined();
    });
  });

  it("fails what a work left writing however it ended, a page whose later pieces never came is never finished, and fails a stale writing one when keys come", async () => {
    await inWorld(async (world) => {
      const documents = world.desk.documentsFor(turn());
      const ended = await documents.write({ title: "A", text: "x", append: false, more: true });
      world.desk.workEnded("turn:t1");
      const stopped = await world.desk.documentsFor(workOf("turn:t2")).write({ title: "B", text: "x", append: false, more: true });
      world.desk.workEnded("turn:t2");
      // One finished by its last piece (a write without `more`) is ready and stays so.
      const whole = await world.desk.documentsFor(workOf("turn:t3")).write({ title: "C", text: "x", append: false, more: true });
      await world.desk.documentsFor(workOf("turn:t3")).write({ id: whole.entry.id, text: "y", append: true, more: false });
      world.desk.workEnded("turn:t3");
      await viWaitFor(
        async () =>
          (await world.store.artifacts.refs([ended.entry.id, stopped.entry.id, whole.entry.id])).map((ref) => ref.state).join() === "failed,failed,ready",
      );
      // A document a restart left writing, with no work to end it.
      const lost = await world.store.artifacts.create({
        outside: false,
        id: "l".repeat(22),
        title: "L",
        text: "x",
        state: "writing",
        now: world.state.now - 2 * 3_600_000,
      });
      world.desk.keysCame();
      await viWaitFor(async () => (await world.store.artifacts.refs([lost.id]))[0]?.state === "failed");
      expect(world.failures).toEqual([]);
    });
  });

  it("fails a stale writing document however many newer documents the person has", async () => {
    await inWorld(async (world) => {
      const lost = await world.store.artifacts.create({
        outside: false,
        id: "s".repeat(22),
        title: "Stale",
        text: "x",
        state: "writing",
        now: world.state.now - 2 * 3_600_000,
      });
      for (let index = 0; index < MAX_ARTIFACT_PAGE + 5; index += 1) {
        await world.store.artifacts.create({
          outside: false,
          id: `${String(index).padStart(2, "0")}${"n".repeat(20)}`,
          title: "Newer",
          text: "x",
          state: "ready",
          now: world.state.now - 1000 + index,
        });
      }
      world.desk.keysCame();
      await viWaitFor(async () => (await world.store.artifacts.refs([lost.id]))[0]?.state === "failed");
      expect(world.failures).toEqual([]);
    });
  });

  it("never lets a document go for its age, kept or not: a year-old unkept one, ready or failed, is still there when keys come", async () => {
    await inWorld(async (world) => {
      const year = 400 * 86_400_000;
      const old = await world.store.artifacts.create({
        outside: false,
        id: "o".repeat(22),
        title: "Old",
        text: "x",
        state: "ready",
        now: world.state.now - year,
      });
      const failed = await world.store.artifacts.create({
        outside: false,
        id: "f".repeat(22),
        title: "Failed",
        text: "x",
        state: "writing",
        now: world.state.now - year,
      });
      await world.store.artifacts.revise(failed.id, { state: "failed" }, failed.version, world.state.now - year);
      // A stale writing one, so the sweep that runs when keys come has finished by the time it reads `failed`.
      const lost = await world.store.artifacts.create({
        outside: false,
        id: "w".repeat(22),
        title: "W",
        text: "x",
        state: "writing",
        now: world.state.now - 2 * 3_600_000,
      });
      world.desk.keysCame();
      await viWaitFor(async () => (await world.store.artifacts.refs([lost.id]))[0]?.state === "failed");
      expect((await world.store.artifacts.refs([old.id, failed.id])).map((ref) => ref.id).sort()).toEqual([old.id, failed.id].sort());
      expect((await world.store.artifacts.refs([old.id]))[0]).toMatchObject({ kept: false });
      expect(world.sent.filter((frame) => frame !== "rekey" && frame.type === "artifact_gone")).toEqual([]);
      expect(world.failures).toEqual([]);
    });
  });

  it("hangs a document under one work's message only, even when another work revised it", async () => {
    await inWorld(async (world) => {
      const made = await world.desk.documentsFor(turn()).write({ title: "Shared", text: "x", append: false, more: false });
      await world.desk.documentsFor(workOf("run:r9")).read(made.entry.id);
      await world.desk.documentsFor(workOf("turn:t5")).write({ id: made.entry.id, text: "y", append: true, more: false });
      expect(cardsOn(world.desk.cardsFor(message(10, "t1")))).toBeUndefined();
      expect(cardsOn(world.desk.cardsFor(message(11, "t5")))).toEqual([expect.objectContaining({ id: made.entry.id })]);
    });
  });
});

async function viWaitFor(check: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("never became true");
}

describe("cards at ready (lab)", () => {
  const At = Date.UTC(2026, 9, 16, 12);
  const task = () => ({ key: "run:r1", runId: "r1", thread: () => undefined, owners: () => true, outside: () => false });
  const ack = (seq: number): MessageFrame => ({ type: "message", seq, at: At, from: "sylo", text: "On it.", messageId: `ack-${seq}`, turn: "t1" });
  const reply = (seq: number): MessageFrame => ({
    type: "message",
    seq,
    at: At,
    from: "sylo",
    text: "Here is your page.",
    messageId: `reply-${seq}`,
    runId: "r1",
    turn: "t1",
    opener: "ack-1",
  });
  const started = (opener?: string): ServerFrame => ({
    type: "run_start",
    runId: "r1",
    title: "A page",
    at: At,
    ...(opener === undefined ? {} : { opener }),
  });
  const page = { title: "How it works", text: "x", append: false, more: false };
  const cardsTold = (world: World) => world.told.flatMap((frame) => (frame.type === "artifact" ? [frame.artifact] : []));
  const idsOn = async (world: World, seq: number) => ((await world.store.artifacts.forMessages([seq])).get(seq) ?? []).map((ref) => ref.id);
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  /** The turn commits its ack, the task starts naming it as its opener, and the task writes a ready page. */
  async function opened(world: World): Promise<string> {
    world.desk.cardsFor(ack(1));
    world.desk.cardsFor(started("ack-1"));
    return (await world.desk.documentsFor(task()).write(page)).entry.id;
  }

  it("hangs a ready page under the task's opener before any reply, and the reply carries it again without hanging it", async () => {
    await inWorld(async (world) => {
      const id = await opened(world);
      expect(cardsTold(world)).toEqual([expect.objectContaining({ id, seq: 1, state: "ready" })]);
      expect(await idsOn(world, 1)).toEqual([id]);
      // The task's next message carries it with the opener's seq, for a client that draws it under the message that carries it.
      expect(cardsOn(world.desk.cardsFor(reply(2)))).toEqual([expect.objectContaining({ id, seq: 1 })]);
      await settled();
      expect((await world.store.artifacts.forMessages([2])).get(2)).toBeUndefined();
      // A replay puts exactly one card, on the opener.
      const replayed = await world.desk.hydrate([ack(1), reply(2)]);
      expect(cardsOn(replayed[0])?.map((ref) => ref.id)).toEqual([id]);
      expect(cardsOn(replayed[1])).toBeUndefined();
      // Said once: the message after that carries nothing.
      expect(cardsOn(world.desk.cardsFor(reply(3)))).toBeUndefined();
    });
  });

  it("keeps the same card for a revision: version 2 names the opener again, and a replay still shows one card", async () => {
    await inWorld(async (world) => {
      const id = await opened(world);
      await world.desk.documentsFor(task()).write({ id, text: "y", append: false, more: false });
      const [first, second] = cardsTold(world);
      expect([first?.version, first?.seq, second?.version, second?.seq]).toEqual([1, 1, 2, 1]);
      expect(cardsOn(world.desk.cardsFor(reply(2)))).toEqual([expect.objectContaining({ id, version: 2, seq: 1 })]);
      await settled();
      const replayed = await world.desk.hydrate([ack(1), reply(2)]);
      expect(cardsOn(replayed[0])).toEqual([expect.objectContaining({ id, version: 2 })]);
      expect(cardsOn(replayed[1])).toBeUndefined();
    });
  });

  it("revises the page placed on the opener when the same title is written again: one document, one card, at the opener's seq", async () => {
    await inWorld(async (world) => {
      const id = await opened(world);
      const again = await world.desk.documentsFor(task()).write({ ...page, text: "y", byTitle: true });
      expect(again.entry.id).toBe(id);
      expect(again.created).toBe(false);
      const told = cardsTold(world);
      expect(told.map((ref) => [ref.id, ref.version, ref.seq])).toEqual([
        [id, 1, 1],
        [id, 2, 1],
      ]);
      expect(await idsOn(world, 1)).toEqual([id]);
      expect(cardsOn(world.desk.cardsFor(reply(2)))).toEqual([expect.objectContaining({ id, version: 2, seq: 1 })]);
      await settled();
      const replayed = await world.desk.hydrate([ack(1), reply(2)]);
      expect(cardsOn(replayed[0])?.map((ref) => ref.id)).toEqual([id]);
      expect(cardsOn(replayed[1])).toBeUndefined();
    });
  });

  it("places a page only when it is ready: a piece still being written waits, its last piece is placed", async () => {
    await inWorld(async (world) => {
      world.desk.cardsFor(ack(1));
      world.desk.cardsFor(started("ack-1"));
      const piece = await world.desk.documentsFor(task()).write({ ...page, more: true });
      expect(cardsTold(world)).toEqual([expect.objectContaining({ id: piece.entry.id, state: "writing" })]);
      expect(cardsTold(world)[0]?.seq).toBeUndefined();
      await world.desk.documentsFor(task()).write({ id: piece.entry.id, text: "z", append: true, more: false });
      expect(cardsTold(world).at(-1)).toEqual(expect.objectContaining({ id: piece.entry.id, state: "ready", seq: 1 }));
    });
  });

  it("hangs no more than four under one opener, the rest waiting for the task's next message", async () => {
    await inWorld(async (world) => {
      world.desk.cardsFor(ack(1));
      world.desk.cardsFor(started("ack-1"));
      const made: string[] = [];
      for (let n = 0; n < 5; n += 1) {
        made.push((await world.desk.documentsFor(task()).write({ ...page, title: `Page ${n}` })).entry.id);
      }
      expect(cardsTold(world).map((ref) => ref.seq)).toEqual([1, 1, 1, 1, undefined]);
      // The four placed come again at their opener's seq; the fifth, which no message carries, follows with the next.
      expect(cardsOn(world.desk.cardsFor(reply(2)))?.map((ref) => ref.id)).toEqual(made.slice(0, 4));
      expect(cardsOn(world.desk.cardsFor(reply(3)))).toEqual([expect.objectContaining({ id: made[4], seq: 3 })]);
    });
  });

  it("with no opener: no seq on the card's frame, and the card hung under the reply", async () => {
    await inWorld(async (world) => {
      world.desk.cardsFor(ack(1));
      world.desk.cardsFor(started(undefined));
      const id = (await world.desk.documentsFor(task()).write(page)).entry.id;
      expect(cardsTold(world)).toEqual([expect.objectContaining({ id })]);
      expect(cardsTold(world)[0]?.seq).toBeUndefined();
      expect(cardsOn(world.desk.cardsFor(reply(2)))).toEqual([expect.objectContaining({ id, seq: 2 })]);
      await settled();
      expect(await idsOn(world, 2)).toEqual([id]);
      expect((await world.store.artifacts.forMessages([1])).get(1)).toBeUndefined();
    });
  });

  it("stops waiting to carry a document a revision finds already hung, so no reply draws it a second time", async () => {
    await inWorld(async (world) => {
      const documents = world.desk.documentsFor(task());
      const id = (await documents.write(page)).entry.id;
      // Hung under a message by other means before the work writes it again.
      await world.store.artifacts.attach([id], 1);
      await documents.write({ id, text: "y", append: false, more: false });
      expect(cardsTold(world).at(-1)).toEqual(expect.objectContaining({ id, version: 2, seq: 1 }));
      expect(cardsOn(world.desk.cardsFor(reply(2)))).toBeUndefined();
    });
  });

  it("does not place a turn's own work under an opener: the turn's reply carries it", async () => {
    await inWorld(async (world) => {
      world.desk.cardsFor(ack(2));
      const own = await world.desk.documentsFor(turn()).write({ ...page, title: "Own" });
      expect(cardsTold(world).at(-1)).toEqual(expect.objectContaining({ id: own.entry.id }));
      expect(cardsTold(world).at(-1)?.seq).toBeUndefined();
    });
  });
  describe("a page job owns its page (lab)", () => {
    /** The job starts: the edge reserves the page's id before the start, the run_start frame passes, and the desk is told the job started. */
    async function jobStarted(world: World, opener: string | null = "ack-1"): Promise<string> {
      world.desk.cardsFor(ack(1));
      const id = world.desk.reservePage();
      world.desk.cardsFor(started(opener ?? undefined));
      world.desk.pageJobStarted({ runId: "r1", title: "A page" }, id);
      await settled();
      return id;
    }

    it("makes no row and sends no frame at start, and the first write with words makes the page with the reserved id", async () => {
      await inWorld(async (world) => {
        const id = await jobStarted(world, null);
        // no document exists yet, so no card, no sync frame and no row
        expect(cardsTold(world)).toEqual([]);
        expect(await world.store.artifacts.refs([id])).toEqual([]);
        expect(await world.desk.jobPageFrames()).toEqual([]);
        expect(await idsOn(world, 1)).toEqual([]);
        const written = await world.desk.documentsFor(task()).write({ title: "Something else entirely", text: "x", append: false, more: false, byTitle: true });
        expect(written.entry.id).toBe(id);
        expect(written.created).toBe(true);
        expect(cardsTold(world)).toHaveLength(1);
        expect(cardsTold(world).at(-1)).toEqual(expect.objectContaining({ id, state: "ready", version: 1, title: "Something else entirely" }));
        expect(cardsTold(world).at(-1)?.seq).toBeUndefined();
        // the task's result carries it, once: the replay finds it on the result alone
        const result = world.desk.cardsFor(reply(2));
        expect(cardsOn(result)?.map((ref) => ref.id)).toEqual([id]);
        await settled();
        const replayed = await world.desk.hydrate([ack(1), reply(2)]);
        expect(cardsOn(replayed[0])).toBeUndefined();
        expect(cardsOn(replayed[1])?.map((ref) => ref.id)).toEqual([id]);
        expect((await world.store.artifacts.forMessages([1, 2])).get(1)).toBeUndefined();
        expect((await world.store.artifacts.forMessages([1, 2])).get(2)?.length).toBe(1);
      });
    });

    it("starts a page job with its page named on the run and its brief as asked, and any other start untouched", async () => {
      await inWorld(async (world) => {
        world.desk.cardsFor(ack(1));
        const runs: NewRun[] = [];
        const go = async (run: NewRun): Promise<RunView> => {
          runs.push(run);
          world.desk.cardsFor(started("ack-1"));
          return { id: "r1", title: run.title, status: "running", startedAt: At };
        };
        await world.desk.startingJob({ title: "A page", brief: "Write it.", page: true }, go, undefined);
        // R7: the brief is the person's to read, so it carries no command line; the run names the page it owns
        expect(runs[0]?.brief).toBe("Write it.");
        expect(runs[0]?.brief).not.toContain("sylo doc write");
        const id = runs[0]?.pageId ?? "";
        expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/u);
        await settled();
        expect(cardsTold(world)).toEqual([]);
        expect(await world.store.artifacts.refs([id])).toEqual([]);
        // not a page job, or a browser task: the run goes through as it was, and no page is made
        await world.desk.startingJob({ title: "Other", brief: "Look.", browser: true, page: true }, go, undefined);
        await world.desk.startingJob({ title: "Other", brief: "Look." }, go, undefined);
        expect(runs.slice(1).map((run) => run.brief)).toEqual(["Look.", "Look."]);
        expect(runs.slice(1).map((run) => "pageId" in run)).toEqual([false, false]);
        await settled();
        expect(cardsTold(world)).toHaveLength(0);
      });
    });

    it("never passes on a page a caller named: only a page job's own branch names one", async () => {
      await inWorld(async (world) => {
        world.desk.cardsFor(ack(1));
        const runs: NewRun[] = [];
        const go = (run: NewRun): Promise<RunView> => {
          runs.push(run);
          return Promise.resolve({ id: "r1", title: run.title, status: "running", startedAt: At });
        };
        const named = "QQQQQQQQQQQQQQQQQQQQQQ";
        await world.desk.startingJob({ title: "Other", brief: "Look.", pageId: named }, go, undefined);
        await world.desk.startingJob({ title: "Mine", brief: "Write.", page: true, pageId: named }, go, undefined);
        expect(runs[0]).not.toHaveProperty("pageId");
        expect(runs[1]?.pageId).toMatch(/^[A-Za-z0-9_-]{22}$/u);
        expect(runs[1]?.pageId).not.toBe(named);
      });
    });

    it("sends a sync the page of a job that is going, and none once the job ended or a message carries it", async () => {
      await inWorld(async (world) => {
        // no page job: a sync is as it was
        expect(await world.desk.jobPageFrames()).toEqual([]);
        const id = await jobStarted(world);
        // no document yet: no frame
        expect(await world.desk.jobPageFrames()).toEqual([]);
        await world.desk.documentsFor(task()).write({ title: "Plan", text: "x", append: false, more: true, byTitle: true });
        const going = await world.desk.jobPageFrames();
        expect(going).toEqual([{ type: "artifact", artifact: expect.objectContaining({ id, state: "writing", title: "Plan" }) }]);
        // the page as the store has it now: a write since is in it
        await world.desk.documentsFor(task()).write({ title: "Plan", text: "y", append: true, more: true, byTitle: true });
        const piece = await world.desk.jobPageFrames();
        expect(piece).toEqual([{ type: "artifact", artifact: expect.objectContaining({ id, version: 2, title: "Plan" }) }]);
        // a message that carries it holds it for a sync (the replay), not this path
        world.desk.cardsFor(reply(2));
        await settled();
        expect(await world.desk.jobPageFrames()).toEqual([]);
      });
      await inWorld(async (world) => {
        await jobStarted(world);
        world.desk.workEnded("run:r1");
        await settled();
        expect(await world.desk.jobPageFrames()).toEqual([]);
      });
    });

    it("revises the job page with a piece and its last piece, and only then lets a new page be its own", async () => {
      await inWorld(async (world) => {
        const id = await jobStarted(world);
        const documents = world.desk.documentsFor(task());
        const piece = await documents.write({ title: "One", text: "a", append: false, more: true, byTitle: true });
        expect(piece.entry.id).toBe(id);
        const second = await documents.write({ title: "One", text: "b", append: true, more: true, byTitle: true });
        expect(second.entry.id).toBe(id);
        const done = await documents.write({ title: "Two", text: "b", append: false, more: false, byTitle: true });
        expect(done.entry.id).toBe(id);
        expect(done.entry.state).toBe("ready");
        // finished: another title is another page, and a web page is never the job page
        const other = await documents.write({ title: "Three", text: "c", append: false, more: false, byTitle: true });
        expect(other.entry.id).not.toBe(id);
      });
    });

    it("leaves no row and tells no failed card when the run ends before it wrote anything", async () => {
      await inWorld(async (world) => {
        const id = await jobStarted(world);
        world.desk.workEnded("run:r1");
        await settled();
        expect(cardsTold(world)).toEqual([]);
        expect(await world.store.artifacts.refs([id])).toEqual([]);
      });
    });

    it("fails the job page when the run ends with it still writing", async () => {
      await inWorld(async (world) => {
        const id = await jobStarted(world);
        await world.desk.documentsFor(task()).write({ title: "A page", text: "x", append: false, more: true, byTitle: true });
        world.desk.workEnded("run:r1");
        await settled();
        expect(cardsTold(world).at(-1)).toEqual(expect.objectContaining({ id, state: "failed" }));
      });
    });

    it("refuses a more write with no words and creates nothing", async () => {
      await inWorld(async (world) => {
        const id = await jobStarted(world);
        await expect(world.desk.documentsFor(task()).write({ title: "A page", text: "  ", append: false, more: true, byTitle: true })).rejects.toThrow();
        expect(await world.store.artifacts.refs([id])).toEqual([]);
        expect(cardsTold(world)).toEqual([]);
      });
    });

    it("makes the page when a write names the reserved id before any row exists", async () => {
      await inWorld(async (world) => {
        const id = await jobStarted(world);
        const written = await world.desk.documentsFor(task()).write({ id, title: "Named", text: "x", append: false, more: false });
        expect(written.entry.id).toBe(id);
        expect(written.created).toBe(true);
      });
    });

    it("refuses another work's write to a page a going job owns, and lets it once the owner ended", async () => {
      await inWorld(async (world) => {
        const id = await jobStarted(world);
        await world.desk.documentsFor(task()).write({ title: "A page", text: "x", append: false, more: true, byTitle: true });
        const other = { ...task(), key: "run:r2", runId: "r2" };
        await expect(world.desk.documentsFor(other).write({ id, text: "y", append: false, more: false })).rejects.toMatchObject({
          error: { code: "busy_elsewhere", hint: expect.stringContaining("r1") as unknown },
        });
        world.desk.workEnded("run:r1");
        await settled();
        await world.desk.documentsFor(other).write({ id, text: "y", append: false, more: false });
      });
    });

    it("for a job that is not a page job: no page, no frame, writes make their own", async () => {
      await inWorld(async (world) => {
        // not a page job: the desk is never told, and a write makes its own page
        world.desk.cardsFor(ack(1));
        world.desk.cardsFor(started("ack-1"));
        const written = await world.desk.documentsFor(task()).write({ ...page, byTitle: true });
        expect(written.created).toBe(true);
        expect(cardsTold(world)).toEqual([expect.objectContaining({ id: written.entry.id, state: "ready" })]);
      });
    });

    it("makes the page unplaced when no opener is known, and the task's next message carries it", async () => {
      await inWorld(async (world) => {
        const id = await jobStarted(world, null);
        await world.desk.documentsFor(task()).write({ title: "A page", text: "x", append: false, more: true, byTitle: true });
        expect(cardsTold(world)).toEqual([expect.objectContaining({ id, state: "writing" })]);
        expect(cardsTold(world)[0]?.seq).toBeUndefined();
        expect(cardsOn(world.desk.cardsFor(reply(2)))).toEqual([expect.objectContaining({ id, seq: 2 })]);
      });
    });
  });
});
