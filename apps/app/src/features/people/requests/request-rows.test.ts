/**
 * What a change costs the chat with cards in it: the real row part and the real places hook on a real deck, in a headless React root (fx/test-hook-root). Only the
 * card itself is stood in for, by one that counts. And the ways to a card from elsewhere: a to-do or a reminder, and a tap on an alert.
 */
import { createElement, memo } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppFront } from "../../../core/device/peers-release.ts";
import { RequestsClient } from "../../../core/people/requests-client.ts";
import { cardOf, FakeRequests, idOf } from "../../../core/people/test-requests.ts";
import { type HookRoot, hookRoot } from "../../../fx/test-hook-root.ts";
import { useOpenMessage } from "../../chat/open-message-store.ts";
import type { RequestCardProps } from "./RequestCard.tsx";
import { RowRequests } from "./RowRequests.tsx";
import { createRequestDeck, type RequestDeck } from "./request-deck.ts";
import { useRequestSheet } from "./request-menu.ts";
import { markOf, openRequest, peopleTapped, useRequestGoal } from "./request-open.ts";
import { CardPlacesContext } from "./request-places.context.ts";
import { useCardPlaces, useCardsAtEnd, useKnownSize, useLeavesCards, useRequestedCard } from "./use-card-places.ts";

const here = vi.hoisted(() => ({
  drawn: new Map<string, unknown[]>(),
  deck: undefined as unknown,
  side: "side-1" as string | null,
  routes: [] as string[],
  said: [] as unknown[],
  back: 0,
  tab: "chat" as string | null,
  known: () => 10,
}));

vi.mock("./RequestCard", () => ({
  RequestCard: (props: RequestCardProps) => {
    here.drawn.set(props.view.id, [...(here.drawn.get(props.view.id) ?? []), props]);
    return null;
  },
}));
vi.mock("@/session/session", () => ({ useSession: (pick: (s: object) => unknown) => pick({ requests: here.deck }) }));
vi.mock("@/features/chat/OpenMessageMark", () => ({ CardMark: ({ children }: { children: unknown }) => children }));
vi.mock("@/features/chat/asks/AskColumn", () => ({ ASK_GAP: 12 }));
vi.mock("@/features/chat/useChatColumn", () => ({ useChatMax: () => 700 }));
vi.mock("@/features/chat/held-rows", () => ({ knownRowSize: here.known }));
vi.mock("@/design", () => ({
  announce: (line: string, options?: object) => void here.said.push([line, options]),
  layout: { gutter: { compact: 16 } },
  radius: { card: 20 },
}));
vi.mock("@/features/chat/live-chat", () => ({ liveChat: () => ({ chat: { closeHistoryWindow: () => void (here.back += 1) } }) }));
vi.mock("@/features/sidechats/store", () => ({
  useSideChats: {
    getState: () => ({
      current: here.side,
      open: (id: string | null) => {
        here.side = id;
      },
    }),
  },
}));
vi.mock("@/nav/url-tab", () => ({ currentUrlTab: () => here.tab }));
vi.mock("expo-router", () => ({ router: { navigate: (to: string) => void here.routes.push(to) } }));
vi.mock("react-native", () => ({ StyleSheet: { create: (styles: object) => styles }, View: "view", ScrollView: "scroll" }));

const WAITS = { exp: Date.now() + 86_400_000 };
const row = (seq: number) => ({ id: `row-${seq}`, seq });
const rowDraws = new Map<string, number>();
const Row = memo(function Row({ id }: { id: string }) {
  rowDraws.set(id, (rowDraws.get(id) ?? 0) + 1);
  return [createElement(RowRequests, { key: "above", row: id, at: "above" }), createElement(RowRequests, { key: "below", row: id, at: "below" })];
});
const seen = { screens: 0, atEnd: { count: 0, waits: false }, size: undefined as unknown };
function Screen({ rows, on = true, focused = true }: { rows: readonly { id: string; seq: number }[]; on?: boolean; focused?: boolean }) {
  const deck = here.deck as RequestDeck | undefined;
  const places = useCardPlaces(deck, rows, { on, windowed: false });
  seen.screens += 1;
  seen.atEnd = useCardsAtEnd(deck, places, rows.at(-1)?.id);
  seen.size = useKnownSize(places);
  useLeavesCards(deck, { on, focused });
  useRequestedCard(deck, places, { ready: on, rows: rows.length });
  return createElement(
    CardPlacesContext,
    { value: places },
    rows.map((each) => createElement(Row, { key: each.id, id: each.id })),
  );
}

let chat: FakeRequests;
let deck: RequestDeck;
let root: HookRoot;
const draws = () => Object.fromEntries([...here.drawn].map(([id, all]) => [Number(id.slice(1)), all.length]));
const propsOf = (n: number) => here.drawn.get(idOf(n))?.at(-1) as RequestCardProps;
const say = (...frames: Parameters<FakeRequests["say"]>) => {
  chat.say(...frames);
  root.flush();
};
const reset = () => {
  here.drawn.clear();
  rowDraws.clear();
  seen.screens = 0;
};

