// Filing what your Sylo kept, in workerd: a note your Sylo kept in a turn or a run naming no subject ("Their wife is Sara") is filed once
// that work has ended, by the same one-pass filing an import's lines get (client protocol, rule 151), so the wife becomes a person page
// even when the model left `--about` off. Which notes qualify, one pass over all that wait, nothing sent twice, a note the person or your
// Sylo gave subjects to (or changed at all) never filed over, and no count or cap of its own. The model here is scripted.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { CLAIMED_INSTRUCTION } from "@sylo/loop/claimed";
import { OWN_STATE_INSTRUCTION } from "@sylo/loop/note-own-state";
import type { KeepingRead, NoteStore } from "@sylo/loop/store";
import { readingModel } from "@sylo/loop/testing";
import { LABELS_MINOR, type NoteFrame, PERSON_NAME_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import type { LabelAnswer, LabelModel } from "./note-labels.ts";
import { MAX_UNFILED, NotesDesk, type NotesHost } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";
import { keptByKeeper } from "./test-kept.ts";
import { apart } from "./test-label.ts";

const wire = vi.hoisted(() => ({ turn: undefined as StreamFn | undefined, label: undefined as LabelModel | undefined }));
// The object's turns and its filing call pretend models instead of the network.
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.turn, labelModel: () => apart(wire.label) }));

afterEach(() => {
  wire.turn = undefined;
  wire.label = undefined;
});

const AT = Date.UTC(2026, 9, 14, 12, 0, 0);
// A turn keeps a fact with the person as a token (never "you" or their name, which the notes refuse), and the notes read it back as "the person" while no name is held.
const PERSON_NAME = expect.stringMatching(/^the person's name is Hamed\.?$/iu);
const PERSON_WIFE = expect.stringMatching(/^the person's wife is Sara\.?$/iu);
const PERSON_SKATER = expect.stringMatching(/^the person is a skater\.?$/iu);

/** A line of the model's answer: the line's number in the call, and what it proposes. */
type Proposal = readonly [number, readonly { readonly name: string; readonly kind: string }[]];

/** The lines a call's user message holds, read back from their fence. */
function linesOf(user: string): string[] {
  const match = user.match(/<lines>\n(.*)\n<\/lines>$/su);
  if (match === null) {
    throw new Error("the user message holds no fenced lines");
  }
  return JSON.parse(match[1] ?? "") as string[];
}

/** An answer of the shape asked for. */
function answer(...proposals: Proposal[]): LabelAnswer {
  return { text: JSON.stringify({ lines: proposals.map(([n, about]) => ({ n, about })) }), costUsd: 0.0004 };
}

/** A pretend model that answers each call by `reply`, and keeps the lines each was asked about. */
function pretend(reply: (lines: string[], call: number) => LabelAnswer | Promise<LabelAnswer>): {
  readonly model: LabelModel;
  readonly asked: string[][];
} {
  const asked: string[][] = [];
  return {
    asked,
    model: async ({ user }) => {
      // A note kept in a turn is also read for its own slot when it is kept: that call is not the batch's, and gives no slot.
      if (user.startsWith("New note:")) {
        return { text: "{}", costUsd: 0 };
      }
      const lines = linesOf(user);
      asked.push(lines);
      return reply(lines, asked.length);
    },
  };
}

/** A model that files every line naming `name` under that person. */
function filingPeople(...names: string[]): ReturnType<typeof pretend> {
  return pretend((lines) =>
    answer(
      ...lines.flatMap((line, at): Proposal[] => {
        const named = names.filter((name) => line.includes(name));
        return named.length === 0 ? [] : [[at + 1, named.map((name) => ({ name, kind: "person" }))]];
      }),
    ),
  );
}

interface Seen {
  readonly sent: ServerFrame[];
  readonly logs: string[];
  readonly failed: unknown[];
  readonly work: Promise<unknown>[];
  readonly storage: DurableObjectStorage;
  /** The person's own name as the profile holds it: none unless a test sets one. */
  readonly person: { name?: string };
}

/** Every filing started so far, ended, and those it started too. */
async function settled(seen: Seen): Promise<void> {
  let count = -1;
  while (count !== seen.work.length) {
    count = seen.work.length;
    await Promise.all(seen.work);
  }
}

/** The notes as a sealed store holds them: while `lock.on`, every read and write throws as one with no keys does. */
function lockable(notes: NoteStore, lock: { on: boolean }): NoteStore {
  return new Proxy(notes, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") {
        return value;
      }
      // the record of changes is read in memory, whether or not the keys are there
      if (key === "changes") {
        return () => Reflect.apply(value, target, []);
      }
      return async (...args: unknown[]) => {
        if (lock.on) {
          throw new SealedStoreLocked();
        }
        return Reflect.apply(value, target, args);
      };
    },
  });
}

