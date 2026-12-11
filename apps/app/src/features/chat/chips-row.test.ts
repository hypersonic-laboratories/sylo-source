import { describe, expect, it } from "vitest";

import { CHIPS_OMEGA, CHIPS_STEP_PX, chipsStepPt, glideFrames, isChipsRow, withoutStaleChips } from "./chips-row";
import { SEND_OMEGA } from "./end-follow";
import type { ChatItem } from "./store";

/** The row's height and the gap above it, as measured on the Xiaomi (130 + 12). */
const ROW = 142;

describe("a row of quick replies", () => {
  it("is exactly the message the loop writes: one block of buttons and nothing else", () => {
    expect(isChipsRow('```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Make it a page")])\n```')).toBe(true);
    expect(isChipsRow('```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Make it a page"), Button("Start it on GitHub")])\n```')).toBe(true);
    expect(isChipsRow("Make it a page")).toBe(false);
    expect(isChipsRow('Here.\n```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("One")])\n```')).toBe(false);
    expect(isChipsRow('```sylo-ui\nroot = Stack([Text("hi"), b])\nb = Buttons([Button("One")])\n```')).toBe(false);
    expect(isChipsRow('```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Pay", @Open("https://x.example"))])\n```')).toBe(false);
  });
});

describe("bringing a row in", () => {
  const frames = glideFrames(ROW);
  const steps = frames.slice(1).map((pos, at) => pos - (frames[at] as number));

  it("never moves the reply in one step: from rest, the first frame is a few pt and the fastest frame is a fraction of the row", () => {
    expect(steps[0]).toBeLessThan(5);
    expect(Math.max(...steps)).toBeLessThan(ROW / 8);
  });

  it("takes at least 200 ms to cover the row, and is there within half a second", () => {
    const at = (share: number) => frames.findIndex((pos) => pos >= ROW * share) * (1000 / 60);
    expect(at(0.5)).toBeGreaterThanOrEqual(70);
    expect(at(0.95)).toBeGreaterThanOrEqual(200);
    expect(at(0.99)).toBeLessThanOrEqual(500);
  });

  it("is gentler than the send's rise, which is a quarter of a second", () => {
    expect(CHIPS_OMEGA).toBeLessThan(SEND_OMEGA);
    const send = glideFrames(ROW, SEND_OMEGA);
    expect(Math.max(...steps)).toBeLessThan(Math.max(...send.slice(1).map((pos, at) => pos - (send[at] as number))));
  });

  it("only goes forward: it never overshoots the end it is brought to", () => {
    expect(Math.max(...frames)).toBeLessThanOrEqual(ROW + 0.001);
    expect(steps.every((step) => step >= 0)).toBe(true);
  });
});

describe("the step a late frame may take", () => {
  it("is under the 56 px a step may be, in device px, whatever the screen's pixel ratio", () => {
    expect(CHIPS_STEP_PX).toBeLessThan(56);
    for (const ratio of [1.5, 2, 2.625, 2.75, 3, 3.5]) expect(chipsStepPt(ratio) * ratio).toBeCloseTo(CHIPS_STEP_PX);
    expect(chipsStepPt(0)).toBe(CHIPS_STEP_PX);
  });
});

describe("quick replies in the thread", () => {
  const row = (id: string, ...labels: string[]) =>
    ({
      kind: "assistant",
      id,
      phase: "done",
      steps: [],
      text: `\`\`\`sylo-ui\nroot = Stack([b])\nb = Buttons([${labels.map((l) => `Button("${l}")`).join(", ")}])\n\`\`\``,
      textDone: true,
    }) as unknown as ChatItem;
  const say = (id: string, text: string) => ({ kind: "assistant", id, phase: "done", steps: [], text, textDone: true }) as unknown as ChatItem;
  const you = (id: string, text = "hi") => ({ kind: "user", id, text, delivery: "sent", at: 1 }) as unknown as ChatItem;
  const ids = (items: readonly ChatItem[]) => items.map((it) => it.id);

  it("stay under the last turn: nothing newer, so they are offered", () => {
    const thread = [you("u1"), say("a1", "Done."), row("c1", "Make it a page")];
    expect(withoutStaleChips(thread)).toBe(thread);
  });

  it("go once a message of theirs arrives", () => {
    expect(ids(withoutStaleChips([you("u1"), say("a1", "Done."), row("c1", "Make it a page"), you("u2", "Make it a page")]))).toEqual(["u1", "a1", "u2"]);
  });

  it("go once Sylo says anything more, a turn begun with no words yet included", () => {
    expect(ids(withoutStaleChips([say("a1", "Done."), row("c1", "Yes"), say("a2", "")]))).toEqual(["a1", "a2"]);
  });

  it("leave only the last when several rows pile up, and leave every other message alone", () => {
    const thread = [you("u1"), say("a1", "One."), row("c1", "A"), say("a2", "Two."), row("c2", "B"), row("c3", "C")];
    expect(ids(withoutStaleChips(thread))).toEqual(["u1", "a1", "a2", "c3"]);
  });

  it("do not touch a reply that holds buttons among other words, or a block that does something", () => {
    const mixed = say("a1", 'Here.\n```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("One")])\n```');
    expect(ids(withoutStaleChips([mixed, you("u1")]))).toEqual(["a1", "u1"]);
  });

  it("are gone from a history that is opened with many turns after them", () => {
    const thread: ChatItem[] = [];
    for (let i = 0; i < 12; i++) thread.push(you(`u${i}`), say(`a${i}`, `reply ${i}`), row(`c${i}`, "Yes", "No"));
    const shown = withoutStaleChips(thread);
    expect(shown.filter((it) => it.kind === "assistant" && isChipsRow(it.text)).map((it) => it.id)).toEqual(["c11"]);
  });
});
