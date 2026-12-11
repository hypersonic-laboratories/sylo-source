import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchTables } from "./watch";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("watching an open app's tables", () => {
  const setup = () => {
    let rows: unknown = [{ id: "a" }];
    let writes = 0;
    const onChange = vi.fn();
    const stop = watchTables({ tables: ["days"], read: async () => rows, writes: () => writes, onChange, everyMs: 1000 });
    return { onChange, stop, set: (next: unknown) => (rows = next), write: () => writes++ };
  };

  it("says nothing while the rows are what they were", async () => {
    const { onChange, stop } = setup();
    await vi.advanceTimersByTimeAsync(3500);
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });

  it("tells when a row was added from outside, once, and then watches the new rows", async () => {
    const { onChange, stop, set } = setup();
    await vi.advanceTimersByTimeAsync(1100);
    set([{ id: "a" }, { id: "b", day: "2026-11-14" }]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onChange).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(onChange).toHaveBeenCalledTimes(1);
    stop();
  });

  it("does not draw the screen again for a change the screen itself made", async () => {
    const { onChange, stop, set, write } = setup();
    await vi.advanceTimersByTimeAsync(1100);
    write();
    set([{ id: "a" }, { id: "b" }]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });

  it("stops, and skips a read that fails", async () => {
    const onChange = vi.fn();
    const stop = watchTables({ tables: ["t"], read: async () => Promise.reject(new Error("unavailable")), writes: () => 0, onChange, everyMs: 1000 });
    await vi.advanceTimersByTimeAsync(2500);
    stop();
    expect(onChange).not.toHaveBeenCalled();
  });
});