beforeEach(() => {
  chat = new FakeRequests();
  deck = createRequestDeck(new RequestsClient(chat), {} as never);
  Object.assign(here, { deck, side: "side-1", routes: [], said: [], back: 0 });
  root = hookRoot();
  chat.say(cardOf(1, { after: 1, ...WAITS }), cardOf(2, { after: 2, ...WAITS }), cardOf(3, { after: 2, ...WAITS }));
  root.render(createElement(Screen, { rows: [row(1), row(2)] }));
});
afterEach(() => {
  root.unmount();
  deck.dispose();
  reset();
  useRequestGoal.setState({ id: undefined });
  useRequestSheet.setState({ sheet: undefined });
  useOpenMessage.getState().take();
});

describe("a reply being typed as another device answers", () => {
  const rows = [row(1), row(2)];
  const answered = (n: number) => cardOf(n, { after: 1, ...WAITS, state: "answered", answer: { did: "seen", at: 1_500, state: "sent" } });
  const typed = (n: number) => deck.acts.getState().doing.get(idOf(n))?.draft;
  const show = (props: { on?: boolean; focused?: boolean }, tab: string | null = "chat") => {
    here.tab = tab;
    root.render(createElement(Screen, { rows, ...props }));
  };
  beforeEach(() => {
    for (const n of [1, 2]) {
      deck.acts.getState().step(idOf(n), "reply");
      deck.acts.getState().draft(idOf(n), "On Fri");
    }
    say(answered(1));
  });

  it("stays while the person is in the chat, a sheet over it included, and goes as they leave for another tab", () => {
    expect(propsOf(1).doing.draft).toBe("On Fri");
    show({ focused: false }, null);
    show({});
    expect(typed(1)).toBe("On Fri");
    show({ focused: false }, "things");
    expect(typed(1)).toBeUndefined();
    // one that still waits keeps its reply
    expect(typed(2)).toBe("On Fri");
  });

  it("goes as they leave for another chat, but not while the reply is on its way", async () => {
    const act = deck.acts.getState().act(idOf(1), { act: "reply", text: "On Fri" });
    show({ on: false });
    expect(typed(1)).toBe("On Fri");
    say({ type: "request_result", opId: chat.acts.at(-1)?.opId ?? "", code: "closed" });
    expect(await act).toBe(false);
    show({});
    expect(typed(1)).toBe("On Fri");
    show({ on: false });
    expect(typed(1)).toBeUndefined();
    expect(typed(2)).toBe("On Fri");
  });
});

