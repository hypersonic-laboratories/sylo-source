// What the composer does with a send that may be a dump of facts: asks, brings in, shows the bubble, and takes it out again. The live chat
// and the import engine are stood in for, so what is checked is what the desk decides and what it lets go of.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ImportFrom } from "../../mepedia/assistants";
import { readImport } from "../../mepedia/noted/import-lines";
import { runReadsSource } from "./import-runs";
import { FALSE_PASTES } from "./memory-paste.fixtures";
import { busyNote, type DeskPorts, PasteDesk, pastedWords, UNDO_MS } from "./paste-desk";

const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);
const DUMP = [
  "=== ~/MEMORY.md ===",
  "Lives in Lisbon, in the Alfama neighbourhood",
  "Works as a product designer at a small studio",
  "Has a daughter named Maya who is seven",
  "Is married to Mira, who is a nurse",
  "Takes coffee black and tea with milk",
  "Plays the cello on Wednesday evenings",
  "Is allergic to penicillin",
  "Usually works from home on Fridays",
  "Dislikes long phone calls and prefers email",
  "Drives an old green estate",
].join("\n");
const ASKED = DUMP;
const COUNT = (() => {
  const read = readImport(DUMP);
  return read.kind === "lines" ? read.lines.length : 0;
})();
/** The import format's file line brings a dump in once the Import card is above it; with nothing to go on it only asks. */
const CARD = () => ({ importCardShown: true });
const SHOPPING = FALSE_PASTES.find((each) => each.name === "a shopping list")?.text ?? "";

function desk(more: Partial<DeskPorts> = {}) {
  const sent: string[] = [];
  const brought: { lines: readonly string[]; from: ImportFrom }[] = [];
  const undone: { batch: string; done: (went: boolean) => void }[] = [];
  let batches = 0;
  const ports: DeskPorts = {
    now: () => Date.now(),
    thread: () => null,
    bringIn: (reading, from) => {
      brought.push({ lines: reading.lines, from });
      return `batch-${++batches}`;
    },
    undoImport: (batch, done) => void undone.push({ batch, done }),
    send: (text) => void sent.push(text),
    context: () => ({ importCardShown: false }),
    ...more,
  };
  return { desk: new PasteDesk(ports), sent, brought, undone };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a send", () => {
  test("that is a message goes as one, and the desk keeps nothing of it", () => {
    const t = desk();
    expect(t.desk.take("Can you book the dentist for Friday?")).toEqual({ kind: "message" });
    expect(t.desk.take(SHOPPING)).toEqual({ kind: "message" });
    expect(t.desk.getState()).toEqual({ ask: null, note: null, bubbles: [] });
    expect(t.brought).toEqual([]);
  });

  test("that is a dump is brought in, never sent, with a bubble of counts alone", () => {
    const t = desk({ context: CARD });
    expect(t.desk.take(DUMP)).toEqual({ kind: "kept" });
    expect(t.sent).toEqual([]);
    expect(t.brought).toHaveLength(1);
    expect(t.brought[0]?.lines).toHaveLength(COUNT);
    const [bubble] = t.desk.getState().bubbles;
    expect(bubble).toMatchObject({
      id: "paste-batch-1",
      batch: "batch-1",
      count: COUNT,
      from: "Another app",
      undoUntil: NOW + UNDO_MS,
      phase: "in",
      thread: null,
    });
    expect(pastedWords(bubble ?? { count: 0, from: "Another app" })).toBe(`Pasted ${COUNT} facts from another app`);
    // nothing a fact says is in what the chat will draw
    expect(JSON.stringify(t.desk.getState())).not.toContain("Lisbon");
  });

  test("names the app it came from when one was opened in the last half hour, and no other", () => {
    const opened = (ago: number) => desk({ context: () => ({ importCardShown: false, assistantOpenedAt: NOW - ago, assistant: "Claude" }) });
    const recent = opened(5 * 60_000);
    recent.desk.take(DUMP);
    expect(recent.brought[0]?.from).toBe("Claude");
    expect(pastedWords(recent.desk.getState().bubbles[0] ?? { count: 0, from: "Claude" })).toBe(`Pasted ${COUNT} facts from Claude`);
    const old = opened(3 * 60 * 60_000);
    old.desk.take(DUMP);
    expect(old.brought).toEqual([]);
    expect(old.desk.getState().ask?.from).toBe("Another app");
  });

  test("that may be a dump is held out of the chat, and asked about", () => {
    const t = desk();
    expect(t.desk.take(ASKED)).toEqual({ kind: "kept" });
    expect(t.desk.getState().ask).toEqual({ count: COUNT, from: "Another app" });
    expect(t.sent).toEqual([]);
    expect(t.brought).toEqual([]);
  });

  test("that is a dump with an Import card above it needs fewer facts to be sure", () => {
    const t = desk({ context: () => ({ importCardShown: true }) });
    expect(t.desk.take(ASKED)).toEqual({ kind: "kept" });
    expect(t.brought).toHaveLength(1);
    expect(t.desk.getState().ask).toBeNull();
  });
});

