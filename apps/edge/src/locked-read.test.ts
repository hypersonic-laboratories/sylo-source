// A turn that opened Locked leaves no reply for a background reader: the view of the transcript the sweep, the journal and the search index read drops it.
import { describe, expect, it } from "vitest";
import { markLockedQuestions, withoutLockedReads } from "./locked-read.ts";

describe("locked_read: the transcript background readers see", () => {
  const messages = [{ seq: 1 }, { seq: 2 }, { seq: 3 }];
  const transcript = {
    bySeqs: async (seqs: readonly number[]) => messages.filter((each) => seqs.includes(each.seq)),
    between: async () => messages,
    latest: async (after: number) => messages.filter((each) => each.seq > after),
    latestSeq: async () => 3,
  };

  it("locked-read.skipped: a marked reply is in no read by number or by time, and the rest of the transcript is as it was", async () => {
    const view = withoutLockedReads(transcript, (seq) => seq === 2);
    expect(await view.bySeqs([1, 2, 3])).toEqual([{ seq: 1 }, { seq: 3 }]);
    expect(await view.between()).toEqual([{ seq: 1 }, { seq: 3 }]);
    expect(await view.latest(0)).toEqual([{ seq: 1 }, { seq: 3 }]);
    expect(await view.latestSeq()).toBe(3);
    expect(await withoutLockedReads(transcript, () => false).bySeqs([2])).toEqual([{ seq: 2 }]);
  });

  it("locked-read.question: the person's own question, and any message the turn read after the opening, is marked with its reply, so no reader sees the turn's words", async () => {
    const asked = new Set<number>();
    const replies = { note: (seq: number) => asked.add(seq) };
    const read: number[] = [1];
    const turns = { reading: () => read, thread: () => undefined };
    markLockedQuestions(turns, replies);
    expect([...asked]).toEqual([1]);
    // A message the turn took later is marked when the reply is committed.
    read.push(3);
    markLockedQuestions(turns, replies);
    expect([...asked]).toEqual([1, 3]);
    const view = withoutLockedReads(transcript, (seq) => asked.has(seq));
    expect(await view.bySeqs([1, 2, 3])).toEqual([{ seq: 2 }]);
    expect(await view.latest(0)).toEqual([{ seq: 2 }]);
    // A turn that read nothing marks nothing.
    const none = new Set<number>();
    markLockedQuestions({ reading: () => [], thread: () => undefined }, { note: (seq) => none.add(seq) });
    expect(none.size).toBe(0);
  });
});
