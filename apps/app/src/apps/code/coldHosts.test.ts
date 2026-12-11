// A cold start knows no computer's presence yet: the kept rows say nothing of "off" and Remote is not "unreachable" until the first hosts frame, or the wait for one runs out.
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useListKept } from "./listKept";
import { COLD_HOSTS_MS, createLive, LINK_GRACE_MS, type RemoteLink } from "./live";
import { awayOf } from "./presence";
import { shownSnapshot } from "./store";

let ids = 0;
vi.mock("@/core/platform/random", () => ({ newId: () => `cold-${++ids}` }));

function coldLink() {
  const hostListeners = new Set<() => void>();
  const frames = new Set<(frame: ServerFrame) => void>();
  const self = {
    frames,
    sent: [] as ClientFrame[],
    open: false,
    computers: [] as { id: string; label: string; online: boolean }[],
    welcomed: () => self.open,
    send: (frame: ClientFrame) => {
      if (!self.open) return false;
      self.sent.push(frame);
      return true;
    },
    onFrame: (l: (frame: ServerFrame) => void) => {
      frames.add(l);
      return () => frames.delete(l);
    },
    hosts: () => self.computers,
    onHosts: (l: () => void) => {
      hostListeners.add(l);
      return () => hostListeners.delete(l);
    },
    hostsFrame: (computers: { id: string; label: string; online: boolean }[]) => {
      self.open = true;
      self.computers = computers;
      for (const l of [...hostListeners]) l();
    },
    asks: () => [],
    onAsks: () => () => {},
    decide: () => Promise.resolve(true),
  };
  return self as typeof self & RemoteLink;
}

const KEPT = {
  hosts: [{ id: "h1", label: "Bison", online: true, harnesses: [{ id: "claude" as const, signedIn: true }] }],
  sessions: [
    {
      key: "s1",
      hostId: "h1",
      run: undefined,
      session: "s1",
      folder: "~/a",
      title: "Fix it",
      state: "waiting" as const,
      at: Date.now(),
      harness: "claude" as const,
    },
  ],
};

const shown = (source: ReturnType<typeof createLive>) => shownSnapshot(source.snapshot(), useListKept.getState().list);
const awayNow = (source: ReturnType<typeof createLive>) => awayOf(shown(source).hosts.find((h) => h.id === "h1"));

beforeEach(() => {
  vi.useFakeTimers();
  useListKept.getState().keep(KEPT);
});
afterEach(() => {
  vi.useRealTimers();
  useListKept.getState().clear();
});

describe("a cold start before the first hosts frame", () => {
  it("draws the kept rows with no off line and says nothing of Remote being unreachable, though the first list could not be sent", async () => {
    const wire = coldLink();
    const source = createLive(wire);
    await source.refresh();
    expect(shown(source).sessions).toHaveLength(1);
    expect(shown(source).unavailable).toBe(false);
    expect(awayNow(source)).toBeUndefined();
    source.dispose();
  });

  it("does not call a computer off on a first hosts frame that lists it down, nor Remote unreachable, until the wait ends", async () => {
    const wire = coldLink();
    const source = createLive(wire);
    await source.refresh();
    wire.hostsFrame([{ id: "h1", label: "Bison", online: false }]);
    expect(awayNow(source)).toBeUndefined();
    expect(shown(source).hosts.find((h) => h.id === "h1")?.unheard).toBe(true);
    expect(shown(source).unavailable).toBe(false);
    await vi.advanceTimersByTimeAsync(COLD_HOSTS_MS + 1);
    expect(awayNow(source)).toBe("offline");
    source.dispose();
  });

  it("says a computer is off once the first list is answered and it is down", async () => {
    const wire = coldLink();
    const source = createLive(wire);
    wire.hostsFrame([{ id: "h1", label: "Bison", online: false }]);
    const asked = wire.sent.filter((f) => f.type === "remote_list").at(-1) as { requestId: string };
    for (const l of wire.frames) l({ type: "remote_sessions", requestId: asked.requestId, sessions: [] } as unknown as ServerFrame);
    await vi.advanceTimersByTimeAsync(0);
    expect(source.snapshot().loaded).toBe(true);
    expect(awayOf(source.snapshot().hosts.find((h) => h.id === "h1"))).toBe("offline");
    source.dispose();
  });

  it("says Remote can't be reached, and the kept computer is off, when no hosts frame comes within the wait", async () => {
    const wire = coldLink();
    const source = createLive(wire);
    await source.refresh();
    expect(shown(source).unavailable).toBe(false);
    await vi.advanceTimersByTimeAsync(COLD_HOSTS_MS + 1);
    expect(source.snapshot().unavailable).toBe(true);
    expect(awayNow(source)).toBe("offline");
    source.dispose();
  });

  it("asks for the list at the first hosts frame, so the first miss does not wait for a retry", async () => {
    const wire = coldLink();
    const source = createLive(wire);
    await source.refresh();
    wire.hostsFrame([{ id: "h1", label: "Bison", online: true }]);
    expect(wire.sent.map((f) => f.type)).toContain("remote_list");
    source.dispose();
  });
});

describe("a computer whose link drops for a moment", () => {
  const list = (id: string): ServerFrame => ({ type: "remote_sessions", requestId: id, sessions: [] }) as unknown as ServerFrame;
  async function upAndListed() {
    const wire = coldLink();
    const source = createLive(wire);
    wire.hostsFrame([{ id: "h1", label: "Bison", online: true }]);
    return { wire, source };
  }
  const listsAsked = (wire: ReturnType<typeof coldLink>) => wire.sent.filter((f) => f.type === "remote_list").length;
  const answerList = async (wire: ReturnType<typeof coldLink>, source: ReturnType<typeof createLive>) => {
    const asked = wire.sent.filter((f) => f.type === "remote_list").at(-1) as { requestId: string } | undefined;
    // the link's frame listeners are the source's own: answer through the one it registered
    for (const l of wire.frames) l(list(asked?.requestId ?? ""));
    await vi.advanceTimersByTimeAsync(0);
    expect(source.snapshot().loaded).toBe(true);
  };

  it("says nothing of it being off for the grace, and says so after it, when the link does not come back", async () => {
    const { wire, source } = await upAndListed();
    wire.computers = [{ id: "h1", label: "Bison", online: false }];
    wire.hostsFrame(wire.computers);
    expect(awayOf(source.snapshot().hosts.find((h) => h.id === "h1"))).toBeUndefined();
    await vi.advanceTimersByTimeAsync(LINK_GRACE_MS - 1000);
    expect(awayOf(source.snapshot().hosts.find((h) => h.id === "h1"))).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    expect(awayOf(source.snapshot().hosts.find((h) => h.id === "h1"))).toBe("offline");
    source.dispose();
  });

  it("never says it, and asks for one list when it is back, when the link returns within the grace", async () => {
    const { wire, source } = await upAndListed();
    await answerList(wire, source);
    const before = listsAsked(wire);
    wire.hostsFrame([{ id: "h1", label: "Bison", online: false }]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(awayOf(source.snapshot().hosts.find((h) => h.id === "h1"))).toBeUndefined();
    expect(listsAsked(wire)).toBe(before);
    wire.hostsFrame([{ id: "h1", label: "Bison", online: true }]);
    expect(listsAsked(wire)).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(LINK_GRACE_MS * 2);
    expect(awayOf(source.snapshot().hosts.find((h) => h.id === "h1"))).toBeUndefined();
    expect(source.snapshot().sessions).toEqual([]);
    source.dispose();
  });
});