describe("the strip", () => {
  test("Add to Mepedia brings the held words in", () => {
    const t = desk();
    t.desk.take(ASKED);
    t.desk.addToMepedia();
    expect(t.brought).toHaveLength(1);
    expect(t.desk.getState().ask).toBeNull();
    expect(t.desk.getState().bubbles).toHaveLength(1);
    expect(t.sent).toEqual([]);
  });

  test("Send as a message sends the words as the message they would have been, once", () => {
    const t = desk();
    t.desk.take(ASKED);
    t.desk.sendAsMessage();
    t.desk.sendAsMessage();
    expect(t.sent).toEqual([ASKED.trim()]);
    expect(t.brought).toEqual([]);
    expect(t.desk.getState().ask).toBeNull();
  });

  test("× gives the words back for the composer, and holds nothing", () => {
    const t = desk();
    t.desk.take(ASKED);
    expect(t.desk.dismissAsk()).toBe(ASKED.trim());
    expect(t.desk.getState().ask).toBeNull();
    t.desk.addToMepedia();
    t.desk.sendAsMessage();
    expect(t.brought).toEqual([]);
    expect(t.sent).toEqual([]);
  });

  test("while another import is going, Add to Mepedia says so and keeps the ask; a sure dump is not sent either", () => {
    let busy = false;
    let card = false;
    const t = desk({
      context: () => ({ importCardShown: card }),
      bringIn: () => (busy ? undefined : "batch-1"),
    });
    t.desk.take(ASKED);
    busy = true;
    t.desk.addToMepedia();
    expect(t.desk.getState()).toMatchObject({ note: busyNote(), ask: { count: COUNT } });
    card = true;
    expect(t.desk.take(DUMP)).toEqual({ kind: "busy" });
    expect(t.sent).toEqual([]);
    busy = false;
    t.desk.addToMepedia();
    expect(t.desk.getState()).toMatchObject({ ask: null, note: null });
    expect(t.desk.getState().bubbles).toHaveLength(1);
  });
});

