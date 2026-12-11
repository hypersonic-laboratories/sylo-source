// Remote visited and then left behind: its store keeps being fed by its source (sessions, asks, hosts, the list), and its computer keeps sending
// frames to the main chat's connection. None of that is the main chat's to draw: the chat's listeners, the routine dock and the chat's other
// selectors render 0 times for it (perf-audit, render churn). Drives Remote through its public store API, read-only.
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AT, opened } from "@/core/chat/fake-edge";
import type { ChatStore } from "@/core/chat/store";
import { useChatParts } from "@/core/chat/use-chat-parts";
import { useLiveCards, useLiveRoutines } from "@/features/routines/live";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";
import type { Session } from "./model";
import type { CodeSource, Snapshot } from "./source";
import { resetCode, useCode } from "./store";

vi.mock("@/core/platform/random", () => ({ newId: () => "id" }));
const session = vi.hoisted(() => ({ state: { chat: undefined as unknown, routines: undefined as unknown } }));
vi.mock("@/session/session", () => ({ useSession: <T>(pick: (state: typeof session.state) => T) => pick(session.state) }));

const KEY = "11111111-1111-4111-8111-111111111111";
const made = (n: number): Session => ({
  key: KEY,
  hostId: "h1",
  run: undefined,
  session: KEY,
  folder: "~/a",
  title: `Session ${n}`,
  state: "waiting",
  at: n,
  harness: "claude",
});

/** A Remote source that the test pushes snapshots through, as a connected computer would. */
function pushedSource() {
  let snap: Snapshot = { hosts: [], sessions: [made(1)], asks: [], loaded: true, unavailable: false };
  const listeners = new Set<() => void>();
  const source = {
    kind: "live",
    snapshot: () => snap,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    refresh: () => Promise.resolve(),
    dispose: () => {},
    models: () => Promise.resolve(undefined),
  } as unknown as CodeSource;
  return {
    source,
    push(next: Partial<Snapshot>) {
      snap = { ...snap, ...next };
      for (const l of listeners) l();
    },
  };
}

let root: HookRoot;
let store: ChatStore;
let socket: Awaited<ReturnType<typeof opened>>["socket"];
const drawn = { dock: 0, list: 0, parts: 0 };
let calls = 0;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
  ({ store, socket } = await opened());
  session.state.chat = store;
  // the first of a kind is news (the chat has not seen a profile); what comes after it is the test
  socket.receive({ type: "presence", state: "idle", since: AT }, { type: "profile", name: "Sylo", character: "fox", at: AT } as ServerFrame);
  drawn.dock = 0;
  drawn.list = 0;
  drawn.parts = 0;
  calls = 0;
  store.subscribe(() => {
    calls += 1;
  });
  root = hookRoot();
  root.render(
    createElement(() => {
      useLiveCards();
      useLiveRoutines(AT, "Sylo");
      useChatParts(store, ["routineCards", "routines", "hosts"] as const, { routineCards: [], routines: undefined, hosts: [] });
      drawn.dock += 1;
      return null;
    }),
  );
});

afterEach(() => {
  root.unmount();
  resetCode();
  store.stop();
  vi.useRealTimers();
});

describe("the main chat with Remote behind it", () => {
  it("renders 0 times while Remote's source pushes and its computer's frames arrive", async () => {
    let answered = 0;
    const remote = pushedSource();
    useCode.getState().attach(remote.source);
    root.flush();
    const was = store.getSnapshot();
    const base = drawn.dock;
    for (let i = 2; i < 12; i += 1) {
      remote.push({ sessions: [made(i)] });
      remote.push({ unavailable: i % 2 === 0 });
      for (const frame of [
        { type: "remote_moved", hostId: "host-1", session: KEY },
        { type: "remote_sessions", requestId: `r${i}`, sessions: [] },
        { type: "remote_marks", marks: [] },
        { type: "presence", state: "idle", since: AT },
        { type: "profile", name: "Sylo", character: "fox", at: AT + i },
        { type: "pong" },
      ] as ServerFrame[]) {
        socket.receive(frame);
      }
      // half a minute goes by, the heartbeat answered as the edge would
      for (let s = 0; s < 30; s += 1) {
        await vi.advanceTimersByTimeAsync(1000);
        const pings = socket.sent.filter((f) => f.type === "ping").length;
        while (answered < pings) {
          answered += 1;
          socket.receive({ type: "pong" });
        }
      }
      root.flush();
    }
    // Remote's own store did move (the test drove it), and the main chat did not
    expect(useCode.getState().snapshot.sessions[0]?.title).toBe("Session 11");
    expect(calls).toBe(0);
    expect(store.getSnapshot()).toBe(was);
    expect(drawn.dock).toBe(base);
  });
});
