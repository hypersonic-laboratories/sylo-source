import { describe, expect, it } from "vitest";
import { thisScreen } from "@/core/browser/screen";
import { routeNoticeLink } from "@/core/notifications/notice-link";
import { cardTarget, needSource, needsLine, oldestNeed, WHEEL_SOURCE } from "./need-find.ts";
import { sourceWords } from "./open-asks.ts";
import type { AssistantItem, ChatItem } from "./store";

function turn(id: string, extra: Partial<AssistantItem> = {}): ChatItem {
  return { kind: "assistant", id, trigger: "message", phase: "done", steps: [], text: "", ...extra } as AssistantItem;
}
const ask = (request: object, answer?: object) => ({ request, at: 1, ...(answer ? { answer } : {}) });
const handoff = { kind: "handoff", id: "h1", reason: "r", site: { domain: "justworks.com" } };
const signin = { kind: "signin", id: "s1", purpose: "check", site: { domain: "justworks.com" } };
const email = { id: "e1", kind: "email", from: "me", to: [{ name: "Priya", address: "p@x.com" }], subject: "s", body: "b" };

describe("what 'Needs you' points at", () => {
  it("is nothing for a chat with nothing waiting", () => {
    expect(oldestNeed([])).toBeNull();
    expect(oldestNeed([{ kind: "user", id: "u", text: "hi", at: 1 } as ChatItem, turn("t1")])).toBeNull();
  });

  it("is the oldest row's first ask, with its row and card ids", () => {
    const need = oldestNeed([turn("t1", { seq: 7, requests: [ask(signin), ask(handoff)] as never }), turn("t2", { requests: [ask(handoff)] as never })]);
    expect(need).toMatchObject({ kind: "ask", turn: "t1", seq: 7, ask: { id: "s1", source: "justworks.com sign-in" } });
  });

  it("skips an answered ask, so Not now clears the status", () => {
    const answered = turn("t1", { requests: [ask(handoff, { outcome: "declined", at: 2 })] as never });
    expect(oldestNeed([answered])).toBeNull();
    expect(oldestNeed([answered, turn("t2", { requests: [ask(signin)] as never })])).toMatchObject({ turn: "t2" });
  });

  it("names each kind in a few words", () => {
    const of = (extra: Partial<AssistantItem>) => needSource(oldestNeed([turn("t", extra)]));
    expect(of({ requests: [ask(handoff)] as never })).toBe("Take control on justworks.com");
    expect(of({ requests: [ask({ ...handoff, site: undefined })] as never })).toBe("Take control");
    expect(of({ requests: [ask(signin)] as never })).toBe("justworks.com sign-in");
    expect(of({ requests: [ask({ kind: "cvc", id: "c" })] as never })).toBe("Card security code");
    expect(of({ requests: [ask({ kind: "card", id: "c", purpose: "pay for TAP 1331" })] as never })).toBe("A payment");
    expect(of({ artifacts: [{ artifact: email, at: 1 }] as never })).toBe("Email to Priya");
  });

  it("marks an approval as docked, so Chat alone shows it", () => {
    const need = oldestNeed([turn("t1", { approval: { id: "a1", kind: "money", ask: "book a flight", amount: { display: "$620" } } as never })]);
    expect(need).toMatchObject({ kind: "ask", ask: { id: "a1", dock: true, source: "Book a flight" } });
  });

  it("is the wheel in your hands when no ask waits", () => {
    const held = turn("t1", { browser: { control: { since: 1 } } as never });
    expect(oldestNeed([held])).toEqual({ kind: "wheel", turn: "t1" });
    expect(needSource(oldestNeed([held]))).toBe(WHEEL_SOURCE());
    expect(oldestNeed([turn("t1", { browser: { control: { since: 1 }, closedAt: 2 } as never })])).toBeNull();
    // an ask outranks the wheel, whichever is older
    expect(oldestNeed([held, turn("t2", { requests: [ask(signin)] as never })])).toMatchObject({ kind: "ask", turn: "t2" });
  });

  it("is not the wheel of a task another screen holds: only the holding screen, or a hold that names nobody, is pointed at", () => {
    const by = (name?: string) => turn("t1", { browser: { control: { since: 1, ...(name === undefined ? null : { by: name }) } } as never });
    expect(oldestNeed([by("another-screen-id")])).toBeNull();
    expect(oldestNeed([by(thisScreen())])).toEqual({ kind: "wheel", turn: "t1" });
    expect(oldestNeed([by()])).toEqual({ kind: "wheel", turn: "t1" });
    // the next held task of this screen is still found behind one held elsewhere
    expect(oldestNeed([by("another-screen-id"), turn("t2", { browser: { control: { since: 1, by: thisScreen() } } as never })])).toEqual({
      kind: "wheel",
      turn: "t2",
    });
  });

  it("looks for no ask when the chat counts none (a streaming draw), but still finds the wheel", () => {
    const items = [turn("t1", { requests: [ask(signin)] as never }), turn("t2", { browser: { control: { since: 1 } } as never })];
    expect(oldestNeed(items, false)).toEqual({ kind: "wheel", turn: "t2" });
    expect(oldestNeed(items, true)).toMatchObject({ kind: "ask", turn: "t1" });
  });

  it("says the status and its source as one line", () => {
    expect(needsLine("Needs you", "Email to Priya")).toBe("Needs you: Email to Priya");
    expect(needsLine("Needs you", null)).toBe("Needs you");
  });

  it("keeps a long phrase short", () => {
    const long = sourceWords("a photo of Maya's passport photo page for the renewal form");
    expect(long.length).toBeLessThanOrEqual(32);
    expect(long.startsWith("A photo")).toBe(true);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("where a tap on an ask's notification goes in the chat on screen", () => {
  const rows = [turn("t1", { seq: 7, requests: [ask(signin)] as never }), turn("t2", { seq: 9, requests: [ask(handoff)] as never })];

  it("marks the card the notification names, as Needs you marks its own, in the chat the notification names", () => {
    expect(cardTarget(rows, { seq: 0, thread: "side1", card: { id: "h1" } }, true)).toEqual({ seq: 9, row: "t2", mark: "h1", thread: "side1" });
    expect(cardTarget(rows, { seq: 0, card: { id: "s1" } }, true)).toEqual({ seq: 7, row: "t1", mark: "s1" });
  });

  it("marks a take-control card by the run its notification names, whose card is handover-<run>-<n>", () => {
    const run = [turn("t3", { seq: 11, requests: [ask({ ...handoff, id: "handover-run-7-2" })] as never })];
    expect(cardTarget(run, { seq: 0, card: { id: "run-7" } }, true)).toEqual({ seq: 11, row: "t3", mark: "handover-run-7-2" });
    expect(cardTarget(run, { seq: 0, card: { id: "run-8" } }, true)).toBeNull();
    expect(cardTarget(run, { seq: 0, card: { id: "run" } }, true)).toBeNull();
  });

  it("a link of a card's notification opens its side chat and marks it; with no chat the main chat; with no card the oldest ask", () => {
    const opened: Parameters<typeof cardTarget>[1][] = [];
    for (const query of ["k=card&t=side1&c=h1", "k=card&c=s1", "k=card&t=side1"]) {
      routeNoticeLink(`sylo://notice?${query}`, (target) => opened.push(target));
    }
    const goes = opened.map((target) => ({ chat: target.thread ?? "main", ...(cardTarget(rows, target, true) as object) }));
    expect(goes).toEqual([
      { chat: "side1", seq: 9, row: "t2", mark: "h1", thread: "side1" },
      { chat: "main", seq: 7, row: "t1", mark: "s1" },
      { chat: "side1", seq: 7, row: "t1", mark: "s1", thread: "side1" },
    ]);
  });

  it("goes to the oldest ask of the chat when the notification names none", () => {
    expect(cardTarget(rows, { seq: 0, thread: "side1", card: {} }, true)).toEqual({ seq: 7, row: "t1", mark: "s1", thread: "side1" });
  });

  it("waits for the chat's history for a card not yet among the rows, then leaves the chat open for one that is gone", () => {
    const calm = [turn("t2", { seq: 9, requests: [ask(handoff)] as never })];
    expect(cardTarget(calm, { seq: 0, card: { id: "gone" } }, false)).toBe("wait");
    expect(cardTarget(calm, { seq: 0, card: { id: "gone" } }, true)).toBeNull();
    expect(cardTarget([], { seq: 0, card: {} }, true)).toBeNull();
  });

  it("a sign-in's notification whose request is not the card's id (the card was drawn under a newer one) lands on the chat's open sign-in", () => {
    // the push named the request it was sent for; the card the chat holds carries the run's first request's id, or a newer one's
    const held = [turn("t1", { seq: 7, requests: [ask({ ...signin, id: "req-newer" })] as never }), turn("t2", { seq: 9, requests: [ask(handoff)] as never })];
    expect(cardTarget(held, { seq: 0, thread: "side1", card: { id: "req-first" } }, true)).toEqual({ seq: 7, row: "t1", mark: "req-newer", thread: "side1" });
    // found at once: no waiting for a history that is not needed
    expect(cardTarget(held, { seq: 0, card: { id: "req-first" } }, false)).toEqual({ seq: 7, row: "t1", mark: "req-newer" });
    // an answered sign-in is no card to land on
    const answered = [turn("t1", { seq: 7, requests: [ask({ ...signin, id: "req-newer" }, { outcome: "done", at: 2 })] as never })];
    expect(cardTarget(answered, { seq: 0, card: { id: "req-first" } }, true)).toBeNull();
  });

  it("with two tasks' sign-ins in a chat, a tap that names a card's newest request lands on that card, not the oldest", () => {
    const held = [
      turn("t1", { seq: 7, requests: [ask({ ...signin, id: "card-a", latest: "req-a2" })] as never }),
      turn("t2", { seq: 9, requests: [ask({ ...signin, id: "card-b", latest: "req-b3" })] as never }),
    ];
    expect(cardTarget(held, { seq: 0, card: { id: "req-b3" } }, true)).toEqual({ seq: 9, row: "t2", mark: "card-b" });
    expect(cardTarget(held, { seq: 0, card: { id: "req-a2" } }, true)).toEqual({ seq: 7, row: "t1", mark: "card-a" });
    expect(cardTarget(held, { seq: 0, card: { id: "card-b" } }, true)).toEqual({ seq: 9, row: "t2", mark: "card-b" });
  });

  it("marks nothing for an approval, which docks above the composer where Chat alone shows it", () => {
    const approval = turn("t3", { approval: { id: "a1", kind: "send", ask: "send an email" } as never });
    expect(cardTarget([approval], { seq: 0, card: { id: "a1" } }, true)).toBeNull();
  });
});