describe("the bubble's undo", () => {
  test("takes the import out and then sends the words as a message", () => {
    const t = desk({ context: CARD });
    t.desk.take(DUMP);
    t.desk.undo("paste-batch-1");
    expect(t.undone.map((each) => each.batch)).toEqual(["batch-1"]);
    expect(t.desk.getState().bubbles[0]?.phase).toBe("undoing");
    // not sent until it is out
    expect(t.sent).toEqual([]);
    t.undone[0]?.done(true);
    expect(t.sent).toEqual([DUMP.trim()]);
    expect(t.desk.getState().bubbles).toEqual([]);
  });

  test("that could not come out keeps the bubble, sends nothing, and can be tried again", () => {
    const t = desk({ context: CARD });
    t.desk.take(DUMP);
    t.desk.undo("paste-batch-1");
    t.undone[0]?.done(false);
    expect(t.desk.getState().bubbles[0]?.phase).toBe("failed");
    expect(t.sent).toEqual([]);
    t.desk.undo("paste-batch-1");
    t.undone[1]?.done(true);
    expect(t.sent).toEqual([DUMP.trim()]);
  });

  test("is gone after ten minutes: the words are let go, and the bubble stays as counts", () => {
    const t = desk({ context: CARD });
    t.desk.take(DUMP);
    vi.advanceTimersByTime(UNDO_MS + 1);
    expect(t.desk.getState().bubbles[0]).toMatchObject({ undoUntil: null, phase: "in", count: COUNT });
    t.desk.undo("paste-batch-1");
    expect(t.undone).toEqual([]);
    expect(t.sent).toEqual([]);
  });

  test("a press while it is already coming out does nothing more", () => {
    const t = desk({ context: CARD });
    t.desk.take(DUMP);
    t.desk.undo("paste-batch-1");
    t.desk.undo("paste-batch-1");
    expect(t.undone).toHaveLength(1);
  });

  test("signing out lets go of the words and the ask", () => {
    const t = desk({ context: CARD });
    t.desk.take(DUMP);
    t.desk.take(ASKED);
    t.desk.reset();
    expect(t.desk.getState()).toEqual({ ask: null, note: null, bubbles: [] });
    t.desk.undo("paste-batch-1");
    t.desk.sendAsMessage();
    expect(t.undone).toEqual([]);
    expect(t.sent).toEqual([]);
  });
});

describe("the bubble on every device", () => {
  const run = (batch: string, more: Record<string, unknown> = {}) => ({
    runId: `import-${batch}`,
    title: "Adding memories from Gemini",
    startedAt: NOW - 1000,
    kind: "import",
    ...more,
  });

  test("a device that did not paste draws it from the run: the app, the count when the steps say it, and no undo", () => {
    const t = desk();
    expect(t.desk.seeRuns([run("b-9")])).toBe(true);
    expect(t.desk.getState().bubbles[0]).toMatchObject({ id: "paste-import-b-9", from: "Gemini", count: null, undoUntil: null, at: NOW - 1000 });
    expect(pastedWords(t.desk.getState().bubbles[0] ?? { count: null, from: "Gemini" })).toBe("Pasting facts from Gemini");
    expect(t.desk.seeRuns([run("b-9", { steps: [{ label: "Bringing them in" }, { label: "Brought in 48 memories" }] })])).toBe(true);
    expect(pastedWords(t.desk.getState().bubbles[0] ?? { count: null, from: "Gemini" })).toBe("Pasted 48 facts from Gemini");
    // heard again: nothing changes, and the bubble outlasts the run
    expect(t.desk.seeRuns([run("b-9", { steps: [{ label: "Brought in 48 memories" }] })])).toBe(false);
    expect(t.desk.seeRuns([])).toBe(false);
    expect(t.desk.getState().bubbles).toHaveLength(1);
  });

  test("the device that pasted it keeps its own bubble, with its undo, when the run is heard", () => {
    const t = desk({ context: CARD });
    t.desk.take(DUMP);
    expect(t.desk.seeRuns([run("batch-1", { title: "Adding memories" })])).toBe(false);
    expect(t.desk.getState().bubbles[0]).toMatchObject({ count: COUNT, from: "Another app" });
    expect(t.desk.getState().bubbles[0]?.undoUntil).not.toBeNull();
  });

  test("a run that is not an import, or has no import id, is no bubble; an unknown app is another app", () => {
    const t = desk();
    expect(t.desk.seeRuns([{ runId: "r-1", title: "Plan the trip", startedAt: NOW }, run("x", { kind: "task" })])).toBe(false);
    t.desk.seeRuns([run("b-1", { title: "Adding memories from Zork" })]);
    expect(t.desk.getState().bubbles[0]?.from).toBe("Another app");
  });

  test("a side chat's import stands in that chat alone", () => {
    const t = desk();
    t.desk.seeRuns([run("b-1", { thread: "side-1" })]);
    expect(t.desk.bubblesIn(null)).toEqual([]);
    expect(t.desk.bubblesIn("side-1")).toHaveLength(1);
  });
});

