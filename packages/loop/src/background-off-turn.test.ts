// A command that is not the Mac's or the Vault's and outlives the turn's hold goes on in the background, and how it ends comes back to the conversation
// then, like theirs: no result is lost with the turn. Real command line and tool, a web search that answers when the test says so, and a clock the test moves.
import { syloCommandLine } from "@sylo/cli/catalog";
import type { SearchResult } from "@sylo/cli/context";
import { ManualsRead } from "@sylo/cli/run";
import { fakeContext, memoryNotes } from "@sylo/cli/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lateText, lostText } from "./late-results.ts";
import { InFlightCommands, type LateCommand, syloAgentTool } from "./sylo-tool.ts";

const LINE = syloCommandLine({ testActions: false });
const NOW = Date.UTC(2026, 10, 3, 12, 0, 0);
const HOLD_MS = 10_000;
const SEARCH = 'sylo web search --query "opening hours"';
/** An act (a write of the catalogue) that outlives the hold too. */
const NOTE = 'sylo note add --text "Mira likes tea" --importance low';

async function settle(): Promise<void> {
  for (let round = 0; round < 40; round++) {
    await Promise.resolve();
  }
}

function rig() {
  let answer: ((results: readonly SearchResult[]) => void) | undefined;
  let saved: (() => void) | undefined;
  const base = fakeContext({ now: NOW }).ctx;
  const notes = memoryNotes();
  const ctx = {
    ...base,
    search: {
      search: () =>
        new Promise<readonly SearchResult[]>((resolve) => {
          answer = resolve;
        }),
    },
    store: {
      ...base.store,
      notes: {
        ...notes,
        add: async (...args: Parameters<typeof notes.add>) => {
          await new Promise<void>((resolve) => {
            saved = resolve;
          });
          return notes.add(...args);
        },
      },
    },
  };
  const late: LateCommand[] = [];
  const noted: string[] = [];
  const unnoted: string[] = [];
  /** The `reads` each note was kept with: true for a read, absent for any other command. */
  const readsOf: (true | undefined)[] = [];
  const tool = syloAgentTool({ commandLine: LINE, ctx }, new ManualsRead(), {
    hold: {
      holdMs: HOLD_MS,
      steerAfterMs: 2_000,
      inflight: new InFlightCommands(),
      steered: () => () => undefined,
      late: (each) => void late.push(each),
      detached: (action, reads) => {
        noted.push(action);
        readsOf.push(reads);
        return () => void unnoted.push(action);
      },
    },
  });
  let ids = 0;
  const run = async (command: string): Promise<{ readonly text: string; readonly error: string | undefined }> => {
    const result = await tool.execute(`call-${++ids}`, { command }, new AbortController().signal);
    const text = result.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    return { text, error: (result.details as { readonly error?: string } | undefined)?.error };
  };
  return { late, noted, unnoted, readsOf, run, finish: (results: readonly SearchResult[]) => answer?.(results), save: () => saved?.() };
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a command the turn goes on without that is neither the Mac's nor the Vault's", () => {
  it("is let go after the hold, and its end reaches the conversation with what it came to", async () => {
    const { late, run, finish } = rig();
    let answered: Awaited<ReturnType<typeof run>> | undefined;
    void run(SEARCH).then((each) => {
      answered = each;
    });
    await settle();
    await vi.advanceTimersByTimeAsync(HOLD_MS - 1);
    expect(answered).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answered?.error).toBe("still_running");
    expect(answered?.text).toContain("tell them how it ends");
    expect(late).toEqual([]);
    await vi.advanceTimersByTimeAsync(5_000);
    finish([{ title: "Opening hours", url: "https://example.com/hours", snippet: "Open daily." }]);
    await settle();
    expect(late).toHaveLength(1);
    expect(late[0]).toMatchObject({ command: SEARCH, ok: true, on: "background", ranMs: HOLD_MS + 5_000 });
    expect(late[0]?.text).toContain("Opening hours");
  });

  it("keeps a note of its action alone until the conversation has read the end, and a repeat before then is not run again", async () => {
    const { late, noted, run, finish } = rig();
    void run(SEARCH);
    await settle();
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(noted).toEqual(["sylo web"]);
    expect((await run(SEARCH)).text).toContain("was NOT run again");
    finish([]);
    await settle();
    expect(late).toHaveLength(1);
    const again = await run(SEARCH);
    expect(again.error).toBe("still_running");
    expect(again.text).toContain("Its result is on its way to the conversation");
    expect(again.text).not.toContain("Mac");
  });

  it("answers as it always did when it is quick, and tells the conversation nothing", async () => {
    const { late, run, finish } = rig();
    const quick = run(SEARCH);
    await settle();
    finish([]);
    expect((await quick).error).toBeUndefined();
    expect(late).toEqual([]);
  });
});

describe("a command that only reads is told apart from one that acts, by the catalogue's gate", () => {
  it("L8: a released read is marked `reads` on its end and on its note; a released act is marked on neither", async () => {
    const read = rig();
    void read.run(SEARCH);
    await settle();
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(read.readsOf).toEqual([true]);
    read.finish([]);
    await settle();
    expect(read.late[0]?.reads).toBe(true);

    const act = rig();
    void act.run(NOTE);
    await settle();
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(act.noted).toEqual(["sylo note"]);
    expect(act.readsOf).toEqual([undefined]);
    act.save();
    await settle();
    expect(act.late).toHaveLength(1);
    expect(act.late[0]?.reads).toBeUndefined();
    expect(act.late[0]?.on).toBe("background");
  });
});

describe("how an end in the background is told to the model", () => {
  const late: LateCommand = { command: SEARCH, text: "Opening hours: open daily.", ok: true, ranMs: 15_000, on: "background" };

  it("says it ran in the background, that it is work already done, and not to run it again", () => {
    const text = lateText(late);
    expect(text).toContain("was still running when you last answered");
    expect(text).not.toContain("their Mac");
    expect(text).toContain("do not run it again");
    expect(text).toContain("Opening hours: open daily.");
  });

  it("keeps the Mac's and the device's own words", () => {
    expect(lateText({ command: SEARCH, text: "Done.", ok: true, ranMs: 15_000 })).toContain("on their Mac");
    expect(lateText({ ...late, on: "device" })).toContain("on their device");
    expect(lostText("sylo mac notes-add")).toContain("on their Mac");
    expect(lostText("sylo web search")).not.toContain("their Mac");
  });
});
