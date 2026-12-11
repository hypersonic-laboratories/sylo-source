import { describe, expect, it } from "vitest";

import { existsSync } from "../../ui/headlessChrome";

import { edgesOf, gapBetween, gapOfRun, ROW_GAP, rowGap } from "./row-gap";
import { STAMP_GAP } from "./stamps";
import type { AssistantItem, ChatItem } from "./store";

const T = 1_800_000_000_000;
const user = (id: string, over: Record<string, unknown> = {}) => ({ kind: "user", id, text: "hi", at: T, ...over }) as unknown as ChatItem;
const reply = (id: string, over: Partial<AssistantItem> = {}) =>
  ({ kind: "assistant", id, text: "words", steps: [], phase: "done", startedAt: T, ...over }) as unknown as ChatItem;
const card = { request: { id: "r" }, at: 0 };
const file = { artifact: { id: "a" }, at: 0 };

const RUN = 4;
const BREAK = 16;
const LINE = 22;

describe("the two gaps", () => {
  it("are 4 inside a run and 16 at a break, whatever the window", () => {
    expect(ROW_GAP).toEqual({ run: RUN, break: BREAK });
    // no window argument exists, and the hook that read the window is gone
    expect(gapBetween.length).toBe(2);
    expect(existsSync(new URL("./use-row-gap.ts", import.meta.url))).toBe(false);
  });

  it("are the references' ratios of a 22 line: a run about 0.19 of it, a break within 2 of 0.75 to 0.84 of it, both on the 4 pt grid", () => {
    expect(Math.abs(ROW_GAP.run / LINE - 0.19)).toBeLessThanOrEqual(0.02);
    expect(Math.abs(ROW_GAP.break - 0.75 * LINE)).toBeLessThanOrEqual(2);
    expect(Math.abs(ROW_GAP.break - 0.84 * LINE)).toBeLessThanOrEqual(3);
    expect(ROW_GAP.run % 4).toBe(0);
    expect(ROW_GAP.break % 4).toBe(0);
  });

  it("choose a run by one question: gapOfRun", () => {
    expect(gapOfRun(true)).toBe(RUN);
    expect(gapOfRun(false)).toBe(BREAK);
  });

  it("are, between the parts of one reply, 4 from words to words and 16 on any card edge", () => {
    expect(gapBetween("words", "words")).toBe(RUN);
    expect(gapBetween("words", "card")).toBe(BREAK);
    expect(gapBetween("card", "words")).toBe(BREAK);
    expect(gapBetween("card", "card")).toBe(BREAK);
  });
});

describe("the edges of a row", () => {
  it("are words for a bubble and a reply's text, and a card for what is drawn as one", () => {
    expect(edgesOf(user("u"))).toEqual({ top: "words", bottom: "words" });
    expect(edgesOf(reply("w"))).toEqual({ top: "words", bottom: "words" });
    for (const over of [
      { cards: [{}] as never },
      { artifacts: [file] as never },
      { requests: [card] as never },
      { approval: {} as never },
      { phoneCall: { callId: "c" } as never },
      { started: { runId: "1", title: "t", emoji: "x" } },
    ] as Partial<AssistantItem>[]) {
      expect(edgesOf(reply("c", { text: "", ...over })), JSON.stringify(Object.keys(over))).toEqual({ top: "card", bottom: "card" });
    }
  });

  it("are split for a reply with words and then a card: words over it, a card under it", () => {
    expect(edgesOf(reply("m", { cards: [{}] as never }))).toEqual({ top: "words", bottom: "card" });
    expect(edgesOf(reply("m", { started: { runId: "1", title: "t", emoji: "x" } }))).toEqual({ top: "card", bottom: "words" });
    // a ledger is words, and a stopped or failed line ends a reply in words
    expect(edgesOf(reply("m", { steps: [{}] as never, artifacts: [file] as never }))).toEqual({ top: "words", bottom: "card" });
    expect(edgesOf(reply("m", { artifacts: [file] as never, phase: "failed" }))).toEqual({ top: "words", bottom: "words" });
  });
});

describe("rowGap", () => {
  it("is nothing over the first row", () => {
    expect(rowGap(undefined, reply("a"))).toBe(0);
    expect(rowGap(undefined, user("a"))).toBe(0);
  });

  it("is 4 between two rows of one speaker", () => {
    expect(rowGap(reply("a"), reply("b"))).toBe(RUN);
    expect(rowGap(user("a"), user("b"))).toBe(RUN);
  });

  it("is 16 at a sender change, both ways", () => {
    expect(rowGap(user("a"), reply("b"))).toBe(BREAK);
    expect(rowGap(reply("a"), user("b"))).toBe(BREAK);
  });

  it("is 16 with a card on either side", () => {
    expect(rowGap(user("a"), reply("c", { text: "", cards: [{}] as never }))).toBe(BREAK);
    expect(rowGap(reply("c", { text: "", approval: {} as never }), user("b"))).toBe(BREAK);
    expect(rowGap(reply("a"), reply("c", { text: "", cards: [{}] as never }))).toBe(BREAK);
    expect(rowGap(reply("c", { text: "", cards: [{}] as never }), reply("b"))).toBe(BREAK);
    expect(rowGap(reply("a"), reply("n", { noted: [{}] as never }))).toBe(RUN);
    expect(rowGap(reply("n", { noted: [{}] as never }), reply("b"))).toBe(BREAK);
  });

  it("is 16 under a pause long enough for a time, and 4 just short of it", () => {
    expect(rowGap(reply("a", { startedAt: T }), reply("b", { startedAt: T + STAMP_GAP }))).toBe(BREAK);
    expect(rowGap(user("a", { at: T }), user("b", { at: T + STAMP_GAP }))).toBe(BREAK);
    expect(rowGap(reply("a", { startedAt: T }), reply("b", { startedAt: T + STAMP_GAP - 1 }))).toBe(RUN);
  });

  it("is 16 at a quote, a Not sent line, and a reply led by its ledger or with no words", () => {
    expect(rowGap(user("a"), user("b", { text: "> hi\n\nwhich?" }))).toBe(BREAK);
    expect(rowGap(reply("a"), reply("b", { text: "> hi\n\nyes" }))).toBe(BREAK);
    expect(rowGap(user("a", { delivery: "not_sent" }), user("b"))).toBe(BREAK);
    expect(rowGap(reply("a"), reply("b", { steps: [{}] as never }))).toBe(BREAK);
    expect(rowGap(reply("a"), reply("b", { text: "" }))).toBe(BREAK);
  });

  it("is the same whichever card it is: a call, a chip, a file, an ask, an approval or options, above or below", () => {
    const cards: ChatItem[] = [
      reply("cards", { text: "", cards: [{}] as never }),
      reply("file", { text: "", artifacts: [file] as never }),
      reply("ask", { text: "", requests: [card] as never }),
      reply("approval", { text: "", approval: {} as never }),
      reply("call", { text: "", phoneCall: { callId: "c" } as never }),
      reply("chip", { text: "", started: { runId: "1", title: "t", emoji: "x" } }),
    ];
    const gaps = new Set<number>();
    for (const c of cards) for (const w of [user("u"), reply("words"), ...cards]) gaps.add(rowGap(c, w)).add(rowGap(w, c));
    expect([...gaps]).toEqual([BREAK]);
  });
});
