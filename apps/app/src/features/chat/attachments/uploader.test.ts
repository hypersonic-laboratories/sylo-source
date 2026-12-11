import { ATTACH_PART_BYTES } from "@sylo/protocol/client/attachments";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AttachEvent, AttachPart } from "@/core/chat/store";

import { Upload, type UploadEnd } from "./uploader";

type Result = Extract<AttachEvent, { kind: "attach_result" }>;

function bytes(length: number): Uint8Array {
  return new Uint8Array(length).fill(7);
}

function setup(length: number, stallMs?: number) {
  const parts: AttachPart[] = [];
  const percents: number[] = [];
  const ends: UploadEnd[] = [];
  let n = 0;
  const upload = new Upload({
    attach: "att1",
    name: "a.pdf",
    mime: "application/pdf",
    bytes: bytes(length),
    newId: () => `op${++n}`,
    put: (part) => parts.push(part),
    onProgress: (percent) => percents.push(percent),
    onEnd: (end) => ends.push(end),
    ...(stallMs === undefined ? {} : { stallMs }),
  });
  const say = (change: Partial<Result> & Pick<Result, "outcome">) => {
    const last = parts.at(-1);
    upload.hear({ kind: "attach_result", opId: last?.opId ?? "", attach: "att1", ...change });
  };
  return { upload, parts, percents, ends, say };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the upload of one attachment", () => {
  it("sends the first part at once and the next only after the one before was taken", () => {
    const t = setup(ATTACH_PART_BYTES * 2 + 10);
    t.upload.start();
    expect(t.parts.map((p) => p.part)).toEqual([1]);
    expect(t.parts[0]).toMatchObject({ attach: "att1", total: ATTACH_PART_BYTES * 2 + 10, parts: 3, name: "a.pdf", mime: "application/pdf" });
    t.say({ outcome: "part", received: 1 });
    expect(t.parts.map((p) => p.part)).toEqual([1, 2]);
    t.say({ outcome: "part", received: 2 });
    expect(t.parts.map((p) => p.part)).toEqual([1, 2, 3]);
    expect(t.parts.map((p) => p.opId)).toEqual(["op1", "op2", "op3"]);
  });

  it("reports progress that only goes up and stops short of 100 until your Sylo has kept it", () => {
    const t = setup(ATTACH_PART_BYTES * 3);
    t.upload.start();
    t.say({ outcome: "part", received: 1 });
    t.say({ outcome: "part", received: 2 });
    expect(t.percents).toEqual([33, 66]);
    t.say({ outcome: "done", what: "file", mime: "application/pdf", size: 5, pages: 2 });
    expect(t.percents.at(-1)).toBe(100);
    expect(t.percents).toEqual([...t.percents].sort((a, b) => a - b));
    expect(t.ends).toEqual([{ kind: "kept", kept: { what: "file", mime: "application/pdf", size: 5, pages: 2 } }]);
  });

  it("answers a one-part attachment with kept", () => {
    const t = setup(100);
    t.upload.start();
    t.say({ outcome: "done", what: "image", mime: "image/jpeg", size: 100, w: 3, h: 4 });
    expect(t.ends).toEqual([{ kind: "kept", kept: { what: "image", mime: "image/jpeg", size: 100, w: 3, h: 4 } }]);
  });

  it("ends with your Sylo's code when a part is refused, and sends no more", () => {
    const t = setup(ATTACH_PART_BYTES * 2);
    t.upload.start();
    t.say({ outcome: "refused", code: "not_allowed_type" });
    expect(t.ends).toEqual([{ kind: "failed", failure: "not_allowed_type" }]);
    t.say({ outcome: "part", received: 1 });
    expect(t.parts).toHaveLength(1);
  });

  it("ends as offline or unsupported as the session says", () => {
    const a = setup(10);
    a.upload.start();
    a.say({ outcome: "offline" });
    expect(a.ends).toEqual([{ kind: "failed", failure: "offline" }]);
    const b = setup(10);
    b.upload.start();
    b.say({ outcome: "unsupported" });
    expect(b.ends).toEqual([{ kind: "failed", failure: "unsupported" }]);
  });

  it("ignores an answer to another attachment or to a part it is no longer waiting on", () => {
    const t = setup(ATTACH_PART_BYTES * 2);
    t.upload.start();
    t.upload.hear({ kind: "attach_result", opId: "op1", attach: "other", outcome: "part", received: 1 });
    t.upload.hear({ kind: "attach_result", opId: "nope", attach: "att1", outcome: "part", received: 1 });
    expect(t.parts).toHaveLength(1);
    t.say({ outcome: "part", received: 1 });
    t.upload.hear({ kind: "attach_result", opId: "op1", attach: "att1", outcome: "part", received: 1 });
    expect(t.parts).toHaveLength(2);
  });

  it("lets the part in flight finish when stopped, then ends without sending another", () => {
    const t = setup(ATTACH_PART_BYTES * 3);
    t.upload.start();
    t.upload.stop();
    expect(t.ends).toEqual([]);
    t.say({ outcome: "part", received: 1 });
    expect(t.parts).toHaveLength(1);
    expect(t.ends).toEqual([{ kind: "stopped" }]);
  });

  it("ends as stalled when a part gets no answer", () => {
    const t = setup(ATTACH_PART_BYTES * 2, 1000);
    t.upload.start();
    vi.advanceTimersByTime(999);
    expect(t.ends).toEqual([]);
    vi.advanceTimersByTime(2);
    expect(t.ends).toEqual([{ kind: "failed", failure: "stalled" }]);
  });

  it("refuses empty bytes and bytes over the limit without sending anything", () => {
    const empty = setup(0);
    empty.upload.start();
    expect(empty.ends).toEqual([{ kind: "failed", failure: "unreadable_here" }]);
    const large = setup(100 * 1024 * 1024 + 1);
    large.upload.start();
    expect(large.ends).toEqual([{ kind: "failed", failure: "too_big_here" }]);
    expect(large.parts).toEqual([]);
  });
});