describe("a connection that takes a paste as a source", () => {
  function sourceDesk(started: "taken" | "message" | "busy" = "taken", more: Partial<DeskPorts> = {}) {
    const starts: { text: string; from: ImportFrom; recognised: string }[] = [];
    const t = desk({
      asSource: {
        takes: () => true,
        start: (text, from, recognised) => {
          starts.push({ text, from, recognised });
          return started;
        },
      },
      ...more,
    });
    return { ...t, starts };
  }

  test("a dump goes whole as sure, with no batch of lines made", () => {
    const t = sourceDesk("taken", { context: CARD });
    expect(t.desk.take(DUMP)).toEqual({ kind: "kept" });
    expect(t.starts).toEqual([{ text: DUMP, from: "Another app", recognised: "sure" }]);
    expect(t.brought).toEqual([]);
    expect(t.desk.getState().bubbles).toEqual([]);
  });

  test("names the app it came from as before", () => {
    const t = sourceDesk("taken", { context: () => ({ importCardShown: false, assistantOpenedAt: NOW - 60_000, assistant: "Gemini" }) });
    t.desk.take(DUMP);
    expect(t.starts[0]?.from).toBe("Gemini");
  });

  test("an ordinary message is still a message", () => {
    const t = sourceDesk();
    expect(t.desk.take("Can you book the dentist for Friday?")).toEqual({ kind: "message" });
    expect(t.starts).toEqual([]);
  });

  test("a session that sends nothing puts the words back, with a word for the strip", () => {
    const t = sourceDesk("busy", { context: CARD });
    expect(t.desk.take(DUMP)).toEqual({ kind: "busy" });
    expect(t.desk.getState().note).toBe(busyNote());
  });

  test("nothing in it to bring in is the message it was", () => {
    const t = sourceDesk("message", { context: CARD });
    expect(t.desk.take(DUMP)).toEqual({ kind: "message" });
  });

  test("a maybe asks first with the lines it holds, and Add to Mepedia then says the person said", () => {
    const t = sourceDesk();
    expect(t.desk.take(ASKED)).toEqual({ kind: "kept" });
    expect(t.desk.getState().ask).toEqual({ count: COUNT, from: "Another app" });
    expect(t.starts).toEqual([]);
    t.desk.addToMepedia();
    expect(t.starts).toEqual([{ text: ASKED, from: "Another app", recognised: "asked" }]);
    expect(t.desk.getState().ask).toBeNull();
    expect(t.desk.dismissAsk()).toBeUndefined();
  });

  test("Add to Mepedia that cannot start keeps the question and says so", () => {
    const t = sourceDesk("busy");
    t.desk.take(ASKED);
    t.desk.addToMepedia();
    expect(t.desk.getState()).toMatchObject({ ask: { count: COUNT }, note: busyNote() });
  });

  test("a run that reads an import source is no bubble of its own", () => {
    const t = sourceDesk();
    const runs = [{ runId: "import-SRC", title: "Adding memories from Claude", startedAt: NOW, kind: "import" }];
    expect(t.desk.seeRuns(runs, (id) => id === "import-SRC")).toBe(false);
    expect(t.desk.seeRuns(runs)).toBe(true);
  });

  test("the run that carries on after a stop (import-<source>r1) is no stray bubble either (C4)", () => {
    const t = sourceDesk();
    const runs = [{ runId: "import-SRCr1", title: "Adding memories", startedAt: NOW, kind: "import" }];
    // the link says which runs read a source it holds, by comparing with the source ids it has
    expect(t.desk.seeRuns(runs, (id) => runReadsSource(id, ["SRC"]))).toBe(false);
    expect(t.desk.getState().bubbles).toEqual([]);
    // and no bubble is made of a run id cut at import-: the desk's own key is the run's id
    expect(t.desk.seeRuns(runs)).toBe(true);
    expect(t.desk.getState().bubbles[0]?.batch).toBe("import-SRCr1");
  });

  test("a connection that does not take it goes the way it did", () => {
    const t = desk({ context: CARD, asSource: { takes: () => false, start: () => "taken" } });
    t.desk.take(DUMP);
    expect(t.brought).toHaveLength(1);
  });
});
