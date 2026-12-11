/**
 * What a line arriving costs the rows of a Remote thread: the real pipeline (./items.ts `itemsOf` then `keepSame`, into the thread store the rows read), the
 * chat's own row hooks (features/chat/use-turn-row, row-reads), and a list that hands a row its item and draws it again only when that item is another object,
 * as Legend List does for a container. A line draws the rows it adds or changes, and no other row.
 */
import { createElement, memo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUserRowReads } from "@/features/chat/row-reads";
import type { ChatItem } from "@/features/chat/store";
import { ThreadScope, type ThreadScopeValue } from "@/features/chat/thread-scope";
import { useTurnRow } from "@/features/chat/use-turn-row";
import { type HookRoot, hookRoot } from "@/fx/test-hook-root";
import { createThreadStore, draftOf } from "./data/scopeStore";
import { createStamps, itemsOf, keepSame } from "./items";
import type { ThreadRow } from "./model";

const talk = (count: number, tail: ThreadRow[] = []): ThreadRow[] => [
  ...Array.from({ length: count }, (_, i): ThreadRow[] => [
    { kind: "you", key: `${i * 2}-u`, text: `question ${i}`, delivery: "sent", taken: true },
    { kind: "says", key: `${i * 2 + 1}-s`, text: `answer ${i}`, streaming: false },
    { kind: "done", key: `${i * 2 + 1}-d`, ok: true, text: "Worked 3s" },
  ]).flat(),
  ...tail,
];

// the real chat store drags react-native in; the rows here read the thread store they are given, and the chat's own scope only has to exist
vi.mock("@/features/chat/store", async () => {
  const { create } = await import("zustand");
  return { useChat: create(() => ({ items: [], synced: true, signedOut: false, reach: "open", link: "online", selecting: null, selectAt: null })) };
});
vi.mock("@/features/chat/live-chat", () => ({ isLive: () => true }));

let root: HookRoot;
const drawn = new Map<string, number>();
const bump = (id: string) => drawn.set(id, (drawn.get(id) ?? 0) + 1);
const TurnRow = memo(function TurnRow({ item }: { item: ChatItem }) {
  useTurnRow(item.id);
  bump(item.id);
  return null;
});
const UserRow = memo(function UserRow({ item }: { item: ChatItem }) {
  useUserRowReads(item.id, null);
  bump(item.id);
  return null;
});
const store = createThreadStore([]);
const scope = {
  store,
  trusted: false,
  draft: draftOf("renders"),
  chat: "renders",
  can: { hold: true, report: false, remove: false },
} as unknown as ThreadScopeValue;
const List = ({ items }: { items: readonly ChatItem[] }) =>
  createElement(
    ThreadScope.Provider,
    { value: scope },
    ...items.map((item) => createElement(item.kind === "assistant" ? TurnRow : UserRow, { key: item.id, item })),
  );

function thread(keep: boolean) {
  const stamps = createStamps(Date.now, 0, 5);
  let kept: readonly ChatItem[] = [];
  return (rows: readonly ThreadRow[], state: "working" | "waiting" = "waiting") => {
    const built = itemsOf(rows, { state, stamps, scope: "renders" });
    kept = keep ? keepSame(kept, built) : built;
    store.setState({ items: kept as ChatItem[] });
    root.render(createElement(List, { items: kept }));
    root.flush();
    return kept;
  };
}

beforeEach(() => {
  drawn.clear();
  root = hookRoot();
});
afterEach(() => {
  root.unmount();
  store.setState({ items: [] });
});

describe("a line arriving in a long thread", () => {
  it("draws the rows it adds (the message and the dots under it), and none of the other hundred", () => {
    const show = thread(true);
    const first = show(talk(60), "working");
    expect(first.length).toBeGreaterThan(100);
    drawn.clear();
    show(talk(60, [{ kind: "you", key: "180-u", text: "one more", delivery: "sending" }]), "working");
    expect([...drawn].sort()).toEqual([
      ["180-u@renders", 1],
      ["typing@renders", 1],
    ]);
  });

  it("the same lines read again draw nothing", () => {
    const show = thread(true);
    show(talk(60));
    drawn.clear();
    show(talk(60));
    expect(drawn.size).toBe(0);
  });

  it("a streaming reply that grows draws the row it grows and no other", () => {
    const show = thread(true);
    show(talk(60, [{ kind: "says", key: "180-s", text: "Looking", streaming: true }]), "working");
    drawn.clear();
    show(talk(60, [{ kind: "says", key: "180-s", text: "Looking at the queue", streaming: true }]), "working");
    expect([...drawn.keys()]).toEqual(["180-s@renders"]);
  });

  it("without the kept identity every row on screen is drawn again (the cost this guards)", () => {
    const show = thread(false);
    const first = show(talk(60));
    drawn.clear();
    show(talk(60, [{ kind: "you", key: "180-u", text: "one more", delivery: "sending" }]));
    expect(drawn.size).toBe(first.length + 1);
  });
});
