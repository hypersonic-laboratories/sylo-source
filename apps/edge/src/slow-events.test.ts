import { describe, expect, it } from "vitest";
import type { LogEvent, LogFields } from "./log.ts";
import { watchSlow } from "./slow-events.ts";

function logged(): { readonly lines: { event: LogEvent; fields: LogFields }[]; readonly log: (event: LogEvent, fields: LogFields) => void } {
  const lines: { event: LogEvent; fields: LogFields }[] = [];
  return { lines, log: (event, fields) => lines.push({ event, fields }) };
}

describe("the slow-event watch", () => {
  it("logs nothing for an event that ends in time", async () => {
    const { lines, log } = logged();
    await expect(watchSlow("message", Promise.resolve("done"), { log, now: Date.now, queue: () => undefined, afterMs: 50 })).resolves.toBe("done");
    await scheduler.wait(80);
    expect(lines).toEqual([]);
  });

  it("logs a slow event while it runs, with what holds the frames' queue, and again when it ends", async () => {
    const { lines, log } = logged();
    const work = Promise.withResolvers<string>();
    const since = Date.now();
    const watched = watchSlow("alarm", work.promise, { log, now: Date.now, queue: () => ({ name: "frame:session", since }), afterMs: 50 });
    await scheduler.wait(80);
    expect(lines).toEqual([{ event: "event.slow", fields: { kind: "alarm", ms: expect.any(Number), queue: "frame:session", queue_ms: expect.any(Number) } }]);
    work.resolve("late");
    await expect(watched).resolves.toBe("late");
    expect(lines[1]).toEqual({ event: "event.slow_ended", fields: { kind: "alarm", ms: expect.any(Number), outcome: "ok" } });
  });

  it("passes a failure on to the caller, and logs it as failed when it was slow", async () => {
    const { lines, log } = logged();
    const work = Promise.withResolvers<never>();
    const watched = watchSlow("close", work.promise, { log, now: Date.now, queue: () => undefined, afterMs: 20 });
    await scheduler.wait(40);
    work.reject(new Error("broken"));
    await expect(watched).rejects.toThrow("broken");
    expect(lines.map(({ event, fields }) => [event, fields.outcome])).toEqual([
      ["event.slow", undefined],
      ["event.slow_ended", "failed"],
    ]);
    expect(lines[0]?.fields).not.toHaveProperty("queue");
  });

  it("logs a long event again while it runs, with the step it is at", async () => {
    const { lines, log } = logged();
    const work = Promise.withResolvers<void>();
    let step = "calls";
    const watched = watchSlow("alarm", work.promise, { log, now: Date.now, queue: () => undefined, step: () => step, afterMs: 20, againMs: 40 });
    await scheduler.wait(30);
    step = "pass:sweep";
    await scheduler.wait(50);
    work.resolve();
    await watched;
    expect(lines.map(({ event, fields }) => [event, fields.step])).toEqual([
      ["event.slow", "calls"],
      ["event.slow", "pass:sweep"],
      ["event.slow_ended", undefined],
    ]);
  });
});
