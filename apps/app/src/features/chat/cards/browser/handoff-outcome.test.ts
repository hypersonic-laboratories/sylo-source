import { describe, expect, it } from "vitest";

import { ENDED_BY_CLOSE, ENDED_BY_STOP } from "../../browser/live/items";
import { clip, handedBackLine, handoffOutcome, handoffReceipts } from "./handoff-outcome";

const base = { stoppedTurn: false, handedBack: false, note: undefined };

describe("a Your turn card's outcome", () => {
  it("waits while unanswered, and reads a stop or a close as such", () => {
    expect(handoffOutcome({ ...base, answer: undefined })).toBeNull();
    expect(handoffOutcome({ ...base, answer: undefined, stoppedTurn: true })).toBe("stopped");
    expect(handoffOutcome({ ...base, answer: { outcome: "done", picked: [ENDED_BY_STOP] } })).toBe("stopped");
    expect(handoffOutcome({ ...base, answer: { outcome: "done", picked: [ENDED_BY_CLOSE] } })).toBe("closed");
  });

  it("says the person took control only when they did", () => {
    expect(handoffOutcome({ ...base, answer: { outcome: "done" }, handedBack: true })).toBe("done");
    expect(handoffOutcome({ ...base, answer: { outcome: "done" }, handedBack: true, note: "Ticked the box" })).toBe("note");
    // answered done, but the control never changed hands: the sign-in went through on their phone, or the task went on
    expect(handoffOutcome({ ...base, answer: { outcome: "done" } })).toBe("carried-on");
    expect(handoffOutcome({ ...base, answer: { outcome: "declined" } })).toBe("declined");
  });
});

describe("the receipt of a hand-back with a note", () => {
  it("quotes the person's words", () => {
    expect(handedBackLine("Ticked the box. All yours.")).toBe("You handed it back: “Ticked the box. All yours.”");
  });

  it("drops the quotes when there is nothing to show, never “”", () => {
    for (const note of [undefined, "", "   ", " \n ", "\u200b", "\u200b \u2060"]) {
      expect(handedBackLine(note)).toBe("You handed it back");
    }
  });

  it("cuts a long note at a word", () => {
    const long = "word ".repeat(40);
    const line = handedBackLine(long);
    expect(line.endsWith("…”")).toBe(true);
    expect(clip(long, 60).length).toBeLessThanOrEqual(61);
  });
});

describe("the receipts of a hand-over", () => {
  it("say what the person did, with their note when they wrote one, for the card of a browser opened for them as for a Your turn card", () => {
    const receipts = handoffReceipts("Sylo", "Ticked the box.");
    expect(receipts.note.text).toBe("You handed it back: “Ticked the box.”");
    expect(receipts.declined.text).toBe("You said not now. Sylo stopped here.");
    expect(receipts.closed.text).toBe("You didn’t take control");
    expect(receipts.done.text).toBe("You took control and handed it back");
    expect(receipts["carried-on"].text).toBe("Sylo carried on");
  });

  it("tells a task that went on by itself as one quiet line, never the check of something done", () => {
    const receipts = handoffReceipts("Sylo", undefined);
    expect(receipts["carried-on"].mark).toBe("line");
    expect(receipts["carried-on"].mark).not.toBe("done");
    // what the person did keeps its check; what ended without them keeps its dash
    expect(receipts.done.mark).toBe("done");
    expect(receipts.stopped.mark).toBe("neutral");
  });
});
