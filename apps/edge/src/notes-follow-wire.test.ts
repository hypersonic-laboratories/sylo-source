// What a device and an import's stored status hold after any change to a note (docs/architecture/mepedia.md, "An import's status"): the shared
// session against a dev user's Sylo, in workerd. Whatever changes a fact, by hand or as the side of another change, the notes' record of it is told once, and the devices,
// the Sources rows and every import's stored counts follow: after each step the stored `counts` of every import equal what `importCounts` reads from the notes the server
// keeps, and what a device holds equals what the server lists.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Source } from "@sylo/loop/sources";
import { decodeServerFrame } from "@sylo/protocol/client/codec";
import { type ChatEvent, ChatSession, type Step } from "@sylo/protocol/client/session";
import { describe, expect, it, vi } from "vitest";
import { importBrought, importCounts } from "./import-brought.ts";
import { doneReading, statusOf } from "./import-status-rig.ts";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

vi.mock("./turn-host.ts", () => ({ turnModel: () => undefined, labelModel: () => undefined }));

const WAIT_MS = 20_000;
const QUEUED_PING = '{ "v": 1, "type": "ping" }';
const PING = /"type":\s*"ping"/;
const PONG = /"type":\s*"pong"/;

/** A device that speaks through the shared session, as the app does. */
class Client {
  readonly device: Device;
  readonly session: ChatSession;
  readonly events: ChatEvent[] = [];
  /** Every frame the device sent, in order. */
  readonly sent: string[] = [];
  #taken = 0;
  #pings = 0;

  constructor(device: Device) {
    this.device = device;
    let next = 0;
    this.session = new ChatSession({
      afterSeq: 0,
      client: "test/1.0",
      newId: () => {
        next += 1;
        return `id-${next}`;
      },
    });
    this.apply(this.session.connected());
  }

  apply(step: Step): void {
    for (const wire of step.frames) {
      this.device.sendText(wire);
      this.sent.push(wire);
      this.#pings += PING.test(wire) ? 1 : 0;
    }
    this.events.push(...step.events);
  }

  /** Gives the session everything your Sylo sent, in order, and sends what it answers, until it answers nothing more. */
  async settle(): Promise<void> {
    for (;;) {
      const sent = this.sent.length;
      this.device.sendText(QUEUED_PING);
      this.#pings += 1;
      await vi.waitFor(
        () => {
          if (this.device.texts.filter((text) => PONG.test(text)).length < this.#pings) {
            throw new Error("pings unanswered");
          }
        },
        { timeout: WAIT_MS },
      );
      for (; this.#taken < this.device.texts.length; this.#taken++) {
        const text = this.device.texts[this.#taken] ?? "";
        if (decodeServerFrame(text).ok) {
          this.apply(this.session.received(text));
        }
      }
      if (this.sent.length === sent) {
        return;
      }
    }
  }

  /** The `notes_list` frames sent so far. */
  get lists(): number {
    return this.sent.filter((wire) => wire.includes('"notes_list"')).length;
  }

  /** Lists every note again, paging in the older ones. */
  async listAllAgain(): Promise<void> {
    this.apply(this.session.listNotes());
    await this.settle();
    while (this.session.notes.more) {
      this.apply(this.session.moreNotes());
      await this.settle();
    }
  }

  get held(): { readonly note: number; readonly text: string; readonly faded: boolean }[] {
    return this.session.notes.notes.map(({ note, text, faded }) => ({ note, text, faded: faded === true }));
  }

  /** The note this device holds with these words, at the version it holds. */
  noteOf(text: string): { readonly note: number; readonly version: number } {
    const found = this.session.notes.notes.find((each) => each.text === text);
    if (found === undefined) {
      throw new Error(`the device holds no note saying "${text}"`);
    }
    return { note: found.note, version: found.version };
  }

  /** What the device holds, as the server lists it: id, version and whether archived, in id order. */
  get holds(): string[] {
    return this.session.notes.notes.map(({ note, version, faded }) => `${note}@${version}${faded === true ? " faded" : ""}`).toSorted();
  }
}

async function client(name: string): Promise<Client> {
  const made = new Client(await connect(name));
  await made.settle();
  return made;
}

type Kept = {
  readonly id: number;
  readonly faded?: boolean;
  readonly sources?: readonly { readonly source: string }[];
  readonly text: string;
  readonly version: number;
};

/** The notes the server keeps, and the import sources (oldest first) as stored, read from a store over the Sylo's storage. */
function server(name: string): Promise<{ readonly notes: readonly Kept[]; readonly imports: readonly string[]; readonly sources: readonly Source[] }> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const sources = (await store.sources.list({ limit: 50, kind: "import" })).toSorted((a, b) => a.at - b.at);
    return { notes: await store.notes.list({ limit: 5000 }), imports: sources.map((source) => source.source), sources };
  });
}

