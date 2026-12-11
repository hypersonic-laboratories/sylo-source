// The cache lever of a series, measured with no model: a synthetic lab browser run of 80 steps (a page of 6,000 to 14,000 characters every other step, a result of
// 1,000 to 2,000 between, a picture on every fifth step), every call's context made by `fitContext`. A provider's cache reads a call's context from its start up to the
// first message that is not the call before's, so of what each call before it read, the share it reads again from the start, summed over the calls, is the bench's
// hit rate (the newest step of a call is new to any cache, so it is no part of what a cut can lose).
// The limits of a series that compacts at the mark (`seriesFit`) cut once, far, so the calls between read the call before with a step added; the running cuts they
// replaced (80,000 characters back to 10,000, and pages from 100,000 to 40,000) cut every few calls, and every call after a cut read its whole context again (the staging
// bench of 2026-11-09: 26 large misses of `prefix changed: message`, with the prompt shrinking).
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage, UserMessage } from "@earendil-works/pi-ai";
import { CONTENT_LINE } from "@sylo/protocol/box/observation";
import { describe, expect, test } from "vitest";
import { PICTURE_CHARS } from "./browser-context.ts";
import { FIT, type FitLimits, fitContext, OLD_RESULT_CHARS, OLD_RESULT_LINE, seriesFit } from "./context-fit.ts";
import { usage } from "./testing.ts";

/** The limits a lab series read before: 80,000 characters of results kept, cut back to 10,000, with the default numbers for pages and pictures. */
const RUNNING: FitLimits = { kept: 80_000, cutBack: 10_000 };
const STEPS = 80;
/** The messages ahead of the run's first step: the person's ask. */
const HEAD = 1;

function person(text: string): UserMessage {
  return { role: "user", content: text, timestamp: 1 };
}

function call(id: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", id, name: "sylo", arguments: { command: "sylo browser click" } }],
    api: "t",
    provider: "t",
    model: "t",
    usage: usage(),
    stopReason: "toolUse",
    timestamp: 1,
  };
}

/** A page as the box shows it: the lines before its tabs, the tabs, then the site's words, `chars` in all. */
function page(at: number, chars: number): string {
  const head = ["Clicked.", `Page: "P${at}"`, "URL: https://example.com/", "Tabs:", "  t1", CONTENT_LINE].join("\n");
  return `${head}\n${"  e1 button\n".repeat(Math.ceil((chars - head.length) / 12))}`.slice(0, chars);
}

function result(at: number): ToolResultMessage {
  const content: ToolResultMessage["content"] = [
    // A page every other step (6,000 to 14,000 characters), a short result of 1,000 to 2,000 between.
    { type: "text", text: at % 2 === 0 ? page(at, 6_000 + ((at * 37) % 9) * 1_000) : `result ${at} ${"x".repeat(1_000 + ((at * 13) % 11) * 100)}` },
  ];
  if (at % 5 === 0) {
    content.push({ type: "image", data: "ZmFrZQ==", mimeType: "image/png" });
  }
  return { role: "toolResult", toolCallId: `c${at}`, toolName: "sylo", content, isError: false, timestamp: 1 };
}

function run(): AgentMessage[] {
  return [person("Find me a flight."), ...Array.from({ length: STEPS }, (_, at) => [call(`c${at}`), result(at)]).flat()];
}

function sizeOf(message: AgentMessage): number {
  if (message.role === "toolResult") {
    return message.content.reduce((sum, part) => sum + (part.type === "text" ? part.text.length : PICTURE_CHARS), 0);
  }
  return JSON.stringify(message).length;
}

interface Measured {
  /** Of all the characters the calls before each call read, the share that call reads again from the start: what a provider's cache serves. */
  readonly shared: number;
  /** The calls whose context changes something the call before read. */
  readonly cuts: number;
}

function measure(all: readonly AgentMessage[], limits: FitLimits): Measured {
  let total = 0;
  let same = 0;
  let cuts = 0;
  let prior: AgentMessage[] = [];
  for (let step = 1; step <= STEPS; step += 1) {
    const now = fitContext(all.slice(0, HEAD + 1 + 2 * step), limits);
    let first = 0;
    while (first < prior.length && JSON.stringify(prior[first]) === JSON.stringify(now[first])) {
      first += 1;
    }
    cuts += first < prior.length ? 1 : 0;
    total += prior.reduce((sum, message) => sum + sizeOf(message), 0);
    same += now.slice(0, first).reduce((sum, message) => sum + sizeOf(message), 0);
    prior = now;
  }
  return { shared: same / total, cuts };
}

describe("a lab series' limits against the running cuts they replaced, on a long browser run", () => {
  const messages = run();
  const next = measure(messages, seriesFit(128_000));
  const running = measure(messages, RUNNING);

  test("at least 0.97 of what the calls read is what the call before read, with at most one cut in the run", () => {
    expect(next.shared).toBeGreaterThanOrEqual(0.97);
    expect(next.cuts).toBeLessThanOrEqual(1);
  });

  test("the running cuts read under 0.90, so this fails on a revert", () => {
    expect(running.shared).toBeLessThan(0.9);
    expect(running.cuts).toBeGreaterThan(next.cuts);
  });

  test("the default limits are what they were", () => {
    expect(FIT).toEqual({ kept: 120_000, cutBack: 60_000 });
    expect(RUNNING).toEqual({ kept: 80_000, cutBack: 10_000 });
  });
});

