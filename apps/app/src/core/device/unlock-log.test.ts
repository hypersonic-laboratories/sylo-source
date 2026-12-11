// The Unlock Log's append runs nothing of the core's or the phone's key on the turn that asks for it, so the welcome that signs a session never
// waits on the entry's own signature.
import { describe, expect, it } from "vitest";
import type { FetchFn } from "./enroll.ts";
import { appendIntent, type LoggingDevice, unlockLog } from "./unlock-log.ts";

function device() {
  const calls: string[] = [];
  const logging: LoggingDevice = {
    account: () => new Uint8Array(32),
    logEntry: () => {
      calls.push("logEntry");
      return new Uint8Array([1]);
    },
    requestProof: () => {
      calls.push("requestProof");
      return new Uint8Array([2]);
    },
    requestProofAsync: async () => {
      calls.push("requestProofAsync");
      return new Uint8Array([3]);
    },
  };
  return { logging, calls };
}

const target = (fetch: FetchFn) => ({ origin: "https://api.example.com", backendToken: async () => "t", fetch, now: () => 1 });
const ok: FetchFn = async () => Response.json({ seq: 1, at: 1, hash: "AA" });

describe("the Unlock Log's append", () => {
  it("calls neither the entry's seal nor a request proof before its caller's turn ends, and signs the proof off the thread", async () => {
    const { logging, calls } = device();
    const statuses: number[] = [];
    unlockLog({ ...target(ok), appended: (status) => statuses.push(status) }, logging)(new Uint8Array([7]));
    expect(calls).toEqual([]);
    await Promise.resolve();
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls).toEqual(["logEntry", "requestProofAsync"]);
    expect(statuses).toEqual([200]);
  });

  it("falls back to the synchronous proof for a device that has none off the thread", async () => {
    const { logging, calls } = device();
    const { requestProofAsync: _, ...older } = logging;
    expect(await appendIntent(target(ok), older, new Uint8Array([7]))).toBe(200);
    expect(calls).toEqual(["logEntry", "requestProof"]);
  });
});
