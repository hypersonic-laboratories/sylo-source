// A run's checkpoint stays within what a Durable Object row holds (2 MB) over a whole run within its limits: a browser task keeps its
// pages whole until they pass a mark, and then only the latest, as each model call reads them; any run keeps its older command results cut past a budget; and a checkpoint that still
// can't fit is refused before the store sees it, failing the run that made it rather than every save after it.
import type { Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { type Call, defineCommand, defineNamespace } from "@sylo/cli/command";
import { CommandLine } from "@sylo/cli/command-line";
import type { PageForm } from "@sylo/cli/page-diff";
import { CONTENT_LINE } from "@sylo/protocol/box/observation";
import { expect, test, vi } from "vitest";
import { BROWSER_RUN_LIMITS, CUT_RESULT_LINE, type RunState, SAVED_RESULT_CHARS, startAgentRun } from "./agent-run.ts";
import { HEAVY_TRIMMED_TO, HEAVY_WHOLE_CHARS, LEFT_OUT_LINE, latestPageOnly } from "./browser-context.ts";
import { CheckpointTooLargeError, encodeRunCheckpoint, MAX_CHECKPOINT_BYTES } from "./checkpoint.ts";
import { type FitLimits, OLD_RESULT_CHARS, OLD_RESULT_LINE, RESULTS_KEPT_CHARS, seriesFit } from "./context-fit.ts";
import { WINDOW_CLOSES } from "./runs.ts";
import { scriptedModel } from "./testing.ts";

// These save a 150-step run's checkpoint at every step (some 200 MB encoded in all): about a second apiece on a quiet machine, over vitest's 5 s on a loaded
// one. The timeout is only for a hang.
vi.setConfig({ testTimeout: 30_000 });

const HANDED_BACK_LINE = "The person handed the browser back. The page as it is now:";

// What a browser action returns: the whole page, up to its 20,000-character output limit.
const PAGE = [
  "Clicked.",
  'Page: "Results"',
  "URL: https://example.com/flights",
  "Tabs:",
  "  t1 (this one)",
  CONTENT_LINE,
  '  e12 button "Select" Flight 08:15 LHR to LIS, 2h40, £89\n'.repeat(400),
]
  .join("\n")
  .slice(0, 20_000);
// What a long read returns that holds no page, such as an article.
const ARTICLE = "A long article about Lisbon's trams and the hills they climb. ".repeat(400).slice(0, 20_000);

function commandLineReturning(text: string, form?: PageForm): CommandLine<object> {
  const click = defineCommand(
    {
      namespace: "browser",
      action: "click",
      summary: "Click an element.",
      gate: "read",
      flags: [{ name: "ref", type: "string", description: "The ref.", required: true, maxLength: 20 }],
      output: { maxChars: 20_000 },
      examples: [{ command: "sylo browser click --ref e1", description: "Click." }],
    },
    async (_flags, call: Call<object>) => {
      if (form !== undefined) {
        call.pages?.push({ ...form, id: crypto.randomUUID() });
      }
      return text;
    },
  );
  return CommandLine.build([defineNamespace<object>({ name: "browser", summary: "The browser." }, [click])]);
}

interface Saves {
  largest: number;
  total: number;
  count: number;
  last: RunState | undefined;
  /** What the run's last model call read. */
  read: readonly Message[];
}

/** Runs 150 steps of two actions each, a long browser task, and measures every checkpoint it saves. */
async function longRun(text: string, savedMessages?: (messages: readonly Message[]) => Message[], fit?: FitLimits, form?: PageForm): Promise<Saves> {
  const model = scriptedModel(
    Array.from({ length: 150 }, (_, at) => ({ commands: [`sylo browser click --ref e${at}a`, `sylo browser click --ref e${at}b`] })),
    { text: ["Done."] },
  );
  const saves: Saves = { largest: 0, total: 0, count: 0, last: undefined, read: [] };
  const run = startAgentRun({
    streamFn: model.streamFn,
    systemPrompt: "You are a test.",
    history: [],
    instructions: "Book the flight.",
    input: [],
    speaks: "answers",
    tool: { commandLine: commandLineReturning(text, form), ctx: {} },
    limits: BROWSER_RUN_LIMITS,
    ...(savedMessages === undefined ? {} : { savedMessages }),
    ...(fit === undefined ? {} : { fit }),
    reply: { send: () => {}, commit: async () => {}, newMessageId: () => crypto.randomUUID() },
    durable: {
      id: "run1",
      save: async (state: RunState) => {
        const size = encodeRunCheckpoint({ runId: "run1", brief: "Book the flight.", startedAt: 0, stalls: 0, run: state }).length;
        saves.largest = Math.max(saves.largest, size);
        saves.total += size;
        saves.count += 1;
        saves.last = state;
      },
    },
  });
  const result = await run.done;
  expect(result.outcome).toBe("done");
  expect(result.steps).toBe(151);
  saves.read = model.calls.at(-1)?.messages ?? [];
  return saves;
}

function results(state: RunState | undefined): string[] {
  return (state?.messages ?? [])
    .filter((message): message is ToolResultMessage => message.role === "toolResult")
    .map((message) => message.content.map((part) => (part.type === "text" ? part.text : "")).join(""));
}

test("a browser task within its limits keeps only its latest pages whole in its checkpoint, far under a row", async () => {
  const saves = await longRun(PAGE, latestPageOnly);
  // Every page whole came to 2.55 MB at its largest and 465 MB encoded over a 60-step task; a 150-step one of cut pages is under 0.35 MB at its largest and 200 MB encoded.
  expect(saves.largest).toBeLessThan(350_000);
  expect(saves.total).toBeLessThan(200_000_000);
  const kept = results(saves.last);
  expect(kept).toHaveLength(300);
  // Saved after the wrap-up's answer: the pages since the last batch cut stay whole, as the next call would read them, and every earlier one is cut to its head.
  const head = ["Clicked.", 'Page: "Results"', "URL: https://example.com/flights", LEFT_OUT_LINE].join("\n");
  const whole = kept.filter((text) => text === PAGE).length;
  expect(whole * PAGE.length).toBeLessThanOrEqual(HEAVY_WHOLE_CHARS);
  expect(whole * PAGE.length).toBeGreaterThanOrEqual(HEAVY_TRIMMED_TO);
  expect(kept.slice(-whole)).toEqual(Array.from({ length: whole }, () => PAGE));
  expect(kept.slice(-2)).toEqual([PAGE, PAGE]);
  expect(kept.slice(0, -whole).every((text) => text === head)).toBe(true);
});

function pageResult(id: string, text: string): ToolResultMessage {
  return { role: "toolResult", toolCallId: id, toolName: "sylo", content: [{ type: "text", text }], isError: false, timestamp: 0 };
}

// The last step is an answer with no command, so no page is held whole for being the last step's.
function answered(): Message {
  return { role: "assistant", content: [{ type: "text", text: "Done." }] } as unknown as Message;
}

function asked(id: string): Message {
  return { role: "user", content: id, timestamp: 0 };
}

test("a task reads every page whole until they pass 100,000 characters, then the oldest are cut back to 40,000, and the newest step always", () => {
  const pageOf = (at: number, length: number) =>
    `Clicked.\nPage: "P${at}"\nURL: https://example.com/${at}\nTabs:\n  t1 (this one)\n${CONTENT_LINE}\n${"x".repeat(length)}`;
  const headOf = (at: number) => `Clicked.\nPage: "P${at}"\nURL: https://example.com/${at}\n${LEFT_OUT_LINE}`;
  const readsOf = (sizes: readonly number[]) =>
    latestPageOnly([...sizes.flatMap((size, at) => [asked(`q${at}`), pageResult(`c${at}`, pageOf(at, size))]), answered()])
      .filter((message) => message.role === "toolResult")
      .map((message) => message.content.map((part) => (part.type === "text" ? part.text : "")).join(""));
  // Pages of the largest size, all whole while they come to no more than the mark.
  expect(readsOf([19_000, 19_000, 19_000, 19_000, 19_000])).toEqual([0, 1, 2, 3, 4].map((at) => pageOf(at, 19_000)));
  // The sixth passes it: the oldest are cut until the rest come to no more than 40,000, the sixth among those kept.
  expect(readsOf([19_000, 19_000, 19_000, 19_000, 19_000, 19_000])).toEqual([0, 1, 2, 3].map(headOf).concat([pageOf(4, 19_000), pageOf(5, 19_000)]));
  // The step being walked is never cut, so a newest page of 50,000 leaves the ones before it cut.
  expect(readsOf([100, 50_000, 100, 50_000])).toEqual([headOf(0), headOf(1), headOf(2), pageOf(3, 50_000)]);
  // The newest page is whole however large it is.
  expect(readsOf([100, 120_000])).toEqual([headOf(0), pageOf(1, 120_000)]);
});

test("any run's long command results are cut, oldest first, past the budget, and its last step's are kept whole", async () => {
  const saves = await longRun(ARTICLE);
  expect(saves.largest).toBeLessThan(MAX_CHECKPOINT_BYTES);
  const kept = results(saves.last);
  expect(kept).toHaveLength(300);
  expect(kept.slice(-2)).toEqual([ARTICLE, ARTICLE]);
  // The cut the run reads before each call (`fitContext`) comes first; the budget's own cut is the backstop beneath it.
  expect(kept[0]).toBe(`${ARTICLE.slice(0, OLD_RESULT_CHARS)}\n${OLD_RESULT_LINE}`);
  expect(kept.reduce((sum, text) => sum + text.length, 0)).toBeLessThanOrEqual(SAVED_RESULT_CHARS);
  // The newest results to the context budget stay whole; only the older ones are cut.
  const whole = Math.floor(RESULTS_KEPT_CHARS / ARTICLE.length);
  expect(kept.at(-whole)).toBe(ARTICLE);
  expect(kept.at(-(whole + 2))).toBe(`${ARTICLE.slice(0, OLD_RESULT_CHARS)}\n${OLD_RESULT_LINE}`);
});

test("a series at Sylo's own mark saves exactly what its last call read, after 150 steps, inside a row, so a restarted run reads the same bytes", async () => {
  const fit = seriesFit(128_000);
  const saves = await longRun(ARTICLE, undefined, fit);
  expect(saves.largest).toBeLessThan(MAX_CHECKPOINT_BYTES);
  const saved = results(saves.last);
  expect(saved).toHaveLength(300);
  // The save's budget counts what a call holds whole (`heldChars`), not the 600-character heads of the 280 results already cut, which come to over 150,000 characters.
  expect(saved.filter((text) => text.length <= OLD_RESULT_CHARS + OLD_RESULT_LINE.length + 1)).not.toHaveLength(0);
  expect(saved.some((text) => text.endsWith(CUT_RESULT_LINE))).toBe(false);
  // Every result of the last call's context is the save's, byte for byte, and the whole ones are far more than the default keeps.
  const read = (saves.read as Message[]).filter((message): message is ToolResultMessage => message.role === "toolResult");
  const readTexts = read.map((message) => message.content.map((part) => (part.type === "text" ? part.text : "")).join(""));
  expect(saved.slice(0, readTexts.length)).toEqual(readTexts);
  const whole = saved.filter((text) => text === ARTICLE).length;
  expect(whole * ARTICLE.length).toBeLessThanOrEqual(fit.kept);
  expect(whole).toBeGreaterThan(Math.floor(RESULTS_KEPT_CHARS / ARTICLE.length));
});

test("a checkpoint too large for a row is refused, and the run whose save it was fails rather than going on unsaved", async () => {
  expect(() => encodeRunCheckpoint({ runId: "run1", brief: "x".repeat(MAX_CHECKPOINT_BYTES), startedAt: 0, stalls: 0 })).toThrow(CheckpointTooLargeError);

  const errors: unknown[] = [];
  const model = scriptedModel([{ commands: ["sylo browser click --ref e1"] }, { commands: ["sylo browser click --ref e1"] }], { text: ["Done."] });
  const run = startAgentRun({
    streamFn: model.streamFn,
    systemPrompt: "You are a test.",
    history: [],
    instructions: "Book the flight.",
    input: [],
    speaks: "answers",
    tool: { commandLine: commandLineReturning("Clicked."), ctx: {} },
    limits: BROWSER_RUN_LIMITS,
    reply: { send: () => {}, commit: async () => {}, newMessageId: () => crypto.randomUUID() },
    durable: {
      id: "run1",
      // A brief that has grown past a row once the run has taken a step stands for any checkpoint that can't fit.
      save: async (state: RunState) => {
        encodeRunCheckpoint({ runId: "run1", brief: state.steps > 0 ? "x".repeat(MAX_CHECKPOINT_BYTES) : "", startedAt: 0, stalls: 0, run: state });
      },
    },
    onError: (error) => errors.push(error),
  });
  const result = await run.done;
  expect(result.outcome).toBe("failed");
  expect(model.calls).toHaveLength(1);
  expect(errors.some((error) => error instanceof CheckpointTooLargeError)).toBe(true);
});

test("a hand back's window line stays when its page is cut to its head, being read ahead of the page", () => {
  const handedBack = (at: number) =>
    `${HANDED_BACK_LINE}\n${WINDOW_CLOSES}\nPage: "P${at}"\nURL: https://example.com/${at}\nTabs:\n  t1 (this one)\n${CONTENT_LINE}\n${"x".repeat(30_000)}`;
  const reads = latestPageOnly([
    asked("q0"),
    pageResult("c0", handedBack(0)),
    asked("q1"),
    pageResult("c1", handedBack(1)),
    asked("q2"),
    pageResult("c2", handedBack(2)),
    asked("q3"),
    pageResult("c3", handedBack(3)),
    answered(),
  ])
    .filter((message) => message.role === "toolResult")
    .map((message) => message.content.map((part) => (part.type === "text" ? part.text : "")).join(""));
  // The fourth passes 100,000 characters: the older three are cut to their head, which still holds the line.
  expect(reads[0]).toBe(`${HANDED_BACK_LINE}\n${WINDOW_CLOSES}\nPage: "P0"\nURL: https://example.com/0\n${LEFT_OUT_LINE}`);
  expect(reads[2]).toBe(`${HANDED_BACK_LINE}\n${WINDOW_CLOSES}\nPage: "P2"\nURL: https://example.com/2\n${LEFT_OUT_LINE}`);
  expect(reads[3]).toBe(handedBack(3));
});

test("a page's changes beside each result go with it when it is cut, and what a save keeps counts every result's details, so a run with them stays under a row", async () => {
  // Each result carries 10,000 characters of changes beside its page, the most half a page's lines can come to.
  const form: PageForm = { id: "", tab: "t1", lines: 400, chars: 0, base: "b", told: ["x".repeat(10_000)] };
  const saves = await longRun(ARTICLE, undefined, undefined, form);
  expect(saves.largest).toBeLessThan(MAX_CHECKPOINT_BYTES);
  const messages = (saves.last?.messages ?? []).filter((message): message is ToolResultMessage => message.role === "toolResult");
  const cut = messages.filter((message) => !message.content.some((part) => part.type === "text" && part.text === ARTICLE));
  expect(cut.length).toBeGreaterThan(200);
  expect(cut.every((message) => message.details === undefined || !Object.hasOwn(message.details as object, "page"))).toBe(true);
  const kept = messages.reduce((sum, message) => sum + JSON.stringify(message.content).length + JSON.stringify(message.details ?? null).length, 0);
  expect(kept).toBeLessThanOrEqual(SAVED_RESULT_CHARS * 1.2);
});