/** A desk over a plaintext store in `name`'s storage, filing with `model`, with what it sends, logs and reports collected. */
async function withDesk<T>(
  name: string,
  model: LabelModel | undefined,
  run: (desk: NotesDesk, seen: Seen, notes: NoteStore, restarted: () => NotesDesk) => Promise<T>,
  lock: { on: boolean } = { on: false },
): Promise<T> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const seen: Seen = { sent: [], logs: [], failed: [], work: [], storage: state.storage, person: {} };
    const setting: KeepingRead = { state: "default" };
    const notes = lockable(new PlainStore(state.storage, "local").notes, lock);
    const host: NotesHost = {
      log: (event: LogEvent, fields: LogFields) => seen.logs.push(JSON.stringify({ event, ...fields })),
      storage: state.storage,
      notes,
      keeping: async () => setting,
      now: () => Date.now(),
      ready: () => true,
      broadcast: (frame) => seen.sent.push(frame),
      sendTo: (_socket, frame) => seen.sent.push(frame),
      rekey: () => undefined,
      serialize: (task) => task(),
      changed: () => undefined,
      failed: (error) => seen.failed.push(error),
      labeller: () => model,
      personName: () => seen.person.name,
      keepAlive: (work) => seen.work.push(work),
    };
    // A desk anew over the same storage: the object as it is after a restart, or after it slept and woke.
    return run(keptByKeeper(new NotesDesk(host)), seen, notes, () => keptByKeeper(new NotesDesk(host)));
  });
}

function socket(): WebSocket {
  return {} as WebSocket;
}

/** `turns` ended, and a pass asked for, as the object does once a turn ends. */
function endTurns(desk: NotesDesk, ...turns: string[]): void {
  for (const turn of turns) {
    desk.ended({ turn });
  }
  desk.fileKept();
}

/** A turn's notes as its commands reach them. */
function turnNotes(desk: NotesDesk, turn: string, thread?: string) {
  // `addsBeside`: these tests count what is filed, so no note of the same slot ("Note number 5") may stand in for another.
  return desk.announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "turn", turn, thread: () => thread, seq: () => 3, addsBeside: true });
}

/** Each kept note's words and subjects, oldest first. */
async function filedOf(notes: NoteStore): Promise<[string, string[]][]> {
  const kept = await notes.list({ limit: 2000 });
  return kept.toReversed().map((note) => [note.text, (note.about ?? []).map(({ name, kind }) => `${kind}:${name}`)]);
}

function changesOf(frames: readonly ServerFrame[]): NoteFrame[] {
  return frames.filter((frame): frame is NoteFrame => frame.type === "note");
}

