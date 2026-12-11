// What the routine dock draws again for: the real hooks the dock reads (`useLiveCards` over `useRoutineCards`) on a real chat store, in a headless React
// root. The dock sits above the composer of the main chat, so it must not draw for a streamed word, a presence frame or any other change of the chat that
// leaves its routine cards and receipts alone (perf-audit, render churn). `fake-edge` feeds the store frames as the edge would.
import type { RoutineCardFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { createElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AT, opened } from "../../core/chat/fake-edge";
import type { ChatStore } from "../../core/chat/store";
import { useChatParts } from "../../core/chat/use-chat-parts";
import { type HookRoot, hookRoot } from "../../fx/test-hook-root";
import { useLiveCards, useLiveRoutines } from "./live";

const session = vi.hoisted(() => ({ state: { chat: undefined as unknown, routines: undefined as unknown } }));
vi.mock("@/session/session", () => ({ useSession: <T>(pick: (state: typeof session.state) => T) => pick(session.state) }));

const card: RoutineCardFrame = {
  type: "card",
  cardId: "card-1",
  kind: "routine",
  state: "open",
  schedule: { tz: "UTC", at: [420] },
  scopes: ["core"],
  expires: AT + 3_600_000,
};

let root: HookRoot;
let store: ChatStore;
let socket: Awaited<ReturnType<typeof opened>>["socket"];
const drawn = { dock: 0, list: 0, parts: 0 };

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
  ({ store, socket } = await opened());
  session.state.chat = store;
  drawn.dock = 0;
  drawn.list = 0;
  drawn.parts = 0;
  root = hookRoot();
  // the dock's source, the Routines list's source, and the bare parts hook: each counts its own draws
  root.render(
    createElement(() => {
      useLiveCards();
      drawn.dock += 1;
      return null;
    }),
  );
});

afterEach(() => {
  root.unmount();
  store.stop();
  vi.useRealTimers();
});

const settle = () => root.flush();

describe("the routine dock", () => {
  it("draws 0 times for chat changes that leave the routine cards alone", () => {
    expect(drawn.dock).toBe(1);
    for (const frame of [
      { type: "presence", state: "working", since: AT + 1 },
      { type: "presence", state: "thinking", since: AT + 2 },
      { type: "profile", name: "Sylo", character: "fox", at: AT },
      { type: "pong" },
    ] as ServerFrame[]) {
      socket.receive(frame);
      settle();
    }
    expect(drawn.dock).toBe(1);
  });

  it("draws again when a routine card arrives", () => {
    socket.receive(card as ServerFrame);
    settle();
    expect(drawn.dock).toBe(2);
  });
});

describe("useChatParts", () => {
  it("is the same object while its parts are, and a new one when one moves", () => {
    const seen: unknown[] = [];
    root.render(
      createElement(() => {
        seen.push(useChatParts(store, ["routineCards", "routines"] as const, { routineCards: [], routines: undefined }));
        return null;
      }),
    );
    const count = seen.length;
    socket.receive({ type: "presence", state: "working", since: AT + 1 });
    settle();
    expect(seen.length).toBe(count);
    socket.receive(card as ServerFrame);
    settle();
    expect(seen.length).toBe(count + 1);
    expect(seen.at(-1)).not.toBe(seen.at(-2));
  });
});

describe("what the dock reads", () => {
  it("is the same object for each draw that changes none of it, so what the dock hands on stays still", () => {
    const seen: unknown[] = [];
    let again: () => void = () => undefined;
    root.render(
      createElement(() => {
        const [, set] = useState(0);
        again = () => set((n) => n + 1);
        seen.push(useLiveCards());
        return null;
      }),
    );
    const first = seen.at(-1);
    again();
    settle();
    again();
    settle();
    expect(seen.length).toBeGreaterThan(2);
    expect(seen.every((view) => view === first)).toBe(true);
  });
});

describe("the Routines list", () => {
  it("draws 0 times for a chat change that leaves the routines alone", () => {
    root.render(
      createElement(() => {
        useLiveRoutines(AT, "Sylo");
        drawn.list += 1;
        return null;
      }),
    );
    const count = drawn.list;
    socket.receive({ type: "presence", state: "working", since: AT + 1 });
    settle();
    expect(drawn.list).toBe(count);
  });
});
