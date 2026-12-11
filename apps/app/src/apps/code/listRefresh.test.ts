// A session started on a connected computer while the list is open shows in it without the person doing anything, and the list is asked at the pace of
// someone looking at it only while it is on screen.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useListKept } from "./listKept";
import type { Session } from "./model";
import type { CodeSource, Snapshot } from "./source";
import { LIST_POLL_MS, LIST_PUSHED_MS, LIST_SEEN_MS, resetCode, setListSeen, useCode } from "./store";

vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));

const KEY_A = "11111111-1111-4111-8111-111111111111";
const KEY_B = "22222222-2222-4222-8222-222222222222";
const made = (key: string, at: number): Session => ({
  key,
  hostId: "h1",
  run: undefined,
  session: key,
  folder: "~/a",
  title: key === KEY_A ? "Old one" : "Started in another program",
  state: "waiting",
  at,
  harness: "claude",
});

/** A live computer whose list gains a session after the first ask, as one does when the person starts one elsewhere. */
function growingHost(hosts: Snapshot["hosts"] = []) {
  let snap: Snapshot = { hosts, sessions: [made(KEY_A, 1)], asks: [], loaded: true, unavailable: false };
  const listeners = new Set<() => void>();
  const asked: number[] = [];
  let onHost = [made(KEY_A, 1)];
  const source = {
    kind: "live",
    snapshot: () => snap,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: () => {
      asked.push(Date.now());
      snap = { ...snap, sessions: onHost };
      for (const l of listeners) l();
      return Promise.resolve();
    },
    dispose: () => {},
    models: () => Promise.resolve(undefined),
  } as unknown as CodeSource;
  return { source, asked, gain: () => (onHost = [made(KEY_B, 2), made(KEY_A, 1)]) };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  resetCode();
  useListKept.getState().clear();
  vi.useRealTimers();
});

describe("the list while it is on screen", () => {
  it("waits for the in-flight list when search opens on a cold device", async () => {
    const host = growingHost();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const load = host.source.refresh;
    const refresh = vi.fn(() => pending.then(() => load()));
    useCode.getState().attach({ ...host.source, refresh });
    host.gain();
    let searchReady = false;
    const searched = useCode
      .getState()
      .refresh()
      .then(() => {
        searchReady = true;
      });
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(searchReady).toBe(false);
    expect(useCode.getState().snapshot.sessions.map((s) => s.key)).toEqual([KEY_A]);
    release();
    await searched;
    expect(useCode.getState().snapshot.sessions.map((s) => s.key)).toEqual([KEY_B, KEY_A]);
  });

  it("shows a session the computer gained within one pace, with nobody asking", async () => {
    const host = growingHost();
    useCode.getState().attach(host.source);
    setListSeen(true);
    await vi.advanceTimersByTimeAsync(10);
    host.gain();
    expect(useCode.getState().snapshot.sessions.map((s) => s.key)).toEqual([KEY_A]);
    await vi.advanceTimersByTimeAsync(LIST_SEEN_MS + 10);
    expect(useCode.getState().snapshot.sessions.map((s) => s.key)).toEqual([KEY_B, KEY_A]);
  });

  it("is asked at once when it comes on screen, and quietly while it is not", async () => {
    const host = growingHost();
    useCode.getState().attach(host.source);
    await vi.advanceTimersByTimeAsync(10);
    const first = host.asked.length;
    await vi.advanceTimersByTimeAsync(LIST_SEEN_MS * 3);
    expect(host.asked.length).toBe(first);
    host.gain();
    setListSeen(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(host.asked.length).toBe(first + 1);
    expect(useCode.getState().snapshot.sessions.map((s) => s.key)).toEqual([KEY_B, KEY_A]);
    // one timer, at the quick pace, and the slow one again once the list is not on screen
    const seen = host.asked.length;
    await vi.advanceTimersByTimeAsync(LIST_SEEN_MS * 4 + 10);
    expect(host.asked.length - seen).toBe(4);
    setListSeen(false);
    await vi.advanceTimersByTimeAsync(LIST_SEEN_MS + 10);
    const after = host.asked.length;
    await vi.advanceTimersByTimeAsync(LIST_POLL_MS * 2);
    expect(host.asked.length - after).toBeLessThanOrEqual(3);
  });

  it("leaves the rows that did not change as they were: no redraw, no reorder", async () => {
    const host = growingHost();
    useCode.getState().attach(host.source);
    setListSeen(true);
    await vi.advanceTimersByTimeAsync(10);
    const row = useCode.getState().snapshot.sessions[0];
    await vi.advanceTimersByTimeAsync(LIST_SEEN_MS * 3);
    expect(useCode.getState().snapshot.sessions[0]).toBe(row);
  });
});

describe("the list of a computer that pushes it", () => {
  const pushing = [{ id: "h1", label: "Mac", online: true, harnesses: [], first: true }] as unknown as Snapshot["hosts"];

  it("is asked once a minute while on screen, not every five seconds", async () => {
    const host = growingHost(pushing);
    useCode.getState().attach(host.source);
    setListSeen(true);
    await vi.advanceTimersByTimeAsync(10);
    const first = host.asked.length;
    await vi.advanceTimersByTimeAsync(LIST_PUSHED_MS * 3 + 10);
    expect(host.asked.length - first).toBeLessThanOrEqual(3);
  });

  it("is still asked every five seconds while a computer does not push its list", async () => {
    const host = growingHost([{ id: "h1", label: "Old", online: true, harnesses: [] }] as unknown as Snapshot["hosts"]);
    useCode.getState().attach(host.source);
    setListSeen(true);
    await vi.advanceTimersByTimeAsync(10);
    const first = host.asked.length;
    await vi.advanceTimersByTimeAsync(LIST_SEEN_MS * 4 + 10);
    expect(host.asked.length - first).toBe(4);
  });
});
