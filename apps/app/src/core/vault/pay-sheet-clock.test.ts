import { beforeEach, describe, expect, it, vi } from "vitest";
import { appLog } from "../diagnostics/app-log.ts";
import { paySheetClock, sheetLog } from "./pay-sheet-clock.ts";

describe("the pay sheet's clock", () => {
  let now = 1000;
  beforeEach(() => {
    now = 1000;
    paySheetClock.reset(() => now);
  });

  it("says how long ago a request reached the device, and nothing for one it never heard", () => {
    expect(paySheetClock.since("pay-1")).toBeUndefined();
    paySheetClock.received("pay-1", 1);
    now = 1450;
    expect(paySheetClock.since("pay-1")).toBe(450);
  });

  it("counts from the task asking again", () => {
    paySheetClock.received("pay-1", 1);
    now = 5000;
    paySheetClock.received("pay-1", 2);
    now = 5100;
    expect(paySheetClock.since("pay-1")).toBe(100);
  });

  it("keeps only the newest requests", () => {
    for (let n = 0; n < 40; n += 1) {
      paySheetClock.received(`pay-${n}`, 1);
    }
    expect(paySheetClock.since("pay-0")).toBeUndefined();
    expect(paySheetClock.since("pay-39")).toBe(0);
  });

  it("writes a line of the sheet's timing to the client log and to logcat, content-free, and leaves out what is undefined", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const before = appLog.last;
    sheetLog({ step: "shown", request: "pay-1", asked: 1, ms: 420, native_ms: undefined });
    expect(appLog.last).toBe(before + 1);
    expect(appLog.since(before)[0]).toMatchObject({ event: "pay.sheet", fields: { step: "shown", request: "pay-1", asked: 1, ms: 420 } });
    expect(log).toHaveBeenCalledTimes(1);
    expect(String(log.mock.calls[0]?.[0])).toMatch(/^SYLO_PAYSHEET \d+ step=shown request=pay-1 asked=1 ms=420$/);
    log.mockRestore();
  });
});