describe("filing the notes your Sylo kept naming no subject", () => {
  it("files a turn's notes once it ends: the wife becomes a person, and what is about the person alone stays on You", async () => {
    const { model, asked } = filingPeople("Sara");
    await withDesk("file-kept-wife", model, async (desk, seen, notes) => {
      const turn = turnNotes(desk, "turn-1", "side-1");
      await turn.add("Their name is Hamed", AT, { outside: false, by: "sylo" });
      await turn.add("Their wife is Sara", AT + 1, { outside: false, by: "sylo" });
      await turn.add("They skate", AT + 2, { outside: false, by: "sylo" });
      // Nothing is sent while the turn goes on.
      expect(asked).toEqual([]);
      seen.sent.length = 0;

      endTurns(desk, "turn-1");
      await settled(seen);

      expect(asked).toEqual([["Their name is Hamed", "Their wife is Sara", "They skate"]]);
      expect(await filedOf(notes)).toEqual([
        ["Their name is Hamed", []],
        ["Their wife is Sara", ["person:Sara"]],
        ["They skate", []],
      ]);
      // Told as the turn's own change, in the turn's thread, and as a quiet one: it left the words as they were, so it names no turn and holds no words before (no receipt is made of it).
      const told = changesOf(seen.sent);
      expect(told).toHaveLength(1);
      expect(told[0]).toMatchObject({ note: 2, version: 2, by: "sylo", cause: "turn", thread: "side-1", about: [{ name: "Sara", kind: "person" }] });
      expect(told[0]?.turn).toBeUndefined();
      expect(told[0]?.was).toBeUndefined();
      expect(seen.sent.at(-1)).toMatchObject({ type: "notes", count: 3 });
      // The log holds counts alone.
      const logged = seen.logs.filter((line) => line.includes('"notes.file_kept"'));
      expect(logged).toHaveLength(1);
      expect(JSON.parse(logged[0] ?? "{}")).toMatchObject({ outcome: "done", waiting: 3, lines: 3, calls: 1, filed: 1, subjects: 1, missed: 0 });
      expect(seen.logs.join("\n")).not.toMatch(/Sara|Hamed|skate/u);
      expect(seen.failed).toEqual([]);
    });
  });

  it('never files a note under the person once their name is held: "Hamed\'s wife is Sara" lands on Sara alone', async () => {
    const { model, asked } = filingPeople("Hamed", "Sara");
    await withDesk("file-kept-not-you", model, async (desk, seen, notes) => {
      seen.person.name = "Hamed Rahimi";
      const turn = turnNotes(desk, "turn-1");
      await turn.add("Hamed's wife is Sara", AT, { outside: false, by: "sylo" });
      await turn.add("Hamed skates", AT + 1, { outside: false, by: "sylo" });
      endTurns(desk, "turn-1");
      await settled(seen);
      expect(asked).toEqual([["Hamed's wife is Sara", "Hamed skates"]]);
      expect(await filedOf(notes)).toEqual([
        ["Hamed's wife is Sara", ["person:Sara"]],
        // About the person alone: it stays on You.
        ["Hamed skates", []],
      ]);
      expect(seen.logs.map((line) => JSON.parse(line) as Record<string, unknown>).find(({ event }) => event === "notes.file_kept")).toMatchObject({
        filed: 1,
        dropped: 2,
      });
      expect(seen.logs.join("\n")).not.toContain("Hamed");
    });
  });

  it("tells a run's note filed as the run's change", async () => {
    const { model } = filingPeople("Ana");
    await withDesk("file-kept-run", model, async (desk, seen) => {
      await desk
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "run", runId: "run-7", thread: () => undefined })
        .add("Ana's flight lands at 6", AT, { outside: false, by: "sylo" });
      seen.sent.length = 0;
      desk.ended({ runId: "run-7" });
      desk.fileKept();
      await settled(seen);
      const told = changesOf(seen.sent);
      expect(told).toHaveLength(1);
      // A quiet change: it names its cause and thread, and neither a turn nor the run's number.
      expect(told[0]).toMatchObject({ cause: "run", about: [{ name: "Ana", kind: "person" }] });
      expect(told[0]?.turn).toBeUndefined();
    });
  });

  it("sends only your Sylo's notes kept naming no subject and untouched since: never one with subjects, a device's, an import's, or one changed", async () => {
    const { model, asked } = filingPeople("Ana", "Bo", "Cy", "Di", "Ed");
    await withDesk("file-kept-which", model, async (desk, seen, notes) => {
      const turn = turnNotes(desk, "turn-1");
      // 1: your Sylo named its subject itself.
      await turn.add("Ana likes tea", AT, { outside: false, by: "sylo", about: [{ name: "Ana", kind: "person" }] });
      // 2: kept about nothing, then the person filed it under someone else.
      await turn.add("Bo and Cy came over", AT + 1, { outside: false, by: "sylo" });
      // 3: kept about nothing, then the person took its subjects away again: a change all the same, so it is never filed over.
      await turn.add("Cy called", AT + 2, { outside: false, by: "sylo" });
      // 4: kept about nothing, and your Sylo changed its words in a later step of the turn.
      await turn.add("Di's birthday is soon", AT + 3, { outside: false, by: "sylo" });
      // 5: the one that is filed.
      await turn.add("Ed fixed the sink", AT + 4, { outside: false, by: "sylo" });
      // A device's own note and an import's lines are not your Sylo's to file here.
      await desk.op(socket(), { type: "note_add", opId: "add-1", text: "Ana and Bo at the park" });
      await desk.op(socket(), { type: "notes_import", opId: "import-1", batch: "batch-1", from: "paste", lines: ["Di at work"] });

      await desk.op(socket(), { type: "note_edit", opId: "edit-2", store: desk.marker(), note: 2, version: 1, about: [{ name: "Cy", kind: "person" }] });
      await desk.op(socket(), { type: "note_edit", opId: "edit-3a", store: desk.marker(), note: 3, version: 1, about: [{ name: "Cy", kind: "person" }] });
      await desk.op(socket(), { type: "note_edit", opId: "edit-3b", store: desk.marker(), note: 3, version: 2, about: [] });
      await turn.edit(4, 1, { text: "Di's birthday is on Friday" }, AT + 5, "sylo");

      endTurns(desk, "turn-1");
      await settled(seen);

      expect(asked).toEqual([["Ed fixed the sink"]]);
      expect(await filedOf(notes)).toEqual([
        ["Ana likes tea", ["person:Ana"]],
        ["Bo and Cy came over", ["person:Cy"]],
        ["Cy called", []],
        ["Di's birthday is on Friday", []],
        ["Ed fixed the sink", ["person:Ed"]],
        ["Ana and Bo at the park", []],
        ["Di at work", []],
      ]);
    });
  });

  it("leaves a turn's notes waiting while it goes on, and files them once it has ended", async () => {
    const { model, asked } = filingPeople("Ana", "Bo");
    await withDesk("file-kept-going", model, async (desk, seen, notes) => {
      await turnNotes(desk, "turn-1").add("Ana called", AT, { outside: false, by: "sylo" });
      await turnNotes(desk, "turn-2").add("Bo called", AT + 1, { outside: false, by: "sylo" });
      // turn-1 ended; turn-2 goes on, and may still change its note
      endTurns(desk, "turn-1");
      await settled(seen);
      expect(asked).toEqual([["Ana called"]]);
      endTurns(desk, "turn-2");
      await settled(seen);
      expect(asked).toEqual([["Ana called"], ["Bo called"]]);
      expect((await filedOf(notes)).map(([, about]) => about)).toEqual([["person:Ana"], ["person:Bo"]]);
    });
  });

  it("passes over a note the person filed while its call was on its way, and keeps their subjects", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calling: () => void = () => undefined;
    const called = new Promise<void>((resolve) => {
      calling = resolve;
    });
    const { model } = pretend(async () => {
      calling();
      await held;
      return answer([1, [{ name: "Sara", kind: "person" }]]);
    });
    await withDesk("file-kept-meanwhile", model, async (desk, seen, notes) => {
      await turnNotes(desk, "turn-1").add("Their wife is Sara", AT, { outside: false, by: "sylo" });
      endTurns(desk, "turn-1");
      await called;
      await desk.op(socket(), { type: "note_edit", opId: "edit-1", store: desk.marker(), note: 1, version: 1, about: [{ name: "Sara", kind: "pet" }] });
      release();
      await settled(seen);
      expect(await filedOf(notes)).toEqual([["Their wife is Sara", ["pet:Sara"]]]);
      expect(JSON.parse(seen.logs.find((line) => line.includes('"notes.file_kept"')) ?? "{}")).toMatchObject({ skipped: 1, filed: 0 });
    });
  });

  it("files what every ended turn kept in one pass, and what is kept while a pass goes in one more after it", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { model, asked } = pretend(async (lines, call) => {
      if (call === 1) {
        await held;
      }
      return answer(...lines.map((line, at): Proposal => [at + 1, [{ name: line.split(" ")[0] ?? "", kind: "person" }]]));
    });
    await withDesk("file-kept-batched", model, async (desk, seen, notes) => {
      await turnNotes(desk, "turn-1").add("Ana called", AT, { outside: false, by: "sylo" });
      await turnNotes(desk, "turn-2").add("Bo called", AT + 1, { outside: false, by: "sylo" });
      endTurns(desk, "turn-1", "turn-2");
      // Another turn ends while the first pass waits on its call: its note waits for the next pass, which runs once.
      await turnNotes(desk, "turn-3").add("Cy called", AT + 2, { outside: false, by: "sylo" });
      endTurns(desk, "turn-3");
      await turnNotes(desk, "turn-4").add("Di called", AT + 3, { outside: false, by: "sylo" });
      endTurns(desk, "turn-4");
      release();
      await settled(seen);

      expect(asked).toEqual([
        ["Ana called", "Bo called"],
        ["Cy called", "Di called"],
      ]);
      expect((await filedOf(notes)).map(([, about]) => about)).toEqual([["person:Ana"], ["person:Bo"], ["person:Cy"], ["person:Di"]]);
      // Each kept with the name of the turn that kept it, and each filing told as that turn's change without naming one (a quiet change, no receipt).
      const told = changesOf(seen.sent);
      expect(told.filter((frame) => frame.version === 1).map((frame) => frame.turn)).toEqual(["turn-1", "turn-2", "turn-3", "turn-4"]);
      expect(told.filter((frame) => frame.version === 2).map((frame) => [frame.cause, frame.turn])).toEqual(Array(4).fill(["turn", undefined]));
    });
  });

  it("never sends a note again: not one the model said is about nothing, not one a failed call missed, not after a restart", async () => {
    const { model, asked } = pretend((_lines, call) => (call === 1 ? answer() : { costUsd: 0 }));
    await withDesk("file-kept-once", model, async (desk, seen, notes, restarted) => {
      await turnNotes(desk, "turn-1").add("They like quiet mornings", AT, { outside: false, by: "sylo" });
      endTurns(desk, "turn-1");
      await settled(seen);
      await turnNotes(desk, "turn-2").add("Something went wrong", AT + 1, { outside: false, by: "sylo" });
      endTurns(desk, "turn-2");
      await settled(seen);
      expect(asked).toEqual([["They like quiet mornings"], ["Something went wrong"]]);

      desk.fileKept();
      restarted().fileKept();
      await settled(seen);
      expect(asked).toHaveLength(2);
      expect((await filedOf(notes)).map(([, about]) => about)).toEqual([[], []]);
    });
  });

  it("files after a restart what was kept before it", async () => {
    const { model, asked } = filingPeople("Sara");
    await withDesk("file-kept-restart", model, async (desk, seen, notes, restarted) => {
      await turnNotes(desk, "turn-1").add("Their wife is Sara", AT, { outside: false, by: "sylo" });
      endTurns(restarted(), "turn-1");
      await settled(seen);
      expect(asked).toHaveLength(1);
      expect(await filedOf(notes)).toEqual([["Their wife is Sara", ["person:Sara"]]]);
    });
  });

  it("files nothing kept under another store's marker", async () => {
    const { model, asked } = filingPeople("Sara");
    await withDesk("file-kept-marker", model, async (desk, seen, notes) => {
      await turnNotes(desk, "turn-1").add("Their wife is Sara", AT, { outside: false, by: "sylo" });
      await desk.renew();
      endTurns(desk, "turn-1");
      await settled(seen);
      expect(asked).toEqual([]);
      expect(await filedOf(notes)).toEqual([["Their wife is Sara", []]]);
    });
  });

  it("reads nothing where no model is configured, and leaves nothing waiting", async () => {
    await withDesk("file-kept-no-model", undefined, async (desk, seen, notes) => {
      await turnNotes(desk, "turn-1").add("Their wife is Sara", AT, { outside: false, by: "sylo" });
      seen.sent.length = 0;
      endTurns(desk, "turn-1");
      await settled(seen);
      expect(seen.sent).toEqual([]);
      expect(seen.storage.kv.get("notes.unfiled")).toBeUndefined();
      expect(await filedOf(notes)).toEqual([["Their wife is Sara", []]]);
    });
  });

  // Breaks if your Sylo's own filing counts its calls a day or a pass again: the account's guard its model is built on is the one limit.
  it("keeps no count of its own: a day's record left by an older Sylo and a pass past 0.25 USD hold back no note", async () => {
    const { model, asked } = pretend(() => ({ ...answer(), costUsd: 0.25 }));
    await withDesk("file-kept-no-count", model, async (desk, seen) => {
      const old = { since: Date.now(), calls: 150 };
      seen.storage.kv.put("notes.labelCalls", old);
      const turn = turnNotes(desk, "turn-1");
      for (let index = 0; index < 60; index += 1) {
        await turn.add(`Note number ${index}`, AT + index, { outside: false, by: "sylo" });
      }
      endTurns(desk, "turn-1");
      await settled(seen);
      expect(asked.map((lines) => lines.length)).toEqual([50, 10]);
      expect(JSON.parse(seen.logs.find((line) => line.includes('"notes.file_kept"')) ?? "{}")).toMatchObject({ outcome: "done", calls: 2, missed: 0 });
      // The older record is read by nothing and written by nothing.
      expect(seen.storage.kv.get("notes.labelCalls")).toEqual(old);
    });
  });

  it("files nothing of work that has not ended: a turn between its slices, a routine's run", async () => {
    const { model, asked } = filingPeople("Ana", "Bo", "Cy");
    await withDesk("file-kept-unended", model, async (desk, seen) => {
      await turnNotes(desk, "turn-1").add("Ana called", AT, { outside: false, by: "sylo" });
      await turnNotes(desk, "turn-2").add("Bo called", AT + 1, { outside: false, by: "sylo" });
      await desk
        .announcing({ source: () => LEGACY_SOURCE, outside: () => false, cause: "run", runId: "routine-run-1", thread: () => undefined })
        .add("Cy called", AT + 2, { outside: false, by: "sylo" });
      // turn-2 yielded to the next slice and the routine's run goes on: the pass turn-1's end asks for leaves their notes waiting
      endTurns(desk, "turn-1");
      await settled(seen);
      expect(asked).toEqual([["Ana called"]]);
      // A routine's run that ended is only marked, as its keys go with it: its notes go in the next pass.
      desk.ended({ runId: "routine-run-1" });
      await settled(seen);
      expect(asked).toHaveLength(1);
      endTurns(desk, "turn-2");
      await settled(seen);
      expect(asked).toEqual([["Ana called"], ["Bo called", "Cy called"]]);
    });
  });

  it("leaves the notes waiting while the store has no keys, and files them in a pass once it has", async () => {
    const { model, asked } = filingPeople("Sara");
    const lock = { on: false };
    await withDesk(
      "file-kept-locked",
      model,
      async (desk, seen, notes) => {
        await turnNotes(desk, "turn-1").add("Their wife is Sara", AT, { outside: false, by: "sylo" });
        lock.on = true;
        endTurns(desk, "turn-1");
        await settled(seen);
        expect(asked).toEqual([]);
        expect(JSON.parse(seen.logs.find((line) => line.includes('"notes.file_kept"')) ?? "{}")).toMatchObject({
          outcome: "refused",
          code: "no_keys",
          calls: 0,
        });
        lock.on = false;
        desk.fileKept();
        await settled(seen);
        expect(asked).toEqual([["Their wife is Sara"]]);
        expect(await filedOf(notes)).toEqual([["Their wife is Sara", ["person:Sara"]]]);
      },
      lock,
    );
  });

  it(`keeps at most ${MAX_UNFILED} notes waiting, the newest`, async () => {
    const { model, asked } = pretend(() => answer());
    await withDesk("file-kept-cap", model, async (desk, seen) => {
      const turn = turnNotes(desk, "turn-1");
      for (let index = 0; index < MAX_UNFILED + 5; index += 1) {
        await turn.add(`Note number ${index}`, AT + index, { outside: false, by: "sylo" });
      }
      endTurns(desk, "turn-1");
      await settled(seen);
      const sent = asked.flat();
      expect(sent).toHaveLength(MAX_UNFILED);
      expect(sent[0]).toBe("Note number 5");
      // What was let go is said, in counts alone.
      const over = seen.logs.filter((line) => line.includes('"notes.unfiled_over"')).map((line) => JSON.parse(line) as { dropped: number });
      expect(over.reduce((sum, line) => sum + line.dropped, 0)).toBe(5);
    });
  });
});

