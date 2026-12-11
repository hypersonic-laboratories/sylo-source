// A task that waited on a sign-in or payment request when the object restarted is found again, once, and a request that ended or is still held is not.
import { describe, expect, it } from "vitest";
import { RequestWaits, type WaitStorage } from "./request-waits.ts";

function storage(): WaitStorage & { readonly values: Map<string, unknown> } {
  const values = new Map<string, unknown>();
  return { values, get: (key) => values.get(key), put: (key, value) => void values.set(key, structuredClone(value)) };
}

describe("the requests a task waits on, across a restart", () => {
  it("names the tasks whose request is gone, once, and leaves a request that is still held", () => {
    const kept = storage();
    const waits = new RequestWaits(kept);
    waits.hold("run-1", "req-1");
    waits.hold("run-2", "req-2");
    waits.hold("run-3", "req-3");
    // the instance that restarted holds no request: both tasks are told, and then there is nothing more to tell
    const restarted = new RequestWaits(kept);
    expect(restarted.orphaned((requestId) => requestId === "req-3")).toEqual(["run-1", "run-2"]);
    expect(new RequestWaits(kept).orphaned(() => false)).toEqual(["run-3"]);
    expect(new RequestWaits(kept).orphaned(() => false)).toEqual([]);
  });

  it("forgets a request that ended, so its task is never told it closed", () => {
    const kept = storage();
    const waits = new RequestWaits(kept);
    waits.hold("run-1", "req-1");
    waits.release("req-1");
    waits.release("req-never-held");
    expect(new RequestWaits(kept).orphaned(() => false)).toEqual([]);
  });
});
