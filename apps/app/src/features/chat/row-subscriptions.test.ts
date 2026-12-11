/**
 * What a chat row reads of the chat, and what it takes to draw it again: the real row hooks (./row-reads) on a real store, in a headless React
 * root (../../fx/test-hook-root). Every change of the chat (a streamed word included) asks the selectors of every row on screen; a row draws
 * again only when its one shallow object changed. So these count the draws a word costs a row (none), and read each value the row gets from
 * a state that makes it differ, so a selector that returns a wrong or a fixed value is seen.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { type HookRoot, hookRoot } from "../../fx/test-hook-root";
import { useSyloBubbleReads, useTurnPlace, useUserRowReads } from "./row-reads";
import type { AssistantItem, ChatItem, UserItem } from "./store";
import { useChat } from "./store";

const live = vi.hoisted(() => ({ on: true }));
vi.mock("./live-chat", () => ({ isLive: () => live.on }));
// the real store drags react-native in; a real zustand store of the fields the rows read is the same contract
vi.mock("./store", async () => {
  const { create } = await import("zustand");
  return {
    useChat: create(() => ({ items: [], synced: true, signedOut: false, reach: "open", link: "online", selecting: null, selectAt: null })),
  };
});

type Fields = {
  items: ChatItem[];
  synced: boolean;
  signedOut: boolean;
  reach: "open" | "connecting" | "closed";
  link: "online" | "offline";
  selecting: string | null;
  selectAt: { x: number; y: number } | null;
};
const store = useChat as unknown as { setState(next: Partial<Fields>): void };

const T0 = 1_000_000;
const user = (id: string, over: Partial<UserItem> = {}): UserItem => ({ kind: "user", id, text: `words of ${id}`, at: T0, ...over });
const reply = (id: string, over: Partial<AssistantItem> = {}): AssistantItem => ({
  kind: "assistant",
  id,
  trigger: "message",
  startedAt: T0,
  firstEventAt: T0,
  steps: [],
  text: "Hey there, I looked",
  textAt: T0,
  textDone: false,
  phase: "writing",
  completedAt: null,
  ...over,
});
const FRESH_STATE: Fields = { items: [], synced: true, signedOut: false, reach: "open", link: "online", selecting: null, selectAt: null };

let root: HookRoot;
const draws: unknown[] = [];
const put = (next: Partial<Fields>) => {
  store.setState(next);
  root.flush();
};
const last = <T>() => draws[draws.length - 1] as T;

function mount(read: () => unknown) {
  const Probe = () => {
    draws.push(read());
    return null;
  };
  root.render(createElement(Probe));
}

beforeEach(() => {
  draws.length = 0;
  live.on = true;
  root = hookRoot();
  store.setState(FRESH_STATE);
});
afterEach(() => root.unmount());

describe("an assistant row's place (useTurnPlace)", () => {
  test("a streamed word does not draw the row, however many arrive", () => {
    put({ items: [user("u1"), reply("t1")] });
    mount(() => useTurnPlace("t1"));
    const first = draws.length;
    for (let i = 1; i <= 20; i++) put({ items: [user("u1"), reply("t1", { text: `Hey there, I looked${" word".repeat(i)}`, textAt: T0 + i })] });
    expect(draws.length).toBe(first);
  });

  test("it is the last row until something comes after it, and then it draws once", () => {
    put({ items: [user("u1"), reply("t1")] });
    mount(() => useTurnPlace("t1"));
    expect(last<{ isLast: boolean }>().isLast).toBe(true);
    const before = draws.length;
    put({ items: [user("u1"), reply("t1"), user("u2")] });
    expect(last<{ isLast: boolean }>().isLast).toBe(false);
    expect(draws.length).toBe(before + 1);
  });

  test("it ends its run only when another speaker or a pause follows, and not under a reply of its own run", () => {
    put({ items: [user("u1"), reply("t1", { textDone: true, text: "One." }), reply("t2", { text: "Two", startedAt: T0 + 1000 })] });
    mount(() => useTurnPlace("t1"));
    expect(last<{ tail: boolean }>().tail).toBe(false);
    put({ items: [user("u1"), reply("t1", { textDone: true, text: "One." }), user("u2", { at: T0 + 1000 })] });
    expect(last<{ tail: boolean }>().tail).toBe(true);
  });

  test("it ends its run when the quick replies under it are not drawn: the neighbours are the rows on screen, not the hidden row", () => {
    const chips = reply("c1", {
      textDone: true,
      phase: "done",
      startedAt: T0 + 1,
      text: '```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Yes"), Button("No")])\n```',
    });
    const a1 = reply("a1", { textDone: true, phase: "done", text: "Want a hotel?" });
    // the row of quick replies is the last row: it is offered, and the reply above it is not the end of its run
    put({ items: [user("u1"), a1, chips] });
    mount(() => useTurnPlace("a1"));
    expect(last<{ tail: boolean }>().tail).toBe(false);
    // the person answers: the row is dropped from the list, and the reply is now the end of its run
    put({ items: [user("u1"), a1, chips, user("u2", { at: T0 + 1000 })] });
    expect(last<{ tail: boolean; isLast: boolean }>()).toEqual({ tail: true, isLast: false });
  });

  test("a row that is not in the chat is the end of nothing: it ends its run and is not last", () => {
    put({ items: [user("u1")] });
    mount(() => useTurnPlace("gone"));
    expect(last()).toEqual({ tail: true, isLast: false });
  });
});

describe("a reply's bubble (useSyloBubbleReads)", () => {
  test("a streamed word does not draw it", () => {
    put({ items: [user("u1"), reply("t1")] });
    mount(() => useSyloBubbleReads("t1", null));
    const first = draws.length;
    for (let i = 1; i <= 10; i++) put({ items: [user("u1"), reply("t1", { text: `Hey there, I looked${" word".repeat(i)}`, textAt: T0 + i })] });
    expect(draws.length).toBe(first);
  });

  test("selecting is true for this reply only, and carries where the press was", () => {
    put({ items: [user("u1"), reply("t1")] });
    mount(() => useSyloBubbleReads("t1", null));
    expect(last()).toMatchObject({ selecting: false, selectAt: null });
    put({ selecting: "t1", selectAt: { x: 12, y: 34 } });
    expect(last()).toMatchObject({ selecting: true, selectAt: { x: 12, y: 34 } });
    put({ selecting: "u1", selectAt: { x: 1, y: 2 } });
    expect(last()).toMatchObject({ selecting: false, selectAt: null });
  });

  test("loading is the live chat before its history has arrived, and never otherwise", () => {
    put({ items: [user("u1"), reply("t1")], synced: false });
    mount(() => useSyloBubbleReads("t1", null));
    expect(last<{ loading: boolean }>().loading).toBe(true);
    put({ synced: true });
    expect(last<{ loading: boolean }>().loading).toBe(false);
    live.on = false;
    put({ synced: false });
    expect(last<{ loading: boolean }>().loading).toBe(false);
  });

  test("whose names who said the words it quotes, and nobody when it quotes none", () => {
    put({
      items: [
        user("u1", { text: "Which flight is cheapest" }),
        reply("t1", { text: "The first one", textDone: true }),
        reply("t2", { text: "> The first one\n\nIt is $90" }),
      ],
    });
    mount(() => useSyloBubbleReads("t2", "The first one"));
    expect(last<{ whose: string | null }>().whose).toBe("sylo");
    mount(() => useSyloBubbleReads("t2", "Which flight is cheapest"));
    expect(last<{ whose: string | null }>().whose).toBe("you");
    mount(() => useSyloBubbleReads("t2", null));
    expect(last<{ whose: string | null }>().whose).toBeNull();
  });
});

describe("your own row (useUserRowReads)", () => {
  test("a streamed word does not draw it", () => {
    put({ items: [user("u1"), reply("t1")] });
    mount(() => useUserRowReads("u1", null));
    const first = draws.length;
    for (let i = 1; i <= 10; i++) put({ items: [user("u1"), reply("t1", { text: `Hey${" word".repeat(i)}`, textAt: T0 + i })] });
    expect(draws.length).toBe(first);
  });

  test("it reads the connection as a message on its way cares", () => {
    put({ items: [user("u1")] });
    mount(() => useUserRowReads("u1", null));
    expect(last()).toMatchObject({ connecting: false, connected: true, signedOut: false });
    put({ reach: "connecting" });
    expect(last()).toMatchObject({ connecting: true, connected: false });
    put({ reach: "closed" });
    expect(last()).toMatchObject({ connecting: false, connected: false });
    put({ signedOut: true });
    expect(last()).toMatchObject({ signedOut: true });
  });

  // breaks when a message that is not on its way reads the connection: a link that comes and goes (its ping late on a busy page) drew every message
  // of yours on screen twice, though a sent message's foot says nothing of the link (./send-foot.ts)
  test("a message not on its way does not draw again when the link or the connection comes and goes", () => {
    put({ items: [user("u1")] });
    mount(() => useUserRowReads("u1", null, false));
    const first = draws.length;
    put({ link: "offline" });
    put({ link: "online" });
    put({ reach: "connecting" });
    put({ reach: "open" });
    put({ signedOut: true });
    expect(draws.length).toBe(first);
  });

  test("selecting, loading, whose and the tail are this row's own", () => {
    put({
      items: [
        user("u1", { text: "Which flight" }),
        reply("t1", { text: "The first", textDone: true }),
        user("u2", { text: "> The first\n\nThanks", at: T0 + 500 }),
      ],
      synced: false,
    });
    mount(() => useUserRowReads("u2", "The first"));
    expect(last()).toMatchObject({ tail: true, loading: true, whoseYours: "sylo", selecting: false, selectAt: null });
    put({ selecting: "u2", selectAt: { x: 5, y: 6 } });
    expect(last()).toMatchObject({ selecting: true, selectAt: { x: 5, y: 6 } });
    put({ selecting: "t1" });
    expect(last()).toMatchObject({ selecting: false, selectAt: null });
    mount(() => useUserRowReads("u1", null));
    expect(last()).toMatchObject({ tail: true, whoseYours: null });
  });

  test("it ends its run only when someone else or a pause comes after it", () => {
    put({ items: [user("u1"), user("u2", { at: T0 + 1000 }), reply("t1", { startedAt: T0 + 2000 })] });
    mount(() => useUserRowReads("u1", null));
    expect(last<{ tail: boolean }>().tail).toBe(false);
    mount(() => useUserRowReads("u2", null));
    expect(last<{ tail: boolean }>().tail).toBe(true);
  });
});
