import { describe, expect, it } from "vitest";
import { planRecitation, type ReciteNote } from "./recite.ts";
import { madeSource, type Source } from "./sources.ts";

const ids = (): (() => string) => {
  let n = 0;
  return () => {
    n += 1;
    return `S${String(n).padStart(21, "0")}`;
  };
};
const SHARED = "S000000000000000000shared";
const note = (id: number, at: number, into: ReciteNote["into"], over: Partial<ReciteNote> = {}): ReciteNote => ({
  id,
  at,
  legacy: [SHARED],
  sources: [{ source: SHARED }],
  into,
  ...over,
});

describe("the recitation of notes that cite a shared conversation", () => {
  it("moves each note to the source of where it was learned: a message at the time it was sent, or a conversation of the note's own", () => {
    const plan = planRecitation(
      [
        note(2, 9_000, { kind: "message", thread: "t1", seq: 4, sent: 1_000 }),
        note(1, 5_000, { kind: "conversation", key: "legacy_1", thread: "t1" }),
        note(3, 9_500, { kind: "message", thread: "t1", seq: 4, sent: 1_000 }),
      ],
      ids(),
    );
    expect(plan.refs.map((each) => each.id)).toEqual([1, 2, 3]);
    // the message source is one, shared by the two notes that came from it; each own conversation is made at its note's time
    expect(plan.sources).toHaveLength(2);
    const [own, message] = plan.sources as [Source, Source];
    expect(own).toMatchObject({ kind: "conversation", at: 5_000, key: "legacy_1", anchor: { thread: "t1" } });
    expect(message).toMatchObject({ kind: "message", at: 1_000, anchor: { thread: "t1", seq: 4 } });
    expect(plan.refs[1]?.sources).toEqual([{ source: message.source }]);
    expect(plan.refs[2]?.sources).toEqual([{ source: message.source }]);
    expect(plan.shared).toEqual([SHARED]);
  });

  it("finds a source an origin already has instead of making it again, so a second plan over the same store makes nothing", () => {
    const existing = madeSource({ kind: "message", thread: "t1", seq: 4 }, "S00000000000000000kept", 800);
    const plan = planRecitation([note(7, 9_000, { kind: "message", thread: "t1", seq: 4, sent: 800 })], ids(), [existing]);
    expect(plan.sources).toEqual([]);
    expect(plan.refs).toEqual([{ id: 7, sources: [{ source: existing.source }] }]);
  });

  it("keeps the note's other citations and drops a quote that was never known to be the person's, unless the note stays in a conversation", () => {
    const other = { source: "S00000000000000000000other", quote: "I moved" };
    const plan = planRecitation(
      [
        note(1, 5_000, { kind: "message", seq: 3, sent: 1_000 }, { sources: [{ source: SHARED, quote: "booked a table" }, other] }),
        note(2, 6_000, { kind: "conversation", key: "legacy_2" }, { sources: [{ source: SHARED, quote: "booked a table" }] }),
        // a note that already cites the place it goes to keeps one ref to it
        note(3, 7_000, { kind: "message", seq: 3, sent: 1_000 }, { sources: [{ source: SHARED }, other] }),
      ],
      ids(),
    );
    const message = plan.sources.find((source) => source.kind === "message");
    const own = plan.sources.find((source) => source.kind === "conversation");
    expect(plan.refs[0]?.sources).toEqual([{ source: message?.source }, other]);
    expect(plan.refs[1]?.sources).toEqual([{ source: own?.source, quote: "booked a table" }]);
    expect(plan.refs[2]?.sources).toEqual([{ source: message?.source }, other]);
  });

  it("moves a seed fact to the document of the seed", () => {
    const plan = planRecitation([note(1, 5_000, { kind: "document", key: "sylo-setup", title: "Setting up your Sylo" })], ids());
    expect(plan.sources).toEqual([expect.objectContaining({ kind: "document", key: "sylo-setup", title: "Setting up your Sylo" })]);
  });

  it("swaps every shared source a note cites for the one it goes to, and leaves none behind", () => {
    const other = "S000000000000000000other0";
    const plan = planRecitation(
      [
        note(
          1,
          5_000,
          { kind: "message", thread: "t1", seq: 4, sent: 1_000 },
          { legacy: [SHARED, other], sources: [{ source: SHARED }, { source: "kept", quote: "x" }, { source: other }] },
        ),
      ],
      ids(),
    );
    expect(plan.shared.toSorted()).toEqual([other, SHARED].toSorted());
    expect(plan.refs[0]?.sources).toEqual([{ source: plan.sources[0]?.source }, { source: "kept", quote: "x" }]);
  });
});
