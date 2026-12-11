// What Your Mac sends: one pause_host per press however often Pause is pressed while it is on its way, a stop for each piece of work acting
// there, forget_host for Remove, and nothing else. The module offers no way to resume a Mac or loosen what it may do. The chat is stood in for.
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({ calls: [] as string[], kept: new Map<string, string>() }));

vi.mock("@/session/session", () => ({
  useSession: {
    getState: () => ({
      chat: {
        pauseHost: (id: string) => fake.calls.push(`pause ${id}`),
        forgetHost: (id: string) => fake.calls.push(`forget ${id}`),
        stopTurn: () => fake.calls.push("stop turn"),
        stopRun: (id: string) => fake.calls.push(`stop ${id}`),
        getSnapshot: () => ({ notice: undefined }),
      },
    }),
  },
}));
vi.mock("@/core/chat/use-chat", () => ({ useLinkedHosts: () => [] }));
vi.mock("@/state/storage", () => ({
  kv: { getString: (key: string) => fake.kept.get(key), set: (key: string, value: string) => fake.kept.set(key, value) },
}));

const live = await import("./live");

beforeEach(() => {
  fake.calls = [];
  live.useSent.setState({ pausing: new Map(), failed: new Map() });
  live.useSampleMacs.setState({ hosts: undefined });
});

describe("Pause from this device", () => {
  it("sends pause_host once for a press, and not again while that pause is on its way", () => {
    live.pauseMac("mac-1");
    live.pauseMac("mac-1");
    live.pauseMac("mac-1");
    expect(fake.calls).toEqual(["pause mac-1"]);
    expect([...live.useSent.getState().pausing.keys()]).toEqual(["mac-1"]);
  });

  it("sends again only once the earlier one is settled (paused, gone, failed or timed out)", () => {
    live.pauseMac("mac-1");
    live.useSent.setState({ pausing: new Map() });
    live.pauseMac("mac-1");
    expect(fake.calls).toEqual(["pause mac-1", "pause mac-1"]);
  });

  it("is per Mac", () => {
    live.pauseMac("mac-1");
    live.pauseMac("mac-2");
    expect(fake.calls).toEqual(["pause mac-1", "pause mac-2"]);
  });

  it("sends nothing for a sample in a headless look", () => {
    live.useSampleMacs.setState({ hosts: [] });
    live.pauseMac("mac-1");
    expect(fake.calls).toEqual([]);
  });
});

describe("Stop and Remove", () => {
  it("Stop stops the turn and each task acting on the Mac, and nothing else", () => {
    live.stopOnMac({ turn: true, runs: ["r1", "r2"] });
    expect(fake.calls).toEqual(["stop turn", "stop r1", "stop r2"]);
  });

  it("Remove sends forget_host for that Mac", () => {
    live.removeMac("mac-1");
    expect(fake.calls).toEqual(["forget mac-1"]);
  });
});

describe("nothing loosens from here", () => {
  it("offers no way to resume a Mac or change what it may do", () => {
    const names = Object.keys(live).map((name) => name.toLowerCase());
    for (const word of ["resume", "unpause", "allow", "policy", "loosen", "grant"])
      expect(
        names.filter((name) => name.includes(word)),
        word,
      ).toEqual([]);
  });
});

describe("a new link seen here", () => {
  it("isn't told again on this device, across a relaunch too", () => {
    live.sawLinks(["mac-1"]);
    expect(live.useSeenLinks.getState().seen.has("mac-1")).toBe(true);
    expect(JSON.parse(fake.kept.get("sylo.yourmac.seen") ?? "[]")).toContain("mac-1");
  });
});