/** Y's facts replace two of X's, as the nightly merge does when a later import says otherwise: archived `changed`, behind them. */
function archive(name: string, newer: readonly (readonly [number, number])[]): Promise<void> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const { notes } = new PlainStore(state.storage, "local");
    const kept = await notes.list({ limit: 5000 });
    const shown = kept.map(({ id, version }) => ({ id, version }));
    const done = await notes.merge({ shown, same: [], newer: newer.map(([now, was]) => [now, was]), into: [] }, Date.now());
    expect(done).toMatchObject({ outcome: "done", archived: newer.length });
  });
}

/** The imports' readings done and their stored status the settled one for the notes as they stand, so a later disagreement is a change that was not followed. */
function settled(name: string): Promise<void> {
  return runInDurableObject(syloStub(env, name), async (_instance, state) => {
    const store = new PlainStore(state.storage, "local");
    const counts = importCounts(await store.notes.list({ limit: 5000 }));
    for (const source of await store.sources.list({ limit: 50, kind: "import" })) {
      if (source.state === "forgotten") {
        continue;
      }
      const extraction = doneReading();
      const here = counts.get(source.source);
      const status = statusOf({ state: "kept", from: "chatgpt", extraction }, { facts: here?.facts ?? 0, again: here?.again ?? 0 });
      expect(await store.sources.amend(source.source, { extraction, status })).toBeDefined();
    }
  });
}

/**
 * After a step: every import's stored counts are the notes' (`importCounts`), a forgotten one is forgotten, and, once the device has been given what the Sylo sent, it holds
 * the notes as the server lists them. The first is waited for: the status settles after the step's answer.
 */
async function check(device: Client, name: string, step: string): Promise<void> {
  await vi.waitFor(
    async () => {
      const now = await server(name);
      const truth = importCounts(now.notes);
      for (const source of now.sources) {
        if (source.state === "forgotten") {
          expect(source.status?.phase, `${step}: ${source.source} is forgotten`).toBe("forgotten");
          continue;
        }
        const here = truth.get(source.source);
        const stored = { facts: source.status?.counts?.facts ?? 0, again: source.status?.counts?.again ?? 0 };
        expect(stored, `${step}: the stored counts of ${source.source}`).toEqual({ facts: here?.facts ?? 0, again: here?.again ?? 0 });
      }
    },
    { timeout: 5000 },
  );
  await device.settle();
  const kept = (await server(name)).notes.map(({ id, version, faded }) => `${id}@${version}${faded === true ? " faded" : ""}`).toSorted();
  expect(device.holds, `${step}: what the device holds`).toEqual(kept);
}

const X_LINES = ["X teaches chemistry", "X lives in Leeds", "X has a dog named Biscuit", "X plays the oboe", "X likes tea"];
const Y_LINES = ["Y taught chemistry until October", "Y moved to York", "Y took up the cello"];

/** X (5 facts) then Y (3), Y's first two replacing X's first two (archived, `changed`); both readings done and both statuses settled; the device listing everything. */
async function twoImports(name: string): Promise<{ readonly device: Client; readonly x: string; readonly y: string }> {
  const device = await client(name);
  device.apply(device.session.importNotes("op-x", "batch-x", "chatgpt", X_LINES));
  await device.settle();
  await vi.waitFor(async () => expect((await server(name)).imports).toHaveLength(1));
  device.apply(device.session.importNotes("op-y", "batch-y", "chatgpt", Y_LINES));
  await device.settle();
  const { notes, imports } = await server(name);
  const [x, y] = imports as [string, string];
  expect(notes).toHaveLength(8);
  const byText = (text: string): number => notes.find((note) => note.text === text)?.id ?? -1;
  await archive(name, [
    [byText("Y taught chemistry until October"), byText("X teaches chemistry")],
    [byText("Y moved to York"), byText("X lives in Leeds")],
  ]);
  await settled(name);
  await device.listAllAgain();
  expect(device.held.filter((note) => note.faded)).toHaveLength(2);
  expect(importBrought((await server(name)).notes, x)).toBe(3);
  return { device, x, y };
}