describe("a turn's notes filed in the person's own Sylo", () => {
  it("files the wife the model kept without --about once the turn ends, told to the device as the turn's change", { timeout: 40_000 }, async () => {
    const userId = "file kept end to end";
    const device = await connect(userId);
    await device.open(0, LABELS_MINOR);
    const filing = filingPeople("Sara");
    wire.label = filing.model;
    wire.turn = readingModel((_results, call) =>
      call === 1
        ? {
            commands: [
              'sylo note add --text "{user}\'s name is Hamed"',
              'sylo note add --text "{user}\'s wife is Sara"',
              'sylo note add --text "{user} is a skater"',
            ],
          }
        : { text: ["Got it."] },
    ).streamFn;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Remember: my name is Hamed, my wife is Sara, and I am a skater" });
    const { frame: filed } = await device.until((frame) => frame.type === "note" && frame.about !== undefined && frame.cause === "turn", 20_000);
    // A quiet change: the words stay as they were, so it holds no words before and names no turn (no receipt is made of it). The note it filed names its turn when it was kept.
    expect(filed).toMatchObject({ note: 2, about: [{ name: "Sara", kind: "person" }] });
    expect(filed.type === "note" ? filed.was : "a note").toBeUndefined();
    const kept = changesOf(device.arrivals.map(({ frame }) => frame)).find((frame) => frame.note === 2 && frame.version === 1);
    expect(kept?.turn).toBeDefined();
    expect(filing.asked).toEqual([[PERSON_NAME, PERSON_WIFE, PERSON_SKATER]]);
    const notes = await runInDurableObject(syloStub(env, userId), async (_instance, state) => filedOf(new PlainStore(state.storage, "local").notes));
    expect(notes).toEqual([
      [PERSON_NAME, []],
      [PERSON_WIFE, ["person:Sara"]],
      [PERSON_SKATER, []],
    ]);
  });
  it("files nothing under the person whose name the profile holds", { timeout: 40_000 }, async () => {
    const userId = "file kept not you end to end";
    const device = await connect(userId);
    await device.open(0, PERSON_NAME_MINOR);
    device.send({ type: "profile", name: "Pip", character: "hedgehog", personName: "Hamed" });
    await device.until((frame) => frame.type === "profile" && frame.personName === "Hamed", 10_000);
    const users: string[] = [];
    // A model that proposes the person under their own name too, which the notes must drop.
    const filing = pretend(() =>
      answer([
        1,
        [
          { name: "Hamed", kind: "person" },
          { name: "Sara", kind: "person" },
        ],
      ]),
    );
    wire.label = async (request) => {
      // The check of whether a reply tells of a change the turn's commands do not show is no call of the filing.
      if (request.system === CLAIMED_INSTRUCTION) {
        return { text: JSON.stringify({ unbacked: false }), costUsd: 0 };
      }
      // Nor is the check of whether a note is about Sylo's own working state, made when the note is added.
      if (request.system === OWN_STATE_INSTRUCTION) {
        return { text: JSON.stringify({ notes: [{ n: 1, own: false }] }), costUsd: 0 };
      }
      if (!request.user.startsWith("New note:")) {
        users.push(request.user);
      }
      return filing.model(request);
    };
    wire.turn = readingModel((_results, call) =>
      call === 1 ? { commands: [`sylo note add --text "{user}'s wife is Sara"`] } : { text: ["Got it."] },
    ).streamFn;
    device.send({ type: "send", clientMessageId: crypto.randomUUID(), text: "Remember my wife's name, Sara" });
    const { frame: filed } = await device.until((frame) => frame.type === "note" && frame.about !== undefined && frame.cause === "turn", 20_000);
    // (the seed kept the first notes, before this one)
    expect(filed).toMatchObject({ about: [{ name: "Sara", kind: "person" }] });
    expect(users[0]?.split("\n").slice(0, 3)).toEqual(["<person>", JSON.stringify("Hamed"), "</person>"]);
  });
});
