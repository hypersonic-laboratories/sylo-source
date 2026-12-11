import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CLIP_WAIT_MS, ClipMissing, ClipStore, MAX_HELD } from "./clips";

const BYTES = new Uint8Array([9, 8, 7]);

function harness() {
  const asked: string[] = [];
  let refuse = false;
  const clips = new ClipStore({
    ask: (clip) => {
      if (refuse) return undefined;
      asked.push(clip);
      return `req-${asked.length}`;
    },
  });
  return {
    clips,
    asked,
    offline: () => {
      refuse = true;
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a clip asked for", () => {
  it("is asked of your Sylo once, however many play it, and kept for the next play", async () => {
    const h = harness();
    const a = h.clips.get("c1");
    const b = h.clips.get("c1");
    expect(h.asked).toEqual(["c1"]);
    h.clips.hear({ kind: "voice_clip", requestId: "req-1", clip: "c1", format: "m4a", bytes: BYTES });
    expect(await a).toEqual({ bytes: BYTES, format: "m4a" });
    expect(await b).toEqual({ bytes: BYTES, format: "m4a" });
    expect(h.clips.has("c1")).toBe(true);
    await h.clips.get("c1");
    expect(h.asked).toHaveLength(1);
  });

  it("is missing when your Sylo keeps none", async () => {
    const h = harness();
    const got = h.clips.get("c1");
    h.clips.hear({ kind: "voice_clip_missing", requestId: "req-1", clip: "c1", code: "not_found" });
    await expect(got).rejects.toMatchObject({ name: "ClipMissing", reason: "gone" });
    expect(h.clips.has("c1")).toBe(false);
  });

  it("is missing, offline, when nothing could ask, and when the session says offline", async () => {
    const h = harness();
    const first = h.clips.get("c1");
    h.clips.hear({ kind: "voice_clip_missing", requestId: "req-1", clip: "c1", code: "offline" });
    await expect(first).rejects.toMatchObject({ reason: "offline" });
    h.offline();
    await expect(h.clips.get("c2")).rejects.toBeInstanceOf(ClipMissing);
  });

  it("is missing, late, when the answer never comes, and can be asked for again", async () => {
    const h = harness();
    const got = h.clips.get("c1");
    const settled = expect(got).rejects.toMatchObject({ reason: "late" });
    await vi.advanceTimersByTimeAsync(CLIP_WAIT_MS);
    await settled;
    void h.clips.get("c1");
    expect(h.asked).toEqual(["c1", "c1"]);
  });

  it("ignores an answer to a request it did not make", () => {
    const h = harness();
    h.clips.hear({ kind: "voice_clip", requestId: "nobody", clip: "c1", format: "m4a", bytes: BYTES });
    expect(h.clips.has("c1")).toBe(false);
  });
});

describe("a clip put by the app", () => {
  it("is played without asking", async () => {
    const h = harness();
    h.clips.put("local:1", { bytes: BYTES, format: "wav" });
    expect(await h.clips.get("local:1")).toEqual({ bytes: BYTES, format: "wav" });
    expect(h.asked).toEqual([]);
  });

  it("lets the oldest go when the cache outgrows its limit, the one just used last", async () => {
    const h = harness();
    const big = new Uint8Array(MAX_HELD / 2 - 1);
    h.clips.put("a", { bytes: big, format: "m4a" });
    h.clips.put("b", { bytes: big, format: "m4a" });
    await h.clips.get("a");
    h.clips.put("c", { bytes: big, format: "m4a" });
    expect(h.clips.has("a")).toBe(true);
    expect(h.clips.has("b")).toBe(false);
    expect(h.clips.has("c")).toBe(true);
  });

  it("lets everything go on reset, failing what waits", async () => {
    const h = harness();
    h.clips.put("a", { bytes: BYTES, format: "m4a" });
    const waiting = h.clips.get("b");
    const settled = expect(waiting).rejects.toBeInstanceOf(ClipMissing);
    h.clips.reset();
    await settled;
    expect(h.clips.has("a")).toBe(false);
  });
});