describe("every change to a fact is followed by the devices, the Sources rows and the imports' counts", () => {
  it("holds the counts and the list through a delete by hand, its undo, a fade, an unfade, an edit and an addition", async () => {
    const name = "notes-follow-wire-steps";
    const { device } = await twoImports(name);
    const store = device.session.notes.store ?? "";
    await check(device, name, "baseline");
    let ops = 0;
    const step = async (label: string, act: () => Step): Promise<void> => {
      const before = (await server(name)).notes.map(({ id, version }) => `${id}@${version}`).toSorted();
      ops += 1;
      device.apply(act());
      await device.settle();
      await vi.waitFor(async () =>
        expect((await server(name)).notes.map(({ id, version }) => `${id}@${version}`).toSorted(), `${label}: the step changed the notes`).not.toEqual(before),
      );
      await check(device, name, label);
    };

    // (1) The person holds "Hold to forget" on Y's fact that replaced X's: the removal brings X's back current, which only the store's own record names.
    const y1 = device.noteOf("Y taught chemistry until October");
    await step("(1) delete by hand", () => device.session.removeNotes(`op-rm-${ops}`, store, { notes: [y1] }));
    // (2) And puts it back.
    await step("(2) put back", () => device.session.restoreNote(`op-restore-${ops}`, store, y1.note, { text: "Y taught chemistry until October" }));
    // (3) A fade and (4) its undo change no citation.
    const x3 = device.noteOf("X has a dog named Biscuit");
    await step("(3) fade", () => device.session.editNote(`op-fade-${ops}`, store, x3.note, x3.version, { faded: true }));
    const faded = device.noteOf("X has a dog named Biscuit");
    await step("(4) unfade", () => device.session.editNote(`op-unfade-${ops}`, store, faded.note, faded.version, { faded: false }));
    // (5) New words, (6) a new fact.
    const x4 = device.noteOf("X plays the oboe");
    await step("(5) edit", () => device.session.editNote(`op-edit-${ops}`, store, x4.note, x4.version, { text: "X plays the oboe and the flute" }));
    await step("(6) add", () => device.session.addNote(`op-add-${ops}`, "X has a sister named Ada"));
  }, 60_000);

  it("holds them through forgetting an import, an import removed by its batch, and forgetting another", async () => {
    const name = "notes-follow-wire-forget";
    const { device, x, y } = await twoImports(name);
    const store = device.session.notes.store ?? "";
    await check(device, name, "baseline");

    // Forgetting Y brings X's two facts back (the case import-respec-5 found); the frame names the source alone and the devices list again.
    const listsBefore = device.lists;
    device.apply(device.session.forgetSource("op-forget-y", store, y, 3));
    await device.settle();
    expect(device.lists).toBeGreaterThan(listsBefore);
    expect(device.events).toContainEqual({ kind: "notes", forgotten: { source: y }, store });
    const after = await server(name);
    expect(after.notes.filter((note) => note.faded === true)).toEqual([]);
    expect(device.held.filter((note) => note.faded)).toEqual([]);
    expect(device.held.filter((note) => !note.faded)).toHaveLength(importBrought(after.notes, x));
    expect(importBrought(after.notes, x)).toBe(5);
    expect(device.held.map((note) => note.note).toSorted()).toEqual(after.notes.map((note) => note.id).toSorted());
    await check(device, name, "forget Y");

    // A third import, settled, then removed by its batch: its counts go to none.
    device.apply(device.session.importNotes("op-z", "batch-z", "chatgpt", ["Z is a morning person", "Z keeps bees"]));
    await device.settle();
    await vi.waitFor(async () => expect((await server(name)).imports).toHaveLength(3));
    await settled(name);
    await check(device, name, "import Z");
    device.apply(device.session.removeNotes("op-rm-z", store, { batch: "batch-z" }));
    await device.settle();
    await check(device, name, "remove Z by batch");

    // Forgetting X takes its facts; Z's counts stay none and Y stays forgotten.
    device.apply(device.session.forgetSource("op-forget-x", store, x, 5));
    await device.settle();
    await check(device, name, "forget X");
  }, 60_000);
});
