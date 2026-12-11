import type { OnboardingFrame } from "@sylo/protocol/client/frames";
import { describe, expect, test } from "vitest";

import { type FactsShown, type FactsStage, factsStage, forward, NOTHING_SEEN, type PasteRow, pasteSeen } from "./facts-stage";

const marker = (imported: OnboardingFrame["import"]): OnboardingFrame => ({ type: "onboarding", email: "checked", import: imported });

const CARD: PasteRow = { kind: "assistant", id: "row-6", serverId: "beat-6" };
const PASTE: PasteRow = { kind: "user", id: "u1", importSource: "src-1" };
const BEAT8: PasteRow = { kind: "assistant", id: "row-8", serverId: "beat-8" };
const END: PasteRow = { kind: "assistant", id: "row-9", serverId: "beat-9", importSource: "src-1" };

describe("what the thread says of the paste after the card", () => {
  test("nothing before a paste; a paste on its way; a paste sent as a source; its end message", () => {
    expect(pasteSeen([CARD], "beat-6")).toEqual(NOTHING_SEEN);
    expect(pasteSeen([CARD, { kind: "user", id: "u0", importing: { phase: "sending" } }], "beat-6")).toEqual({
      source: undefined,
      ended: false,
      sending: true,
    });
    expect(pasteSeen([CARD, { kind: "user", id: "u0", importing: { phase: "refused" } }], "beat-6")).toEqual(NOTHING_SEEN);
    expect(pasteSeen([CARD, PASTE, BEAT8], "beat-6")).toEqual({ source: "src-1", ended: false, sending: false });
    expect(pasteSeen([CARD, PASTE, BEAT8, END], "beat-6")).toEqual({ source: "src-1", ended: true, sending: false });
  });

  test("a paste before the card is not the card's; with the card's row not found, the whole thread is read", () => {
    expect(pasteSeen([PASTE, END, CARD], "beat-6")).toEqual(NOTHING_SEEN);
    expect(pasteSeen([PASTE, BEAT8], "gone")).toEqual({ source: "src-1", ended: false, sending: false });
    expect(pasteSeen([PASTE, BEAT8], undefined)).toEqual({ source: "src-1", ended: false, sending: false });
  });

  test("a second paste after a failed one is the one the card is for; the first one's end does not end it", () => {
    const again: PasteRow = { kind: "user", id: "u2", importSource: "src-2" };
    expect(pasteSeen([CARD, PASTE, END, again], "beat-6")).toEqual({ source: "src-2", ended: false, sending: false });
  });
});

describe("the card's stage", () => {
  const seen = (rows: PasteRow[]) => pasteSeen([CARD, ...rows], "beat-6");

  test("never done before the import ends: the marker's imported comes as soon as your Sylo takes the paste", () => {
    expect(factsStage({ marker: marker("imported"), seen: seen([PASTE, BEAT8]), takesSources: true })).toBe("importing");
    expect(factsStage({ marker: marker("imported"), seen: seen([PASTE]), reading: { state: "reading" }, takesSources: true })).toBe("importing");
    // the reading done is not the import done: filing the facts is the rest of the task
    expect(factsStage({ marker: marker("imported"), seen: seen([PASTE]), reading: { state: "done", phase: "brought" }, takesSources: true })).toBe("importing");
    expect(factsStage({ marker: marker("imported"), seen: NOTHING_SEEN, takesSources: true })).toBe("importing");
    expect(factsStage({ marker: marker("imported"), seen: seen([PASTE, BEAT8, END]), takesSources: true })).toBe("done");
  });

  test("from a Sylo that says no import status (no end message, no phase), the reading's end is the end", () => {
    expect(factsStage({ marker: marker("imported"), seen: seen([PASTE, BEAT8]), reading: { state: "done" }, takesSources: true })).toBe("done");
    expect(factsStage({ marker: marker("imported"), seen: seen([PASTE, BEAT8]), reading: { state: "reading" }, takesSources: true })).toBe("importing");
  });

  test("a connection that takes no paste as a source brings the facts in at once: there the marker's imported is done", () => {
    expect(factsStage({ marker: marker("imported"), seen: NOTHING_SEEN, takesSources: false })).toBe("done");
  });

  test("a failed reading is failed, told by its status or by why it was cut; a stop by the person is not", () => {
    expect(factsStage({ marker: marker("imported"), seen: seen([PASTE]), reading: { state: "stopped", phase: "failed" }, takesSources: true })).toBe("failed");
    expect(factsStage({ marker: marker("imported"), seen: seen([PASTE, END]), reading: { state: "stopped", cut: "failed" }, takesSources: true })).toBe(
      "failed",
    );
    expect(factsStage({ marker: marker("imported"), seen: seen([PASTE]), reading: { state: "stopped", cut: "person" }, takesSources: true })).toBe("importing");
  });

  test("a cold start or a return to the app, with no marker and no reading yet, draws from the thread at once", () => {
    // what a resume has on its first draw: the thread, and nothing the connection says
    expect(factsStage({ marker: undefined, seen: seen([PASTE, BEAT8]), takesSources: false })).toBe("importing");
    expect(factsStage({ marker: undefined, seen: seen([PASTE, BEAT8, END]), takesSources: false })).toBe("done");
    expect(factsStage({ marker: undefined, seen: NOTHING_SEEN, takesSources: false })).toBe("before");
  });

  test("before a paste: the taps; skipped once Not now went through", () => {
    expect(factsStage({ marker: marker("asked"), seen: NOTHING_SEEN, takesSources: true })).toBe("before");
    expect(factsStage({ marker: marker("skipped"), seen: NOTHING_SEEN, takesSources: true })).toBe("skipped");
  });
});

