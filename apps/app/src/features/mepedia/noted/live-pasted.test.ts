// An import pasted in Chat, driven the way the app drives it: src/core's real chat store over a pretend Sylo (./pretend), and the live source
// (./live) brought the facts in as a task where the connection takes tasks, and took them out again. Whether the connection takes tasks is
// stood in for here, so none of this hangs on the minor the app speaks at the time.
import { LABELS_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { readImport } from "./import-lines";
import { LiveNoted } from "./live";
import { type PretendNote, PretendSylo } from "./pretend";
import type { ImportReading } from "./source";

const AT = Date.UTC(2026, 9, 13, 9, 41, 0);
const KEPT: readonly PretendNote[] = [{ text: "Prefers the aisle seat on long flights", ago: 20 * 60_000, topic: "Travel" }];

function reading(count: number): ImportReading {
  const read = readImport(Array.from({ length: count }, (_, i) => `- Fact number ${i + 1}`).join("\n"));
  if (read.kind !== "lines") throw new Error("nothing to bring in");
  return read;
}

/** `tasks`: whether the connection is said to take import tasks. The ops it is asked to send are kept in `imports`. */
async function signedIn(tasks: boolean) {
  const sylo = new PretendSylo({ now: () => Date.now(), notes: KEPT, minor: LABELS_MINOR });
  const real = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => sylo.socket(),
    newId: (() => {
      let n = 0;
      return () => `msg-${++n}`;
    })(),
    random: () => 0.5,
    now: () => Date.now(),
  });
  const imports: { opId: string; batch: string; from: string; lines: readonly string[]; options: unknown }[] = [];
  const stopped: string[] = [];
  const chat = new Proxy(real, {
    get(target, prop) {
      if (prop === "takesImportTasks") return tasks;
      if (prop === "stopRun") return (runId: string) => void stopped.push(runId);
      if (prop === "importNotes") {
        return (opId: string, batch: string, from: string, lines: readonly string[], options?: unknown) => {
          imports.push({ opId, batch, from, lines, options });
          return target.importNotes(opId, batch, from, lines, options as never);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  let ops = 0;
  const live = new LiveNoted({ newId: () => `op-${++ops}`, handOver: async () => "shared" });
  live.link(chat);
  live.subscribe(() => undefined);
  real.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  vi.setSystemTime(AT);
  sylo.latest?.open();
  const sent = (type: string) => sylo.asked.filter((frame) => frame.type === type);
  return { sylo, live, imports, stopped, sent, real };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(50);

describe("an import pasted in Chat", () => {
  test("is a task where the connection takes tasks: every chunk says the whole total, and nothing is sent to file it", async () => {
    const t = await signedIn(true);
    const batch = t.live.bringInPasted(reading(120), "chatgpt");
    expect(batch).toBe("op-1");
    await settle();
    expect(t.imports.map((each) => each.lines.length)).toEqual([50, 50, 20]);
    for (const each of t.imports) expect(each.options).toEqual({ task: { total: 120 } });
    expect(t.imports.every((each) => each.batch === batch && each.from === "chatgpt")).toBe(true);
    expect(t.live.getState().importing).toMatchObject({ kind: "done", lines: 120 });
    // your Sylo files a task's facts itself (rule 299): a notes_label for it would be turned away
    expect(t.sent("notes_label")).toEqual([]);
  });

  test("is a plain import where the connection takes no tasks, which this device files itself", async () => {
    const t = await signedIn(false);
    t.live.bringInPasted(reading(3), "gemini");
    await settle();
    expect(t.imports).toHaveLength(1);
    expect(t.imports[0]?.options).toEqual({});
    expect(t.sent("notes_label")).toHaveLength(1);
  });

  test("starts nothing while another import is going, and says so by returning no batch", async () => {
    const t = await signedIn(true);
    t.sylo.hold = true;
    expect(t.live.bringInPasted(reading(3), "chatgpt")).toBeDefined();
    expect(t.live.bringInPasted(reading(3), "claude")).toBeUndefined();
    t.sylo.release();
    await settle();
    // once it is over, the next one starts
    expect(t.live.bringInPasted(reading(3), "claude")).toBeDefined();
  });

  test("is not started offline: its lines would only wait here, with no screen in Chat to send them again", async () => {
    const t = await signedIn(true);
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(10);
    expect(t.live.bringInPasted(reading(5), "chatgpt")).toBeUndefined();
    expect(t.imports).toEqual([]);
    expect(t.live.getState().importing).toBeUndefined();
  });

  test("comes out again by its batch, and the person is told it went", async () => {
    const t = await signedIn(false);
    const batch = t.live.bringInPasted(reading(7), "chatgpt");
    await settle();
    expect(t.sylo.notes.filter((note) => note.batch === batch)).toHaveLength(7);
    const went = vi.fn();
    t.live.undoImport(batch ?? "", went);
    await settle();
    expect(went).toHaveBeenCalledWith(true);
    expect(t.sylo.notes.filter((note) => note.batch === batch)).toHaveLength(0);
    expect(t.sylo.notes).toHaveLength(KEPT.length);
    expect(t.sent("notes_remove")).toMatchObject([{ batch }]);
    // and the import screen no longer says it came in
    expect(t.live.getState().importing).toBeUndefined();
  });

  test("taken out while it is still going: no more of it is sent, and a task is stopped", async () => {
    const t = await signedIn(true);
    t.sylo.hold = true;
    const batch = t.live.bringInPasted(reading(120), "chatgpt");
    const went = vi.fn();
    t.live.undoImport(batch ?? "", went);
    t.sylo.release();
    await settle();
    expect(went).toHaveBeenCalledWith(true);
    expect(t.imports).toHaveLength(1);
    expect(t.sylo.notes.filter((note) => note.batch === batch)).toHaveLength(0);
    expect(t.stopped).toEqual([`import-${batch}`]);
    expect(t.sent("notes_label")).toEqual([]);
  });

  test("that cannot come out (offline) is told so, and nothing is removed", async () => {
    const t = await signedIn(false);
    const batch = t.live.bringInPasted(reading(4), "chatgpt");
    await settle();
    t.sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(10);
    const went = vi.fn();
    t.live.undoImport(batch ?? "", went);
    expect(went).toHaveBeenCalledWith(false);
    expect(t.sylo.notes.filter((note) => note.batch === batch)).toHaveLength(4);
  });

  test("is refused whole when a line is too long for a fact, and returns no batch", async () => {
    const t = await signedIn(true);
    const refused = t.live.bringInPasted({ lines: ["Fine", "x".repeat(2001)], skipped: 0, split: 0, over: 0 }, "chatgpt");
    expect(refused).toBeUndefined();
    expect(t.imports).toEqual([]);
  });
});
