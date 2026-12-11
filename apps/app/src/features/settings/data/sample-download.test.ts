// The sample-data build's download, through the same interface as the live one: it packs with a count, can be cancelled, then hands the
// samples' file over, and says under the row what the file holds. The file itself is ../exportData's, stood in for here.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../exportData", () => ({ downloadData: async () => "downloaded" }));

const { SampleDownload } = await import("./sample-download");

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the samples' download", () => {
  it("packs with a count of about how many, then hands the file over", async () => {
    let handed = 0;
    const download = new SampleDownload(async () => {
      handed += 1;
      return "shared";
    });
    const seen: string[] = [];
    download.subscribe(() => seen.push(download.getState().status));
    download.start();
    expect(download.getState()).toMatchObject({ status: "packing", progress: { records: 0, about: 240 } });
    download.start();
    await vi.runAllTimersAsync();
    expect(handed).toBe(1);
    expect(download.getState()).toMatchObject({ status: "done", how: "shared" });
    expect(seen.slice(-2)).toEqual(["handing", "done"]);
    download.settle();
    expect(download.getState()).toEqual({ status: "idle" });
    expect(download.note).toMatch(/^Prototype: the file holds this preview’s samples/);
  });

  it("stops at a cancel, and hands nothing over", async () => {
    let handed = 0;
    const download = new SampleDownload(async () => {
      handed += 1;
      return "downloaded";
    });
    download.start();
    await vi.advanceTimersByTimeAsync(400);
    download.cancel();
    await vi.runAllTimersAsync();
    expect(download.getState()).toEqual({ status: "cancelled" });
    expect(handed).toBe(0);
  });

  it("says it failed when the file couldn't be handed over", async () => {
    const download = new SampleDownload(() => Promise.reject(new Error("no")));
    download.start();
    await vi.runAllTimersAsync();
    expect(download.getState()).toMatchObject({ status: "failed" });
  });
});
