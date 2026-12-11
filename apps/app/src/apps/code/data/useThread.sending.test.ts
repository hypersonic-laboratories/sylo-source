/**
 * Delivered is the computer's `written`, which now comes at the write: a message it holds for the session's own approval, or the session declines, is told by the one
 * check after the receipt window; and no clock, drop or doubt ever turns a send into Not sent.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NOT_SENT_AFTER_MS } from "@/features/chat/send-foot";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { closeCodeCache, openCodeCache } from "./cache";
import { blockN, createFakeMac, type FakeMac } from "./fixture";
import { blockKeyOf, VERIFY_AFTER_MS } from "./outbox";
import { fakeSealer, memoryShelf } from "./test-rig";
import { createTransport, type SendAnswer, type SendVia } from "./transport";
import { type ThreadState, useThread } from "./useThread";
import type { WatchKey } from "./wire";

const KEY: WatchKey = { hostId: "h1", session: "s1" };
let root: HookRoot;
let mac: FakeMac;
let last: ThreadState | undefined;

function Screen({ transport }: { transport: ReturnType<typeof createTransport> }) {
  last = useThread(KEY, { transport });
  return null;
}
const settle = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
  root.flush();
};
const mine = () => last?.rows.find((r) => r.kind === "user" && r.pending);
const transportOf = (via: SendVia) => createTransport(mac.link, via);

beforeEach(() => {
  vi.useFakeTimers();
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  root = hookRoot();
  mac = createFakeMac({ blocks: Array.from({ length: 2 }, (_, i) => blockN(i)) });
});
afterEach(() => {
  root.unmount();
  closeCodeCache(true);
  vi.useRealTimers();
});

describe("Delivered at the write", () => {
  it("shows Delivered on `written`, checks once after the receipt window, and a held word then moves the row to Held with Allow", async () => {
    const calls: string[] = [];
    const via: SendVia = async (_k, a) => {
      calls.push(a.again ?? "plain");
      return a.again === "check" ? { state: "refused", code: "not_allowed", detail: "held" } : { state: "written" };
    };
    root.render(createElement(Screen, { transport: transportOf(via) }));
    await settle();
    await last?.send("ship it");
    await settle();
    expect(mine()).toMatchObject({ receipt: "delivered" });
    await vi.advanceTimersByTimeAsync(VERIFY_AFTER_MS - 100);
    await settle();
    expect(calls).toEqual(["plain"]);
    await vi.advanceTimersByTimeAsync(200);
    await settle();
    expect(calls).toEqual(["plain", "check"]);
    expect(mine()).toMatchObject({ held: true });
    expect(mine()).not.toHaveProperty("receipt");
    expect(last?.held).toBe(true);
  });

  it("a declined word at the check is Not sent, with its words", async () => {
    const via: SendVia = async (_k, a) => (a.again === "check" ? { state: "refused", code: "not_allowed", detail: "declined" } : { state: "written" });
    root.render(createElement(Screen, { transport: transportOf(via) }));
    await settle();
    await last?.send("ship it");
    await vi.advanceTimersByTimeAsync(VERIFY_AFTER_MS + 10);
    await settle();
    expect(mine()).toMatchObject({ failed: true });
  });

  it("a refusal of the check that is not a held or declined word (a session the Mac has not listed, an unsupported frame) leaves Delivered", async () => {
    const via: SendVia = async (_k, a) => (a.again === "check" ? { state: "refused", code: "not_found", detail: "session" } : { state: "written" });
    root.render(createElement(Screen, { transport: transportOf(via) }));
    await settle();
    await last?.send("ship it");
    await vi.advanceTimersByTimeAsync(VERIFY_AFTER_MS + 10);
    await settle();
    expect(mine()).toMatchObject({ receipt: "delivered" });
    expect(mine()).not.toHaveProperty("failed");
  });

  it("leaves Delivered on any other answer, never checks again, and no timer turns it into Not sent", async () => {
    const calls: string[] = [];
    const answers: SendAnswer[] = [{ state: "written" }, { state: "unknown", code: "busy" }];
    const via: SendVia = async (_k, a) => {
      calls.push(a.again ?? "plain");
      return answers.shift() ?? { state: "unreachable" };
    };
    root.render(createElement(Screen, { transport: transportOf(via) }));
    await settle();
    await last?.send("ship it");
    await vi.advanceTimersByTimeAsync(120_000);
    await settle();
    expect(calls).toEqual(["plain", "check"]);
    expect(mine()).toMatchObject({ receipt: "delivered" });
    expect(mine()).not.toHaveProperty("failed");
  });

  it("does not check a message whose block landed before the window ended", async () => {
    const calls: string[] = [];
    const via: SendVia = async (k, a) => {
      calls.push(a.again ?? "plain");
      return mac.sendVia(k, a);
    };
    root.render(createElement(Screen, { transport: transportOf(via) }));
    await settle();
    await last?.send("ship it");
    await settle();
    const key = mac.sends[0]?.key as string;
    expect(mac.blocks.some((b) => b.key === blockKeyOf(key))).toBe(true);
    await vi.advanceTimersByTimeAsync(VERIFY_AFTER_MS * 3);
    await settle();
    expect(calls).toEqual(["plain"]);
  });
});

describe("a drop is a doubt", () => {
  it("a send whose answer never came is checked the moment the link returns, and never becomes Not sent on the way", async () => {
    const calls: string[] = [];
    let first = true;
    const via: SendVia = async (_k, a) => {
      calls.push(a.again ?? "plain");
      if (first) {
        first = false;
        return { state: "unknown", code: "no_answer" };
      }
      return { state: "written" };
    };
    root.render(createElement(Screen, { transport: transportOf(via) }));
    await settle();
    await last?.send("ship it");
    await settle();
    expect(mine()).toMatchObject({ doubt: "checking" });
    expect(mine()).not.toHaveProperty("failed");
    mac.link.reconnect();
    await settle();
    expect(calls.slice(0, 2)).toEqual(["plain", "check"]);
    expect(mine()).toMatchObject({ receipt: "delivered" });
  });

  it("an unreachable computer is Checking only for the bound, then Not sent with its words kept, never for two minutes", async () => {
    const via: SendVia = async () => ({ state: "unreachable", code: "offline" });
    root.render(createElement(Screen, { transport: transportOf(via) }));
    await settle();
    await last?.send("ship it");
    await settle();
    expect(mine()).toMatchObject({ doubt: "checking" });
    expect(mine()).not.toHaveProperty("failed");
    await vi.advanceTimersByTimeAsync(NOT_SENT_AFTER_MS + 200);
    await settle();
    expect(mine()).toMatchObject({ failed: true, text: "ship it" });
  });
});