describe("what a change draws again", () => {
  it("is no card and no row for a new message, a streamed step or a scroll's draw of the screen", () => {
    expect(draws()).toEqual({ 1: 1, 2: 1, 3: 1 });
    reset();
    root.render(createElement(Screen, { rows: [row(1), row(2)] }));
    root.render(createElement(Screen, { rows: [row(1), row(2), row(3)] }));
    expect(draws()).toEqual({});
    expect(Object.fromEntries(rowDraws)).toEqual({ "row-3": 1 });
  });

  it("is the one card that changed, was typed on, or was pressed, and not the screen", async () => {
    reset();
    say(cardOf(2, { after: 2, ...WAITS, state: "answered", answer: { did: "seen", at: 1_500, state: "sending" } }));
    expect(draws()).toEqual({ 2: 1 });
    reset();
    deck.acts.getState().draft(idOf(3), "On Fri");
    root.flush();
    expect(draws()).toEqual({ 3: 1 });
    expect(seen.screens).toBe(0);
    propsOf(3).onAct({ act: "reply", text: "On Friday" });
    root.flush();
    expect(propsOf(3).doing).toMatchObject({ busy: "reply", draft: "On Fri" });
    expect(here.drawn.has(idOf(1))).toBe(false);
  });

  it("is the card that ran out, by this device's clock", () => {
    vi.useFakeTimers({ now: Date.now() });
    try {
      say(cardOf(4, { after: 1, exp: Date.now() + 1_000 }));
      reset();
      vi.advanceTimersByTime(1_000);
      root.flush();
      expect(draws()).toEqual({ 4: 1 });
      expect(propsOf(4).view.standing.kind).toBe("expired");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the chat with the cards in it", () => {
  it("draws none in a side chat or a temporary one, and keeps the words typed for the way back", () => {
    deck.acts.getState().step(idOf(1), "reply");
    deck.acts.getState().draft(idOf(1), "On Friday");
    root.render(createElement(Screen, { rows: [row(1), row(2)], on: false }));
    reset();
    say(cardOf(1, { after: 1, exp: WAITS.exp + 1 }));
    expect(draws()).toEqual({});
    root.render(createElement(Screen, { rows: [row(1), row(2)] }));
    expect(propsOf(1).doing).toMatchObject({ step: "reply", draft: "On Friday" });
  });

  it("knows how many stand at the end and whether one waits, and leaves their rows' heights to the list", () => {
    expect(seen.atEnd).toEqual({ count: 2, waits: true });
    const size = seen.size as (item: object, index: number) => unknown;
    expect([size(row(1), 0), size({ id: "row-9" }, 1)]).toEqual([undefined, 10]);
  });

  it("is untouched where the connection has no cards: the rows' own heights, and nothing at the end", () => {
    say({ type: "request_gone", ids: [idOf(1), idOf(2), idOf(3)] });
    expect(seen.size).toBe(here.known);
    expect(seen.atEnd).toEqual({ count: 0, waits: false });
    here.deck = undefined;
    root.unmount();
    root = hookRoot();
    root.render(createElement(Screen, { rows: [row(1), row(2)] }));
    expect(seen.size).toBe(here.known);
    expect(draws()).toMatchObject({ 1: 1 });
  });

  it("asks for the updated Terms where a reply was refused for them, with the words kept", async () => {
    deck.acts.getState().draft(idOf(1), "On Friday");
    propsOf(1).onAct({ act: "reply", text: "On Friday" });
    say({ type: "request_result", opId: chat.acts.at(-1)?.opId ?? "", code: "not_available", detail: "terms_required" } as never);
    await vi.waitFor(() => expect(useRequestSheet.getState().sheet).toEqual({ id: idOf(1), kind: "terms" }));
    expect(deck.acts.getState().doing.get(idOf(1))?.draft).toBe("On Friday");
    propsOf(2).onMenu();
    expect(useRequestSheet.getState().sheet).toEqual({ id: idOf(2), kind: "menu" });
  });
});

describe("what a screen reader hears of an act", () => {
  const answer = (code?: string) =>
    say({ type: "request_result", opId: chat.acts.at(-1)?.opId ?? "", ...(code === undefined ? { ok: true } : { code }) } as never);

  it("is how it went, in fixed words, with nothing of the card's and no name", async () => {
    propsOf(1).onAct({ act: "todo" });
    answer();
    await vi.waitFor(() => expect(here.said).toEqual([["Added to To Do", undefined]]));
    propsOf(2).onAct({ act: "todo" });
    answer("list_full");
    await vi.waitFor(() => expect(here.said.at(-1)).toEqual(["Your To Do is full. Clear something first.", { assertive: true, shownIn: "live-region" }]));
    deck.acts.getState().draft(idOf(3), "On Friday");
    propsOf(3).onAct({ act: "reply", text: "On Friday" });
    answer("contact_changed");
    await vi.waitFor(() => expect(here.said).toHaveLength(3));
    expect(JSON.stringify(here.said)).not.toMatch(/On Friday|water the plants|Sam/u);
  });

  it("leaves a reply whose card ended meanwhile to the card, which says so with the words typed", async () => {
    propsOf(1).onAct({ act: "reply", text: "On Friday" });
    say(cardOf(1, { after: 1, ...WAITS, state: "answered", answer: { did: "seen", at: 1_500, state: "sent" } }));
    answer("closed");
    await vi.waitFor(() => expect(deck.acts.getState().doing.get(idOf(1))?.problem).toBe("closed"));
    expect(here.said).toEqual([]);
  });
});

describe("the way to a card", () => {
  it("from a to-do or a reminder is the main chat, at the row the card stands by, with the card marked", () => {
    openRequest(idOf(2));
    root.flush();
    expect([here.side, here.routes]).toEqual([null, ["/chat"]]);
    expect(useOpenMessage.getState().target).toEqual({ seq: 0, row: "row-2", mark: markOf(idOf(2)) });
    expect(useRequestGoal.getState().id).toBeUndefined();
  });

  it("reads an older card first, and leaves the chat as it is when it isn't kept any more", async () => {
    say({ type: "requests_end", more: true });
    openRequest(idOf(0));
    root.flush();
    say(cardOf(0, { after: 1, ...WAITS }), { type: "requests_end", requestId: chat.gets.at(-1)?.requestId ?? "", more: false });
    await vi.waitFor(() => expect(useOpenMessage.getState().target).toMatchObject({ row: "row-1", mark: markOf(idOf(0)) }));
    useOpenMessage.getState().take();
    openRequest("gone-card");
    root.flush();
    await vi.waitFor(() => expect(useRequestGoal.getState().id).toBeUndefined());
    expect(useOpenMessage.getState().target).toBeNull();
  });

  it("from an alert is the main chat with one release allowed; another kind's tap does neither", () => {
    const front = new AppFront();
    front.is(true);
    const answered = vi.fn();
    peopleTapped("chat", answered, front);
    expect([here.side, answered.mock.calls.length, here.back]).toEqual(["side-1", 0, 0]);
    peopleTapped("people", answered, front);
    // an older stretch of the chat gives way to the newest messages, where the card stands
    expect([here.side, answered.mock.calls.length, here.back]).toEqual([null, 1, 1]);
    expect([front.use(), front.use(), front.use()]).toEqual(["front", "tap", undefined]);
  });
});
