import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PeopleContact } from "../../../core/people/contact-store.ts";
import type { People } from "../../../core/people/people.ts";
import { RequestsClient } from "../../../core/people/requests-client.ts";
import { accountOf, flush } from "../../../core/people/test-contacts.ts";
import { cardOf, FakeRequests, idOf } from "../../../core/people/test-requests.ts";
import { createRequestDeck, type RequestDeck, waitsForYou } from "./request-deck.ts";
import { requestView } from "./request-view.ts";

beforeEach(() => vi.useFakeTimers({ now: 1_000 }));
afterEach(() => vi.useRealTimers());

function world() {
  const chat = new FakeRequests();
  const deck = createRequestDeck(new RequestsClient(chat), { list: () => Promise.reject(new Error("unused")), set: () => Promise.reject(new Error("unused")) });
  return { chat, deck };
}
const cards = (deck: RequestDeck) => deck.state.getState().cards;
const standing = (deck: RequestDeck, n: number) => requestView(cards(deck).get(idOf(n)) as never, undefined, Date.now()).standing.kind;
const refuse = (chat: FakeRequests, code: string) => chat.say({ type: "request_result", opId: chat.acts.at(-1)?.opId ?? "", code } as never);
const contact = (name: string): PeopleContact => ({ id: "c-1", account: accountOf(1), name }) as PeopleContact;