/**
 * A result is cut at most once. A run that walks well past every mark (a page of 3,000 to 20,000 characters on most steps, a picture on a look, a long list now and
 * then, a card's outcome and a manual, short results between), every call's context made as a run makes it (`fitContext`): each result's text is recorded at every call, and
 * none may change more than once over the run, whole to its one stand-in and never back. A result cut twice (once by each of the two trims, which weigh by different
 * measures and cross their marks on different calls), or cut and read whole again when the other trim moved, breaks the provider's cache from that message on, again.
 * A checkpoint of any call, carried on with the steps after it, must read what the run read.
 */
describe("a result is cut at most once over a run", () => {
  const sizes = [0, 0, 3_000, 6_000, 9_000, 12_000, 15_000, 20_000];
  const calls = 120;
  const outcome = "Signed it. ".repeat(180);

  function seeded(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** What a step answers with when it is no page: a long list, a card's outcome, a manual's text, or a short line. */
  const others = ["Clicked.", "list", outcome, `Usage ${"flag ".repeat(1_000)}`];
  const otherAt = (at: number): number => [0, 0, 0, 1, 2, 3, 0][at % 7] ?? 0;

  function textOf(at: number, size: number): string {
    const html = `Clicked.\nPage: "Results ${at}"\nURL: https://hotels.example.com/p/${at}\nTabs:\n  t1 (this one)\n${CONTENT_LINE}\n${`  e${at} link "Hotel ${at}"\n`.repeat(900)}`;
    const other = others[otherAt(at)] ?? "";
    if (size > 0) {
      return html.slice(0, size);
    }
    return other === "list" ? `list ${at} ${"y".repeat(9_000)}` : other;
  }

  /** `calls` steps: pages (an action line, the title, the address, tabs, `CONTENT_LINE`, the site's words), a picture on every `lookEvery`th, and between them the others. */
  function runOf(seed: number, lookEvery: number): AgentMessage[] {
    const next = seeded(seed);
    const messages: AgentMessage[] = [person("Find the cheapest hotel in Lisbon.")];
    for (let at = 0; at < calls; at += 1) {
      const size = sizes[Math.floor(next() * sizes.length)] ?? 0;
      const kind = size === 0 ? otherAt(at) : 0;
      const content: ToolResultMessage["content"] = [{ type: "text", text: textOf(at, size) }];
      if (at % lookEvery === 0) {
        content.push({ type: "image", data: `picture-${at}`, mimeType: "image/jpeg" });
      }
      const id = kind === 2 ? `outcome_${at}` : `c${at}`;
      const details = kind === 3 ? { details: { manual: true } } : {};
      messages.push(call(id), { role: "toolResult", toolCallId: id, toolName: "sylo", content, isError: false, timestamp: 1, ...details });
    }
    return messages;
  }

  /** What every message reads at each call of the run, as text. */
  const readings = (all: readonly AgentMessage[], fit: FitLimits): string[][] =>
    Array.from({ length: calls }, (_, at) => fitContext(all.slice(0, HEAD + 2 * (at + 1)), fit).map((message) => JSON.stringify(message)));

  /** How many times each message reads differently from the call before. */
  function changes(reads: readonly string[][]): Map<number, number> {
    const count = new Map<number, number>();
    for (const [step, now] of reads.entries()) {
      for (const [at, text] of (reads[step - 1] ?? []).entries()) {
        count.set(at, (count.get(at) ?? 0) + (text === now[at] ? 0 : 1));
      }
    }
    return count;
  }

  const limits: readonly [string, FitLimits][] = [
    ["the default", FIT],
    ["a lab series (128,000 tokens)", seriesFit(128_000)],
    ["a series at 32,000 tokens", seriesFit(32_000)],
  ];
  for (const [name, fit] of limits) {
    for (const [seed, lookEvery] of [
      [1, 3],
      [2, 5],
      [3, 1],
      [4, 9],
      [5, 2],
    ] as const) {
      test(`${name}: every result changes at most once, a checkpoint carried on reads the same (seed ${seed}, a look every ${lookEvery})`, () => {
        const all = runOf(seed, lookEvery);
        const reads = readings(all, fit);
        expect([...changes(reads)].filter(([, count]) => count > 1)).toEqual([]);
        // A checkpoint saved a third of the way, carried on with the steps after it, reads what the run read.
        for (const [step, now] of reads.entries()) {
          const saved = Math.floor(step / 3);
          const carried = fitContext([...fitContext(all.slice(0, HEAD + 2 * saved), fit), ...all.slice(HEAD + 2 * saved, HEAD + 2 * (step + 1))], fit);
          expect(carried.map((message) => JSON.stringify(message))).toEqual(now);
        }
        // A card's outcome reads as it was given at the end.
        const last = reads.at(-1) ?? [];
        const outcomes = all.flatMap((message, at) => (message.role === "toolResult" && message.toolCallId.startsWith("outcome_") ? [at] : []));
        expect(outcomes.filter((at) => last[at] !== JSON.stringify(all[at]))).toEqual([]);
      });
    }
  }

  test("a result whose text ends as a stand-in does is cut like any other, not read as cut already", () => {
    const forged = `a file ${"q".repeat(50_000)}\n${OLD_RESULT_LINE}`;
    const all: AgentMessage[] = [person("go")];
    for (let at = 0; at < 30; at += 1) {
      const text = at === 0 ? forged : `r ${at} ${"x".repeat(20_000)}`;
      all.push(call(`c${at}`), { role: "toolResult", toolCallId: `c${at}`, toolName: "sylo", content: [{ type: "text", text }], isError: false, timestamp: 1 });
    }
    const first = fitContext(all)[2];
    expect(first?.role === "toolResult" && first.content[0]?.type === "text" && first.content[0].text.length).toBe(
      OLD_RESULT_CHARS + 1 + OLD_RESULT_LINE.length,
    );
  });
});
