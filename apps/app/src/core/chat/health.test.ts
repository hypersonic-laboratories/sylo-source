import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { healthProbe, healthUrlOf } from "./health.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("where the edge is asked", () => {
  it("is the connection's own host, over https or http as the socket is secure or not", () => {
    expect(healthUrlOf("wss://edge.example.com/connect")).toBe("https://edge.example.com/health");
    expect(healthUrlOf("ws://localhost:8787/connect")).toBe("http://localhost:8787/health");
    expect(healthUrlOf("not a url")).toBeUndefined();
  });
});

describe("asking the edge", () => {
  it("says whether anything answered, whatever it said", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("no", { status: 503 })));
    expect(await healthProbe("https://edge.example.com/health")()).toBe(true);
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Network request failed")));
    expect(await healthProbe("https://edge.example.com/health")()).toBe(false);
  });

  it("gives up on a request that never ends, after its moment", async () => {
    vi.stubGlobal(
      "fetch",
      (_url: string, init: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    const asked = healthProbe("https://edge.example.com/health", 1500)();
    await vi.advanceTimersByTimeAsync(1499);
    let settled = false;
    void asked.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await asked).toBe(false);
  });
});
