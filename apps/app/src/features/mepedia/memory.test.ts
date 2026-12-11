// The sample choices for What Sylo keeps (./memory) are the sample-data build's alone. The module is loaded in every build, with the
// sample chat's script: a build with a backend must read no "remember", "say" or topic kept on the device, and write none.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createJSONStorage } from "zustand/middleware";

/** A device's storage, with what an earlier sample-data build left on it, and a count of every read and write. */
function device() {
  const kept = new Map([
    ["sylo.memory", JSON.stringify({ state: { rememberNew: false, showWhenRemembered: false, leaveOutTopics: ["my health"] }, version: 1 })],
  ]);
  const calls = { reads: 0, writes: 0 };
  const storage = {
    getItem: (name: string) => {
      calls.reads += 1;
      return kept.get(name) ?? null;
    },
    setItem: (name: string, value: string) => {
      calls.writes += 1;
      kept.set(name, value);
    },
    removeItem: (name: string) => {
      calls.writes += 1;
      kept.delete(name);
    },
  };
  return { kept, calls, storage };
}

async function memoryIn(build: "sample" | "backend", on: ReturnType<typeof device>) {
  vi.resetModules();
  vi.doMock("@/api/config", () => ({ MOCK: build === "sample" }));
  vi.doMock("@/state/storage", () => ({ zustandStorage: createJSONStorage(() => on.storage) }));
  return (await import("./memory")).useMemoryPrefs;
}

afterEach(() => {
  vi.doUnmock("@/api/config");
  vi.doUnmock("@/state/storage");
});

describe("the sample choices kept on the device", () => {
  it("are read and written by the sample-data build", async () => {
    const on = device();
    const prefs = await memoryIn("sample", on);
    expect(on.calls.reads).toBeGreaterThan(0);
    expect(prefs.getState()).toMatchObject({ rememberNew: false, showWhenRemembered: false, leaveOutTopics: ["my health"] });
    prefs.getState().leaveOut("work gossip");
    expect(on.calls.writes).toBeGreaterThan(0);
    expect(on.kept.get("sylo.memory")).toContain("work gossip");
  });

  it("are neither read nor written by a build with a backend, whatever an earlier build left there", async () => {
    const on = device();
    const before = on.kept.get("sylo.memory");
    const prefs = await memoryIn("backend", on);
    expect(on.calls).toEqual({ reads: 0, writes: 0 });
    // what the module holds there is its defaults, in memory: nothing of the device's
    expect(prefs.getState()).toMatchObject({ rememberNew: true, showWhenRemembered: true, leaveOutTopics: [] });
    // and nothing that changes it reaches the device
    prefs.getState().set({ rememberNew: false });
    prefs.getState().leaveOut("salary");
    prefs.getState().keep("salary");
    expect(on.calls).toEqual({ reads: 0, writes: 0 });
    expect(on.kept.get("sylo.memory")).toBe(before);
  });
});
