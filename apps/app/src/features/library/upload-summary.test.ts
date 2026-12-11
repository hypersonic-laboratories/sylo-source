// The overall line over several uploads: "Uploading 3 of 4 · 38%", the failures counted when nothing else is left, nothing for a single upload.
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (globalThis as { __DEV__?: boolean }).__DEV__ = true;
});

import { uploadSummary } from "./upload-summary";
import type { UploadJob } from "./uploads";

const job = (id: string, state: UploadJob["state"], size: number, sent: number): UploadJob => ({ id, name: id, size, sent, folder: null, state });

describe("the overall upload line", () => {
  it("is nothing for one upload", () => {
    expect(uploadSummary([job("a", "sending", 100, 50)])).toBeNull();
  });
  it("names the file now going and the share sent of the bytes that can still go", () => {
    const s = uploadSummary([job("a", "done", 100, 100), job("b", "done", 100, 100), job("c", "sending", 100, 50), job("d", "waiting", 100, 0)]);
    expect(s?.words).toBe("Uploading 3 of 4 · 63%");
    expect(s?.fraction).toBeCloseTo(0.625);
  });
  it("leaves a failed file out of the share and counts it only when nothing else is left", () => {
    expect(uploadSummary([job("a", "sending", 100, 50), job("b", "failed", 900, 0)])?.words).toBe("Uploading 1 of 2 · 50%");
    const s = uploadSummary([job("a", "failed", 10, 0), job("b", "failed", 10, 0)]);
    expect(s).toMatchObject({ words: "2 files didn’t upload", failed: true });
  });
});
