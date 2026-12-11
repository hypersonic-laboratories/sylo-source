// What the model's cache can hold of a browser run: the chars a call reads that the call before it read the same, from the start up to the first message
// that differs. Replays a 40-step run built like a real one (an action line, the page with its tabs and `CONTENT_LINE`, a look picture now and then)
// through the pipeline a run reads its messages by, and measures that share. A trim that cuts one page at the back of the run on every call moves the
// start of what changed by about three steps a call and holds about two thirds of it (measured 61% and 65% on the rule this replaced); one batch cut holds more.
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { CONTENT_LINE } from "@sylo/protocol/box/observation";
import { describe, expect, it } from "vitest";
import { latestPageOnly, latestPictureOnly } from "./browser-context.ts";
import { fitContext } from "./context-fit.ts";

/** What the system prompt and the tool manual come to (about 8,000 tokens): the same on every call, so it is always in the shared start. */
const SYSTEM_CHARS = 32_000;

const STEPS = 40;
const PAGE_SIZES = [0, 0, 3000, 6000, 9000, 12000, 15000, 20000];
const SEEDS = [1, 2, 3, 4, 5, 6, 7, 8];

function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The messages after `steps` steps: the brief, then per step a reply with its command and the result (a page of the given size, or a short line), and a picture on a look. */
function runOf(seed: number, lookEvery: number, steps: number): AgentMessage[] {
  const next = seeded(seed);
  const messages: AgentMessage[] = [{ role: "user", content: "Find the cheapest hotel in Lisbon.", timestamp: 0 }];
  for (let at = 0; at < steps; at += 1) {
    const size = PAGE_SIZES[Math.floor(next() * PAGE_SIZES.length)] ?? 0;
    const look = at % lookEvery === 0;
    messages.push({
      role: "assistant",
      content: [{ type: "toolCall", id: `c${at}`, name: "sylo", arguments: { command: look ? "sylo browser look" : "sylo browser click --ref e1" } }],
      timestamp: 0,
    } as unknown as AgentMessage);
    const text =
      size === 0
        ? `Did type.`
        : `Did click.\nPage: "Results ${at}"\nURL: https://hotels.example.com/p/${at}\nTabs:\n  t1 (this one)\n${CONTENT_LINE}\n${`  e${at} link "Hotel ${at}" from £${at + 50} a night\n`.repeat(400)}`.slice(
            0,
            size,
          );
    messages.push({
      role: "toolResult",
      toolCallId: `c${at}`,
      toolName: "sylo",
      isError: false,
      timestamp: 0,
      content: look
        ? [
            { type: "text", text },
            { type: "image", data: `picture-${at}-${"x".repeat(5000)}`, mimeType: "image/jpeg" },
          ]
        : [{ type: "text", text }],
    } as unknown as AgentMessage);
  }
  return messages;
}

/** What a call reads: the pipeline `runs.ts` puts a browser run's messages through. */
const readBy = (messages: readonly AgentMessage[]): AgentMessage[] => latestPictureOnly(fitContext(messages));

const sizes = (messages: readonly AgentMessage[]): number[] => messages.map((message) => JSON.stringify(message).length);

/** The share of all the chars the calls read that the call before them read the same, and how many calls started to differ before the end of what they had read. */
function replay(seed: number, lookEvery: number): { share: number; breaks: number; heavy: number } {
  let shared = 0;
  let total = 0;
  let breaks = 0;
  let before: string[] = [];
  for (let step = 1; step <= STEPS; step += 1) {
    const read = readBy(runOf(seed, lookEvery, step));
    const now = read.map((message) => JSON.stringify(message));
    const lengths = sizes(read);
    let same = 0;
    while (same < before.length && before[same] === now[same]) {
      same += 1;
    }
    shared += SYSTEM_CHARS + lengths.slice(0, same).reduce((sum, size) => sum + size, 0);
    total += SYSTEM_CHARS + lengths.reduce((sum, size) => sum + size, 0);
    if (before.length > 0 && same < before.length) {
      breaks += 1;
    }
    before = now;
  }
  const all = runOf(seed, lookEvery, STEPS);
  const heavy = all.reduce((sum, message) => sum + (message.role === "toolResult" ? JSON.stringify(message.content).length : 0), 0);
  return { share: shared / total, breaks, heavy };
}

describe("a browser run's cache", () => {
  // Looking every step is the worst case: each look adds 6,000 characters to what is held, so a batch comes sooner. Measured on the rule this
  // replaced, 60.7% and 64.5%; here 83.8% and 88.5%.
  for (const [lookEvery, bar] of [
    [1, 0.83],
    [6, 0.85],
  ] as const) {
    it(`holds at least ${Math.round(bar * 100)}% of what its calls read from one call to the next, looking every ${lookEvery} step(s), and breaks only at a batch`, () => {
      const runs = SEEDS.map((seed) => replay(seed, lookEvery));
      const share = runs.reduce((sum, run) => sum + run.share, 0) / runs.length;
      expect(share).toBeGreaterThanOrEqual(bar);
      for (const run of runs) {
        // A batch cut once the pages and pictures pass the mark, and then about 60,000 characters have to come before the next.
        expect(run.breaks).toBeLessThanOrEqual(Math.ceil(run.heavy / 60_000) + 1);
      }
    });
  }

  it("reads the same after the trim is applied again, at every call", () => {
    for (let step = 1; step <= STEPS; step += 1) {
      const read = latestPageOnly(runOf(3, 3, step));
      expect(latestPageOnly(read)).toEqual(read);
      expect(readBy(read)).toEqual(readBy(runOf(3, 3, step)));
    }
  });

  it("reads after a restart what it would have read without one", () => {
    for (const restartAt of [10, 20, 30]) {
      const whole = runOf(5, 3, STEPS);
      // The checkpoint keeps what the run had read to that point, and the steps after it are added.
      const saved = readBy(whole.slice(0, 1 + 2 * restartAt));
      const carried = [...saved, ...whole.slice(1 + 2 * restartAt)];
      expect(readBy(carried)).toEqual(readBy(whole));
    }
  });
});
