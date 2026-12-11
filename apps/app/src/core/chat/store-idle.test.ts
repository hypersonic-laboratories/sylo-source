// Frames that change nothing the chat shows (Remote's, a repeated presence or profile frame, the heartbeat) must not wake the chat's listeners: every
// listener is a React render somewhere, and an idle chat draws 0 commits (perf-audit, render churn).
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AT, opened } from "./fake-edge.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

const FRAMES: Record<string, ServerFrame> = {
  remoteMoved: { type: "remote_moved", hostId: "host-1", session: "11111111-1111-4111-8111-111111111111" },
  remoteSessions: { type: "remote_sessions", requestId: "r1", sessions: [] },
  remoteMarks: { type: "remote_marks", marks: [] },
  presence: { type: "presence", state: "idle", since: AT },
  profile: { type: "profile", name: "Sylo", character: "fox", at: AT } as ServerFrame,
  pong: { type: "pong" },
};

describe("frames that change nothing the chat shows", () => {
  for (const [name, frame] of Object.entries(FRAMES)) {
    it(`${name}, sent again and again, calls the chat's listener 0 times`, async () => {
      const { store, socket } = await opened();
      // the first of a kind may be news (the profile has never been seen); the repeats are the guard
      socket.receive(frame);
      let calls = 0;
      store.subscribe(() => {
        calls += 1;
      });
      const was = store.getSnapshot();
      for (let i = 0; i < 5; i++) {
        socket.receive(frame);
      }
      expect(calls).toBe(0);
      expect(store.getSnapshot()).toBe(was);
      store.stop();
    });
  }

  it("a profile frame that only carries a later `at` is the same profile", async () => {
    const { store, socket } = await opened();
    socket.receive({ type: "profile", name: "Sylo", character: "fox", at: AT } as ServerFrame);
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    const was = store.getSnapshot();
    socket.receive({ type: "profile", name: "Sylo", character: "fox", at: AT + 7 } as ServerFrame);
    expect(calls).toBe(0);
    expect(store.getSnapshot().profile).toBe(was.profile);
    store.stop();
  });

  it("a real change still reaches the listener", async () => {
    const { store, socket } = await opened();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    socket.receive({ type: "presence", state: "working", since: AT + 1 });
    expect(calls).toBeGreaterThan(0);
    store.stop();
  });

  it("ten idle minutes of pings and pongs call the listener 0 times", async () => {
    const { store, socket } = await opened();
    let calls = 0;
    store.subscribe(() => {
      calls += 1;
    });
    let answered = 0;
    for (let i = 0; i < 600; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      const pings = socket.sent.filter((f) => f.type === "ping").length;
      while (answered < pings) {
        answered += 1;
        socket.receive({ type: "pong" });
      }
    }
    expect(answered).toBeGreaterThan(0);
    expect(calls).toBe(0);
    store.stop();
  });
});
