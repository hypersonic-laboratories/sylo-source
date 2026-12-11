import { ATTACH_PART_BYTES } from "@sylo/protocol/client/attachments";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AttachPart } from "@/core/chat/store";

import { BAR_FLOOR, barOf, barValue } from "./progress";
import { type Picked, type Prepared, Staging } from "./staging";

const file = (name: string): Picked => ({ name, mime: "application/pdf", size: 20_000, kind: "file", source: name });

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function queue() {
  let n = 0;
  const parts: AttachPart[] = [];
  const staging = new Staging({
    newId: () => `id${++n}`,
    takes: () => true,
    put: (part) => parts.push(part),
    prepare: async (chip): Promise<Prepared> => ({ bytes: new Uint8Array(ATTACH_PART_BYTES * 4).fill(1), name: chip.name, mime: chip.mime }),
    sent: () => {},
  });
  const flush = () => vi.advanceTimersByTimeAsync(0);
  /** Answers the newest part sent by the chip at `index` (the first by default). */
  const answer = async (index = 0) => {
    const attach = staging.getSnapshot().chips[index]?.attach;
    const last = parts.findLast((part) => part.attach === attach);
    if (last === undefined) throw new Error("nothing sent");
    const base = { kind: "attach_result" as const, opId: last.opId, attach: last.attach };
    staging.hear(
      last.part === last.parts
        ? { ...base, outcome: "done", what: "file", mime: last.mime, size: last.total }
        : { ...base, outcome: "part", received: last.part },
    );
    await flush();
  };
  const refuse = async () => {
    const last = parts.at(-1);
    if (last === undefined) throw new Error("nothing sent");
    staging.hear({ kind: "attach_result", opId: last.opId, attach: last.attach, outcome: "refused", code: "too_big" });
    await flush();
  };
  /** Each chip's bar as the chip would draw it now. */
  const bars = () => staging.getSnapshot().chips.map((chip) => barOf(chip));
  return { staging, flush, answer, refuse, bars };
}

describe("a chip's progress bar", () => {
  it("has none while queued, a sliver once its upload begins, and fills as its parts are kept", async () => {
    const t = queue();
    t.staging.add([file("a.pdf"), file("b.pdf"), file("c.pdf"), file("d.pdf"), file("e.pdf")]);
    await t.flush();
    // four go up side by side; the fifth waits for a place
    expect(t.bars()).toEqual([
      { shown: true, fraction: BAR_FLOOR },
      { shown: true, fraction: BAR_FLOOR },
      { shown: true, fraction: BAR_FLOOR },
      { shown: true, fraction: BAR_FLOOR },
      { shown: false, fraction: 0 },
    ]);
    await t.answer();
    expect(t.bars()[0]).toEqual({ shown: true, fraction: 0.25 });
    await t.answer();
    expect(t.bars()[0]).toEqual({ shown: true, fraction: 0.5 });
    await t.answer();
    expect(t.bars()[0]).toEqual({ shown: true, fraction: 0.75 });
  });

  it("gives each chip its own bar: one finishing starts the waiting one's, and the finished one's goes", async () => {
    const t = queue();
    t.staging.add([file("a.pdf"), file("b.pdf"), file("c.pdf"), file("d.pdf"), file("e.pdf")]);
    await t.flush();
    for (let part = 0; part < 4; part++) await t.answer();
    expect(t.bars()).toEqual([
      { shown: false, fraction: 1 },
      { shown: true, fraction: BAR_FLOOR },
      { shown: true, fraction: BAR_FLOOR },
      { shown: true, fraction: BAR_FLOOR },
      { shown: true, fraction: BAR_FLOOR },
    ]);
  });

  it("goes when an upload fails, and comes back from the start on Retry", async () => {
    const t = queue();
    t.staging.add([file("a.pdf")]);
    await t.flush();
    await t.answer();
    await t.refuse();
    const failed = t.staging.getSnapshot().chips[0];
    expect(failed?.phase).toBe("failed");
    expect(t.bars()).toEqual([{ shown: false, fraction: 0 }]);
    t.staging.retry(failed?.id ?? "");
    await t.flush();
    expect(t.bars()).toEqual([{ shown: true, fraction: BAR_FLOOR }]);
  });
});

describe("the value a bar reports", () => {
  it("is a whole percent while uploading, and nothing else of the time", () => {
    expect(barValue({ phase: "uploading", percent: 41.6 })).toEqual({ min: 0, max: 100, now: 42 });
    expect(barValue({ phase: "queued", percent: 0 })).toBeUndefined();
    expect(barValue({ phase: "ready", percent: 100 })).toBeUndefined();
    expect(barValue({ phase: "failed", percent: 30 })).toBeUndefined();
  });

  it("never draws past full or below the sliver", () => {
    expect(barOf({ phase: "uploading", percent: 140 }).fraction).toBe(1);
    expect(barOf({ phase: "uploading", percent: -3 }).fraction).toBe(BAR_FLOOR);
  });
});