describe("a card that runs out", () => {
  it("does by this device's own clock, with no frame, and at no other time", () => {
    const { chat, deck } = world();
    chat.say(cardOf(1, { exp: 5_000 }), cardOf(2, { exp: 9_000 }));
    const changes = vi.fn();
    deck.state.subscribe(changes);
    vi.advanceTimersByTime(3_999);
    expect(changes).not.toHaveBeenCalled();
    expect(waitsForYou(cards(deck).get(idOf(1)), Date.now())).toBe(true);
    vi.advanceTimersByTime(1);
    expect(changes).toHaveBeenCalledTimes(1);
    expect([standing(deck, 1), standing(deck, 2)]).toEqual(["expired", "open"]);
    expect(waitsForYou(cards(deck).get(idOf(1)), Date.now())).toBe(false);
    vi.advanceTimersByTime(4_000);
    expect(standing(deck, 2)).toBe("expired");
    chat.say(cardOf(1, { state: "expired", exp: 5_000 }), cardOf(2, { state: "expired", exp: 9_000 }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("by a clock that ran fast comes back once the clock is right", () => {
    const { chat, deck } = world();
    vi.setSystemTime(3_600_000);
    chat.say(cardOf(1, { exp: 1_800_000 }));
    const drawnExpired = () => deck.state.getState().ranOut >= 1_800_000;
    expect([standing(deck, 1), drawnExpired()]).toEqual(["expired", true]);
    vi.setSystemTime(2_000);
    vi.advanceTimersByTime(60_000);
    expect([standing(deck, 1), drawnExpired()]).toEqual(["open", false]);
    vi.advanceTimersByTime(1_800_000);
    expect([standing(deck, 1), drawnExpired()]).toEqual(["expired", true]);
  });

  it("does weeks away too, past the longest a timer can be set for", () => {
    const { chat, deck } = world();
    const exp = 1_000 + 40 * 86_400_000;
    chat.say(cardOf(1, { exp }));
    vi.advanceTimersByTime(exp - 1_001);
    expect(deck.state.getState().ranOut).toBeLessThan(exp);
    vi.advanceTimersByTime(1);
    expect(deck.state.getState().ranOut).toBe(exp);
  });
});

describe("an act", () => {
  it("that another device won leaves the card as that device answered it", async () => {
    const { chat, deck } = world();
    chat.say(cardOf(1));
    const act = deck.acts.getState().act(idOf(1), { act: "todo" });
    chat.say(cardOf(1, { state: "answered", answer: { did: "seen", at: 1_500, state: "sending" } }));
    refuse(chat, "closed");
    expect(await act).toBe(false);
    expect(requestView(cards(deck).get(idOf(1)) as never, undefined, 1_600).standing).toMatchObject({ kind: "answered", answered: { what: "seen" } });
    expect(deck.acts.getState().doing.get(idOf(1))).toMatchObject({ busy: undefined, problem: "closed" });
  });

  it("refused keeps a reply's words, through other cards and a connection that went and came", async () => {
    const { chat, deck } = world();
    chat.say(cardOf(1));
    deck.acts.getState().step(idOf(1), "reply");
    deck.acts.getState().draft(idOf(1), "On Friday");
    const act = deck.acts.getState().act(idOf(1), { act: "reply", text: "On Friday" });
    refuse(chat, "terms_required");
    expect(await act).toBe(false);
    chat.speak(false);
    chat.speak(true);
    chat.say(cardOf(2), cardOf(1), { type: "requests_end", more: false });
    expect(deck.acts.getState().doing.get(idOf(1))).toMatchObject({ step: "reply", draft: "On Friday", problem: "terms_required" });
  });

  it("on a card that went while it was out leaves nothing of it", async () => {
    const { chat, deck } = world();
    chat.say(cardOf(1));
    deck.acts.getState().draft(idOf(1), "On Friday");
    const act = deck.acts.getState().act(idOf(1), { act: "reply", text: "On Friday" });
    chat.say({ type: "request_gone", ids: [idOf(1)] });
    refuse(chat, "unknown");
    expect(await act).toBe(false);
    expect(deck.acts.getState().doing.size).toBe(0);
  });
});

describe("the names beside the cards", () => {
  it("are the person's own contacts, read again as they change, each the same object until it does", async () => {
    const { deck } = world();
    let now = [contact("Sam Lee")];
    let told = (): void => undefined;
    const people = {
      account: () => Promise.resolve(accountOf(2)),
      contacts: () => Promise.resolve({ state: "ready", canChange: true, contacts: now }),
      subscribe: (listener: () => void) => {
        told = listener;
        return () => {
          told = () => undefined;
        };
      },
    } as unknown as Pick<People, "account" | "contacts" | "subscribe">;
    const stop = deck.withPeople(people);
    await flush();
    const first = deck.state.getState().contacts.get(accountOf(1));
    expect(first?.name).toBe("Sam Lee");
    now = [contact("Sam Lee")];
    told();
    await flush();
    expect(deck.state.getState().contacts.get(accountOf(1))).toBe(first);
    now = [];
    told();
    await flush();
    expect(deck.state.getState().contacts.size).toBe(0);
    stop();
  });
});

describe("whether contacts can send this person things", () => {
  it("is known once their Sylo told its cards, even none, and still once the connection is away", () => {
    const { chat, deck } = world();
    expect(deck.state.getState().told).toBe(false);
    chat.say({ type: "requests_end", more: false });
    expect(deck.state.getState().told).toBe(true);
    chat.speak(false);
    expect(deck.state.getState().told).toBe(true);
  });
});

describe("older cards", () => {
  it("are read until one is as old as the messages loaded, or the one asked for is held", async () => {
    const { chat, deck } = world();
    chat.say(cardOf(9, { after: 50 }), { type: "requests_end", more: true });
    const back = deck.backTo(30);
    expect(chat.gets).toHaveLength(1);
    chat.say(cardOf(8, { after: 40 }), { type: "requests_end", requestId: chat.gets[0]?.requestId ?? "", more: true });
    await flush();
    expect(chat.gets).toHaveLength(2);
    chat.say(cardOf(7, { after: 20 }), { type: "requests_end", requestId: chat.gets[1]?.requestId ?? "", more: true });
    await back;
    expect(chat.gets).toHaveLength(2);
    const found = deck.find(idOf(6));
    chat.say(cardOf(6, { after: 10 }), { type: "requests_end", requestId: chat.gets[2]?.requestId ?? "", more: false });
    expect(await found).toBe(true);
    expect(await deck.find(idOf(5))).toBe(false);
    expect(chat.gets).toHaveLength(3);
  });

  it("that didn't come are read once the connection is back, with nothing more scrolled", async () => {
    const { chat, deck } = world();
    chat.say(cardOf(9, { after: 50 }), { type: "requests_end", more: true });
    const back = deck.backTo(30);
    chat.speak(false);
    await back;
    chat.speak(true);
    expect(chat.gets).toHaveLength(1);
    chat.say(cardOf(9, { after: 50 }), { type: "requests_end", more: true });
    expect(chat.gets).toHaveLength(2);
    chat.say(cardOf(8, { after: 20 }), { type: "requests_end", requestId: chat.gets[1]?.requestId ?? "", more: true });
    await flush();
    chat.say(cardOf(9, { after: 50 }), { type: "requests_end", more: true });
    expect(chat.gets).toHaveLength(2);
  });

  it("aren't asked for again and again when a page doesn't come", async () => {
    const { chat, deck } = world();
    chat.say(cardOf(9, { after: 50 }), { type: "requests_end", more: true });
    const found = deck.find(idOf(1));
    chat.speak(false);
    expect(await found).toBe(false);
    expect(chat.gets).toHaveLength(1);
  });
});

describe("the end of a session", () => {
  it("lets go of every card, name, typed word and timer", () => {
    const { chat, deck } = world();
    chat.say(cardOf(1));
    deck.acts.getState().draft(idOf(1), "On Friday");
    deck.dispose();
    expect(deck.state.getState()).toMatchObject({ order: [] });
    expect([cards(deck).size, deck.state.getState().contacts.size, deck.acts.getState().doing.size, vi.getTimerCount()]).toEqual([0, 0, 0, 0]);
    chat.say(cardOf(2));
    expect(cards(deck).size).toBe(0);
  });

  it("is all there is on a connection that doesn't speak them: no card, nothing asked, no timer", async () => {
    const { chat, deck } = world();
    chat.speak(false);
    await deck.backTo(1);
    expect(await deck.find(idOf(1))).toBe(false);
    expect([cards(deck).size, chat.gets.length, vi.getTimerCount()]).toEqual([0, 0, 0]);
  });
});
