// An import task's filing when the keys go part way (client protocol, rule 300): the run stays as it is and the filing waits for the keys,
// whatever it filed before they went. Here the keys go once the first chunk is written: no call is made for the second (its answer couldn't be
// written), the run is not ended, and the task is still held for the keys coming back to carry on.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import type { ExternalRuns } from "@sylo/loop/runs";
import type { NoteStore } from "@sylo/loop/store";
import { describe, expect, it, vi } from "vitest";
import type { LabelModel } from "./note-labels.ts";
import { NotesDesk, type NotesHost } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { syloStub } from "./sylo.ts";

const wire = vi.hoisted(() => ({ turn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => wire.turn, labelModel: () => undefined }));

type When = "between chunks" | "while a chunk is written";

/** Whether the keys are held: the host's `ready` and the store both read it. */
interface Keys {
  held: boolean;
}

/** The notes as a sealed store without keys would answer: every write refused locked once the keys go, which they do after 50 writes, `when` says how. */
function keysGoing(plain: NoteStore, keys: Keys, when: When): NoteStore {
  let edits = 0;
  const edit = async (...args: Parameters<NoteStore["edit"]>): ReturnType<NoteStore["edit"]> => {
    const goes = edits === 50;
    if (!keys.held || (goes && when === "while a chunk is written")) {
      keys.held = false;
      edits += 1;
      throw new SealedStoreLocked();
    }
    const done = await plain.edit(...args);
    edits += 1;
    // Between the chunks: the first chunk's 50 lines are written, and the keys go before the next call.
    if (edits === 50 && when === "between chunks") {
      keys.held = false;
    }
    return done;
  };
  return new Proxy(plain, {
    get(target, prop) {
      if (prop === "edit") {
        return edit;
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

describe("an import task's filing when the keys go part way", () => {
  it.each([
    // Between the chunks: no call is made for the second, whose answer couldn't be written.
    { when: "between chunks" as When, calls: 1, again: 2 },
    // While the second chunk is written: its call was made, and its lines are sent again once the keys are back.
    { when: "while a chunk is written" as When, calls: 2, again: 3 },
  ])(
    "waits for the keys when they go $when: the run stays, the task is held, and the rest is filed once they come",
    async ({ when, calls: callsBefore, again }) => {
      await runInDurableObject(syloStub(env, `import-filing-keys-${when.replaceAll(" ", "-")}`), async (_instance, state) => {
        const keys: Keys = { held: true };
        const plain = new PlainStore(state.storage, "local").notes;
        const notes = keysGoing(plain, keys, when);
        let calls = 0;
        const model: LabelModel = async ({ user }) => {
          calls += 1;
          const lines = JSON.parse(user.match(/<lines>\n(.*)\n<\/lines>$/su)?.[1] ?? "[]") as string[];
          return { text: JSON.stringify({ lines: lines.map((_line, at) => ({ n: at + 1, about: [{ name: "Sara", kind: "person" }] })) }), costUsd: 0.0004 };
        };
        const going = new Set<string>();
        const ended: [string, string][] = [];
        const runs: ExternalRuns = {
          open: async ({ runId }) => {
            going.add(runId);
            return true;
          },
          step: async () => undefined,
          hold: async () => undefined,
          end: async (runId, outcome) => {
            going.delete(runId);
            ended.push([runId, outcome]);
          },
          stop: async (runId) => {
            going.delete(runId);
          },
          has: (runId) => going.has(runId),
        } as ExternalRuns;
        const work: Promise<unknown>[] = [];
        const host: NotesHost = {
          storage: state.storage,
          notes,
          keeping: async () => ({ state: "default" }),
          now: () => Date.now(),
          ready: () => keys.held,
          broadcast: () => undefined,
          sendTo: () => undefined,
          rekey: () => undefined,
          serialize: (task) => task(),
          changed: () => undefined,
          failed: () => undefined,
          labeller: () => model,
          keepAlive: (each) => work.push(each),
          imports: { runs: () => runs, wakeAt: () => undefined },
        };
        const desk = new NotesDesk(host);
        const lines = Array.from({ length: 60 }, (_, at) => `Sara called me on day ${at + 1}`);
        const socket = {} as WebSocket;
        await desk.op(socket, { type: "notes_import", opId: "i-1", batch: "b-1", from: "chatgpt", lines: lines.slice(0, 50), task: true, total: 60 });
        await desk.op(socket, { type: "notes_import", opId: "i-2", batch: "b-1", from: "chatgpt", lines: lines.slice(50), task: true, total: 60 });
        while (work.length > 0) {
          await Promise.all(work.splice(0));
        }
        const kept = await plain.list({ limit: 100 });
        const unfiled = kept.filter((note) => note.about === undefined).length;
        expect(calls).toBe(callsBefore);
        expect(unfiled).toBe(10);
        expect(ended).toEqual([]);
        expect(state.storage.kv.get("importTasks")).toEqual([expect.objectContaining({ batch: "b-1", phase: "filing" })]);
        // The keys come back: the alarm's carrying on files the rest and ends the run done.
        keys.held = true;
        const later = Date.now() + 2 * 60_000;
        vi.spyOn(Date, "now").mockReturnValue(later);
        await desk.importsDue();
        while (work.length > 0) {
          await Promise.all(work.splice(0));
        }
        vi.restoreAllMocks();
        expect((await plain.list({ limit: 100 })).filter((note) => note.about === undefined)).toHaveLength(0);
        expect(calls).toBe(again);
        expect(ended).toEqual([["import-b-1", "done"]]);
        expect(state.storage.kv.get("importTasks")).toBeUndefined();
      });
    },
    30_000,
  );
});
