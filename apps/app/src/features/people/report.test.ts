// The report sheet's payload: about the person, or the card it was made from; every reason the spec lists and no other; and the note only when there is one. What
// goes on the wire is held by core/feedback/feedback.test.ts against the spec's own decoder.
import { personReasons as SPEC_REASONS } from "@sylo/protocol/api/routes";
import { describe, expect, it, vi } from "vitest";
import type { ItemsRead, ReportItem } from "../../core/people/report-items";
import { cardOf } from "../../core/people/test-requests";
import {
  chatItems,
  chatPart,
  PERSON_NOTE_MAX,
  personReasons,
  personReport,
  REPORT_PERSON_WORDS,
  reportedCard,
  reportedPart,
  reportPersonProblem,
} from "./report";
import { createReportItems, itemsToSend } from "./report-items";

// a made-up account id: b64u of 32 bytes
const ACCOUNT = `${"Q".repeat(42)}E`;

describe("a person's report", () => {
  it("is about the person, with the account, the reason and the trimmed note", () => {
    expect(personReport({ account: ACCOUNT, reason: "impersonation", note: "  Uses my name.  " })).toEqual({
      account: ACCOUNT,
      target: "person",
      reason: "impersonation",
      note: "Uses my name.",
    });
  });

  it("carries no note when none was written, and no evidence", () => {
    const report = personReport({ account: ACCOUNT, reason: "spam", note: " \n " });
    expect(report).toEqual({ account: ACCOUNT, target: "person", reason: "spam" });
    expect("evidence" in report).toBe(false);
  });

  it("offers every reason the spec lists, in its order, each with words", () => {
    const offered = personReasons();
    expect(offered.map((r) => r.id)).toEqual([...SPEC_REASONS]);
    for (const reason of offered) {
      expect(reason.title.length).toBeGreaterThan(0);
      expect(reason.line.length).toBeGreaterThan(0);
    }
  });

  it("keeps a note to what the backend takes", () => {
    expect(PERSON_NOTE_MAX).toBe(1000);
  });

  it("says what went wrong in the sheet's words", () => {
    expect(reportPersonProblem("network")).toBe(REPORT_PERSON_WORDS.offline());
    expect(reportPersonProblem("limited")).toBe(REPORT_PERSON_WORDS.limited());
    expect(reportPersonProblem("failed")).toBe(REPORT_PERSON_WORDS.failed());
  });
});

describe("a report from a card", () => {
  it("is about the request or the question, and about the person for a kind this version doesn't know", () => {
    expect(reportedPart(cardOf(1))).toEqual({ target: "request", part: "item" });
    expect(reportedPart(cardOf(1, { kind: "ask" }))).toEqual({ target: "ask", part: "item" });
    expect(reportedPart(cardOf(1, { kind: "other", text: undefined }))).toEqual({ target: "person", part: "item" });
  });

  it("means the other person's answer on the person's own card, once there is one", () => {
    expect(reportedPart(cardOf(1, { way: "out", state: "sent" }))).toEqual({ target: "request", part: "item" });
    expect(reportedPart(cardOf(1, { way: "out", state: "answered", answer: { did: "seen", at: 1_500 } }))).toEqual({ target: "request", part: "answer" });
  });

  it("holds nothing of what was sent but the items the sheet lists, in their order", () => {
    const card = cardOf(1);
    const item = (signed: string): ReportItem => ({ signed, mine: false, at: 1_000, kind: "request", says: { text: "Hi" } });
    expect(reportedCard(card, undefined)).toEqual({ account: card.account, target: "request" });
    expect(reportedCard(card, [item("aXRlbQ"), item("YmVmb3Jl")])).toEqual({ account: card.account, target: "request", evidence: ["aXRlbQ", "YmVmb3Jl"] });
  });
});

describe("what was sent, on the sheet", () => {
  const shown: ItemsRead = { ok: true, items: [{ signed: "aXRlbQ", mine: false, at: 1_000, kind: "request", says: { text: "Hi" } }], short: false };
  function world() {
    const reads: ((read: ItemsRead) => void)[] = [];
    const store = createReportItems(() => new Promise((answer) => reads.push(answer)));
    return { reads, store, sends: () => itemsToSend(store.getState())?.length };
  }

  it("is read only once the reporter turns it on, and goes only once it is on screen", async () => {
    const { reads, store, sends } = world();
    expect([reads.length, sends()]).toEqual([0, undefined]);
    store.getState().turn(true);
    expect([reads.length, store.getState().read, sends()]).toEqual([1, undefined, undefined]);
    reads[0]?.(shown);
    await vi.waitFor(() => expect(sends()).toBe(1));
    store.getState().turn(false);
    expect([store.getState().read, sends()]).toEqual([undefined, undefined]);
  });

  it("that can't be read leaves a report without it, and can be asked for again", async () => {
    const { reads, store, sends } = world();
    store.getState().turn(true);
    reads[0]?.({ ok: false });
    await vi.waitFor(() => expect(store.getState().read).toEqual({ ok: false }));
    expect(sends()).toBeUndefined();
    store.getState().again();
    reads[1]?.(shown);
    await vi.waitFor(() => expect(sends()).toBe(1));
  });

  it("that comes after the switch was turned off, or for an earlier ask, is let go", async () => {
    const { reads, store } = world();
    store.getState().turn(true);
    store.getState().turn(false);
    reads[0]?.(shown);
    await Promise.resolve();
    expect(store.getState()).toMatchObject({ on: false, read: undefined });
    store.getState().turn(true);
    reads[0]?.(shown);
    await new Promise((done) => setTimeout(done, 0));
    expect(store.getState().read).toBeUndefined();
  });
});

describe("a report from a chat", () => {
  const signed = (words: string) => new TextEncoder().encode(`signed ${words}`);
  const chat = {
    name: `d.${"A".repeat(43)}`,
    messages: [
      { seq: 4, mine: true, at: 1, words: "stop", signed: signed("stop") },
      { seq: 5, mine: false, at: 2, words: "never", signed: signed("never") },
    ],
    cards: [new Uint8Array([1]), new Uint8Array([2])],
    short: true,
  };

  it("lists the messages the reported one first, as a card's items are, each with whose it is and its words", () => {
    const read = chatItems(chat);
    expect(read).toMatchObject({ ok: true, short: true });
    expect(read.ok ? read.items.map((item) => [item.mine, item.kind, "text" in item.says ? item.says.text : ""]) : []).toEqual([
      [false, "message", "never"],
      [true, "message", "stop"],
    ]);
    expect(chatItems(undefined)).toEqual({ ok: false });
    expect(chatItems({ ...chat, messages: [] })).toEqual({ ok: false });
  });

  it("carries exactly the messages listed, oldest first, with their numbers and the cards, and goes about the person", () => {
    expect(chatPart(chat)).toEqual({
      name: chat.name,
      messages: [
        { message: signed("stop"), seq: 4 },
        { message: signed("never"), seq: 5 },
      ],
      cards: chat.cards,
    });
    const report = personReport({ account: "a", reason: "harassment", note: "", chat: chatPart(chat) });
    expect(report).toMatchObject({ target: "person", chat: { name: chat.name } });
    expect(Object.hasOwn(report, "evidence")).toBe(false);
    expect(Object.hasOwn(personReport({ account: "a", reason: "spam", note: "" }), "chat")).toBe(false);
  });
});