describe("the stage drawn never goes back", () => {
  const at = (stage: FactsStage, source?: string, brought?: number): FactsShown => ({
    stage,
    ...(source === undefined ? {} : { source }),
    ...(brought === undefined ? {} : { brought }),
  });

  test("a return to the app with the marker gone keeps what the card showed", () => {
    expect(forward(at("done", "src-1"), at("before"))).toEqual(at("done", "src-1"));
    expect(forward(at("importing", "src-1"), at("before"))).toEqual(at("importing", "src-1"));
    expect(forward(at("skipped"), at("before"))).toEqual(at("skipped"));
    expect(forward(at("done", "src-1"), at("importing", "src-1"))).toEqual(at("done", "src-1"));
  });

  test("live inputs move it on", () => {
    expect(forward(undefined, at("importing", "src-1"))).toEqual(at("importing", "src-1"));
    expect(forward(at("importing", "src-1"), at("done", "src-1", 48))).toEqual(at("done", "src-1", 48));
    expect(forward(at("importing", "src-1"), at("failed", "src-1"))).toEqual(at("failed", "src-1"));
    expect(forward(at("importing"), at("done", "src-1"))).toEqual(at("done", "src-1"));
  });

  test("what came of an end may be told more exactly: a failure told late, a count told late", () => {
    expect(forward(at("done", "src-1"), at("failed", "src-1"))).toEqual(at("failed", "src-1"));
    expect(forward(at("failed", "src-1"), at("done", "src-1"))).toEqual(at("failed", "src-1"));
    expect(forward(at("done", "src-1"), at("done", "src-1", 12))).toEqual(at("done", "src-1", 12));
    expect(forward(at("done", "src-1", 12), at("done", "src-1"))).toEqual(at("done", "src-1", 12));
  });

  test("a new paste is a new try and starts from what it says", () => {
    expect(forward(at("failed", "src-1"), at("importing", "src-2"))).toEqual(at("importing", "src-2"));
  });

  test("over a whole run of inputs, the rank drawn never drops", () => {
    const rank: Record<FactsStage, number> = { before: 0, importing: 1, done: 2, failed: 2, skipped: 2 };
    const inputs = [at("before"), at("importing", "src-1"), at("before"), at("done", "src-1"), at("before"), at("importing", "src-1"), at("before")];
    let shown: FactsShown | undefined;
    let last = 0;
    for (const now of inputs) {
      shown = forward(shown, now);
      expect(rank[shown.stage]).toBeGreaterThanOrEqual(last);
      last = rank[shown.stage];
    }
    expect(shown).toEqual(at("done", "src-1"));
  });
});
