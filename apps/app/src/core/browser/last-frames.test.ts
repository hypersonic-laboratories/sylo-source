import { afterEach, describe, expect, it } from "vitest";

import { forgetLastFrame, forgetLastFrames, KEPT_FRAME_MS, keepFrameFrom, keepLastFrame, lastFrameOf, subscribeKeptFrames } from "./last-frames.ts";

afterEach(() => forgetLastFrames());

const URI = "data:image/jpeg;base64,AAAA";

describe("the phone's last frame of a live video", () => {
  it("is kept for ten minutes, and no longer", () => {
    keepLastFrame("run-1", URI, 1_000);
    expect(lastFrameOf("run-1", 1_000 + KEPT_FRAME_MS)).toEqual({ uri: URI, at: 1_000 });
    expect(lastFrameOf("run-1", 1_000 + KEPT_FRAME_MS + 1)).toBeUndefined();
    // (and an expired one is gone, not merely hidden)
    expect(lastFrameOf("run-1", 1_001)).toBeUndefined();
  });

  it("is let go of when its task ends, and of every task's at sign-out", () => {
    keepLastFrame("run-1", URI, 1_000);
    keepLastFrame("run-2", URI, 1_000);
    forgetLastFrame("run-1");
    expect(lastFrameOf("run-1", 1_001)).toBeUndefined();
    expect(lastFrameOf("run-2", 1_001)).toBeDefined();
    forgetLastFrames();
    expect(lastFrameOf("run-2", 1_001)).toBeUndefined();
  });

  it("tells the screens that read it when one is kept or let go of", () => {
    let told = 0;
    const stop = subscribeKeptFrames(() => {
      told++;
    });
    keepLastFrame("run-1", URI, 1);
    forgetLastFrame("run-1");
    forgetLastFrame("run-1");
    stop();
    keepLastFrame("run-1", URI, 2);
    expect(told).toBe(2);
  });

  it("is read from the platform when the stream is let go of, and kept for its task when it comes", async () => {
    const asked: string[] = [];
    const keep = keepFrameFrom(
      async (url) => {
        asked.push(url);
        return url === "stream-1" ? URI : null;
      },
      () => 5_000,
    );
    keep("run-1", { stream: "stream-1" });
    keep("run-2", { stream: "stream-2" });
    await Promise.resolve();
    await Promise.resolve();
    expect(asked).toEqual(["stream-1", "stream-2"]);
    expect(lastFrameOf("run-1", 5_000)).toEqual({ uri: URI, at: 5_000 });
    expect(lastFrameOf("run-2", 5_000)).toBeUndefined();
  });

  it("keeps the picture of a view of pictures at once, with no read, and marks it", () => {
    const marks: string[] = [];
    let read = 0;
    const keep = keepFrameFrom(
      async () => {
        read += 1;
        return null;
      },
      () => 7_000,
      () => false,
      (name, runId) => void marks.push(`${name} ${runId}`),
      (jpeg) => `data:image/jpeg;base64,${jpeg.length}`,
    );
    keep("run-1", { jpeg: Uint8Array.from([1, 2, 3]) }, "leave");
    // (synchronously: the slot is cleared right after the call)
    expect(lastFrameOf("run-1", 7_000)).toEqual({ uri: "data:image/jpeg;base64,3", at: 7_000 });
    expect(marks).toEqual(["kept:picture run-1"]);
    expect(read).toBe(0);
  });

  it("keeps no picture of a pay run's view, and marks the stream it asks a read of before the read", async () => {
    const marks: string[] = [];
    const mark = (name: string, runId: string) => void marks.push(`${name} ${runId}`);
    keepFrameFrom(
      async () => URI,
      () => 1,
      () => true,
      mark,
      () => "data:image/jpeg;base64,AAAA",
    )("pay", { jpeg: Uint8Array.from([1]) }, "leave");
    expect(lastFrameOf("pay", 1)).toBeUndefined();
    expect(marks).toEqual(["kept:skip pay"]);
    keepFrameFrom(
      async () => URI,
      () => 1,
      () => false,
      mark,
    )("run-1", { stream: "stream-1" }, "hidden");
    // asked before its read answers
    expect(marks).toEqual(["kept:skip pay", "kept:asked run-1"]);
    await Promise.resolve();
    await Promise.resolve();
    expect(marks.at(-1)).toBe("kept:frame run-1");
  });

  it("is not kept for a task the platform says is not to be (a payment request's page may show what was typed), and a failed read keeps nothing", async () => {
    const keep = keepFrameFrom(
      async () => URI,
      () => 1,
      (runId) => runId === "pay",
    );
    keep("pay", { stream: "stream-1" });
    const fails = keepFrameFrom(
      async () => {
        throw new Error("no module");
      },
      () => 1,
    );
    fails("run-1", { stream: "stream-1" });
    await Promise.resolve();
    await Promise.resolve();
    expect(lastFrameOf("pay", 1)).toBeUndefined();
    expect(lastFrameOf("run-1", 1)).toBeUndefined();
  });

  it("keeps the newest non-empty read: an empty one (the native entry was taken already) leaves the frame held, and says so on the trace", async () => {
    const marks: string[] = [];
    let next: string | null = URI;
    let at = 1_000;
    const keep = keepFrameFrom(
      async () => next,
      () => at,
      () => false,
      (name, runId) => void marks.push(`${name} ${runId}`),
    );
    keep("run-1", { stream: "stream-1" });
    await Promise.resolve();
    await Promise.resolve();
    next = null;
    at = 2_000;
    keep("run-1", { stream: "stream-1" });
    await Promise.resolve();
    await Promise.resolve();
    expect(lastFrameOf("run-1", 2_000)).toEqual({ uri: URI, at: 1_000 });
    expect(marks).toEqual(["kept:asked run-1", "kept:frame run-1", "kept:asked run-1", "kept:none run-1"]);
  });

  it("marks a skipped task and a failed read, with no page, site or task word", async () => {
    const marks: string[] = [];
    const mark = (name: string, runId: string) => void marks.push(`${name} ${runId}`);
    keepFrameFrom(
      async () => URI,
      () => 1,
      () => true,
      mark,
    )("pay", { stream: "stream-1" });
    keepFrameFrom(
      async () => {
        throw new Error("no module");
      },
      () => 1,
      () => false,
      mark,
    )("run-1", { stream: "stream-1" });
    await Promise.resolve();
    await Promise.resolve();
    expect(marks).toEqual(["kept:skip pay", "kept:asked run-1", "kept:none run-1"]);
  });

  it("drops a read that was out when its task's frame was let go of (the task ended while the frame was being taken)", async () => {
    let answer: (uri: string | null) => void = () => undefined;
    const keep = keepFrameFrom(
      () => new Promise<string | null>((resolve) => (answer = resolve)),
      () => 1,
      () => false,
      () => undefined,
    );
    keep("run-1", { stream: "stream-1" });
    forgetLastFrame("run-1");
    answer(URI);
    await Promise.resolve();
    await Promise.resolve();
    expect(lastFrameOf("run-1", 1)).toBeUndefined();
    // a read asked for after the let-go is kept again (the next run of the same task is another page)
    keep("run-1", { stream: "stream-1" });
    answer(URI);
    await Promise.resolve();
    await Promise.resolve();
    expect(lastFrameOf("run-1", 1)).toBeDefined();
    // and a let-go of every frame drops the reads in flight too
    keep("run-2", { stream: "stream-2" });
    forgetLastFrames();
    answer(URI);
    await Promise.resolve();
    await Promise.resolve();
    expect(lastFrameOf("run-2", 1)).toBeUndefined();
  });
});
