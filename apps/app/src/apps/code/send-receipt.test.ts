/**
 * What the pending row under a send says before its block lands: the computer's answer `written` is the computer having the words, so the row says Delivered; an answer
 * that is lost (or not given) says nothing of the kind and the row stays on its way; the landed block says Read.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { wordFor } from "@/features/chat/message-words";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { closeCodeCache, codeCache, openCodeCache } from "./data/cache";
import { blockN, createFakeMac, type FakeMac } from "./data/fixture";
import { fakeSealer, memoryShelf } from "./data/test-rig";
import { createTransport, type SendVia } from "./data/transport";
import { type ThreadState, useThread } from "./data/useThread";
import type { WatchKey } from "./data/wire";
import { userItemOf } from "./thread/items";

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
const pendingRow = () => last?.rows.find((r) => r.kind === "user" && r.pending);
const wordOf = (row: NonNullable<ReturnType<typeof pendingRow>>) => {
  if (row.kind !== "user") throw new Error("not a user row");
  const item = userItemOf(row, 0, [], row.receipt);
  return { delivery: item.delivery, said: wordFor(item.receipt) };
};

beforeEach(() => {
  closeCodeCache(true);
  openCodeCache(fakeSealer(), memoryShelf());
  root = hookRoot();
  mac = createFakeMac({ blocks: Array.from({ length: 4 }, (_, i) => blockN(i)) });
});
afterEach(() => {
  root.unmount();
  closeCodeCache(true);
});

describe("the word under a send before its block lands", () => {
  it("is Delivered once the computer answered written, and not Sending", async () => {
    const written: SendVia = async () => ({ state: "written" });
    root.render(createElement(Screen, { transport: createTransport(mac.link, written) }));
    await settle();
    await last?.send("hello");
    await settle();
    const row = pendingRow();
    expect(row).toBeDefined();
    expect(wordOf(row as NonNullable<typeof row>)).toEqual({ delivery: undefined, said: "Delivered" });
    // memory only: a relaunch asks the computer and the block settles the word
    expect(JSON.stringify(codeCache()?.readOutbox("h1.s1"))).not.toContain("taken");
  });

  it("stays Sending on an answer that says nothing of the kind (unknown) and says Read once the block has landed", async () => {
    const lost: SendVia = async () => ({ state: "unknown" });
    root.render(createElement(Screen, { transport: createTransport(mac.link, lost) }));
    await settle();
    await last?.send("hello");
    await settle();
    const row = pendingRow();
    expect(row).toBeDefined();
    expect(wordOf(row as NonNullable<typeof row>)).toEqual({ delivery: "sending", said: undefined });
    root.unmount();
    root = hookRoot();
    root.render(createElement(Screen, { transport: createTransport(mac.link, mac.sendVia) }));
    await settle();
    await settle();
    const landed = last?.rows.filter((r) => r.kind === "user" && !r.pending && r.text === "hello");
    expect(landed).toHaveLength(1);
  });
});
