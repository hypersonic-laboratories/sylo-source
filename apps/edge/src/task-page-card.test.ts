// A page a task wrote keeps its card: it hangs under the task's own reply (the first Sylo message of the run after the write), is saved with that
// message so a reload finds it, and a later message of the run carries none. The task writes no progress line of its own that could take the card and lose it
// when the task ended (#2752 and #2758 removed both halves), so the reply is the first message after the write.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { MessageFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { ArtifactDesk } from "./artifacts.ts";
import { Allowance } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const AT = Date.UTC(2026, 10, 10, 12);

async function inWorld(use: (desk: ArtifactDesk, failures: unknown[]) => Promise<void>): Promise<void> {
  await runInDurableObject(persons.get(persons.idFromName(`task-page-${crypto.randomUUID()}`)), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const failures: unknown[] = [];
    const desk = new ArtifactDesk({
      store: store.artifacts,
      now: () => AT,
      ready: () => true,
      ops: new Allowance(100),
      broadcast: () => undefined,
      sendTo: () => undefined,
      rekey: () => undefined,
      failed: (error) => void failures.push(error),
      log: () => undefined,
    });
    await use(desk, failures);
  });
}

const task = { key: "run:r1", thread: () => undefined, owners: () => true, outside: () => false };

/** A message of the task `r1`, which started in the turn `t1`: its reply or a later word. */
function ofTask(seq: number, text: string): MessageFrame {
  return { type: "message", seq, at: AT, from: "sylo", text, messageId: `m${seq}`, runId: "r1", turn: "t1" };
}

function cardsOn(frame: ServerFrame | undefined): readonly { readonly id: string; readonly seq?: number }[] | undefined {
  return frame?.type === "message" && frame.from === "sylo" ? frame.artifacts : undefined;
}

describe("a page a task made", () => {
  it("is carried by the task's reply, still there when the frames are replayed after a reload, and by no later message of the run", async () => {
    await inWorld(async (desk, failures) => {
      const page = await desk.documentsFor(task).write({ title: "How a mortgage works", text: "x", append: false, more: false });
      // The reply is the first message of the run after the write: it carries the card at its own seq.
      const reply = desk.cardsFor(ofTask(5, "Your Sylo wrote it up: How a mortgage works."));
      expect(cardsOn(reply)).toEqual([expect.objectContaining({ id: page.entry.id, seq: 5 })]);
      // A second message of the run carries none.
      expect(cardsOn(desk.cardsFor(ofTask(6, "One more thing.")))).toBeUndefined();
      await new Promise((resolve) => setTimeout(resolve, 20));
      // A reload replays the stored frames: the reply has its card, the later message none.
      const replayed = await desk.hydrate([ofTask(5, "Your Sylo wrote it up: How a mortgage works."), ofTask(6, "One more thing.")]);
      expect(cardsOn(replayed[0])?.map((ref) => ref.id)).toEqual([page.entry.id]);
      expect(cardsOn(replayed[1])).toBeUndefined();
      expect(failures).toEqual([]);
    });
  });

  it("is not taken by the turn that started the task: that turn's own message carries nothing of the task's", async () => {
    await inWorld(async (desk) => {
      const page = await desk.documentsFor(task).write({ title: "How a mortgage works", text: "x", append: false, more: false });
      const own: MessageFrame = { type: "message", seq: 4, at: AT, from: "sylo", text: "On it.", messageId: "m4", turn: "t1" };
      expect(cardsOn(desk.cardsFor(own))).toBeUndefined();
      expect(cardsOn(desk.cardsFor(ofTask(5, "Done.")))).toEqual([expect.objectContaining({ id: page.entry.id, seq: 5 })]);
    });
  });
});
