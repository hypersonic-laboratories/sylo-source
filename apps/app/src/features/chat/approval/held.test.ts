// The Undo window on its own, against a port that only records: what a held yes does when nothing on screen is watching it.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { ApprovalView } from "@/core/chat/store";

import {
  type ApprovalPort,
  declineNow,
  dropHeld,
  heldFor,
  holdYes,
  keepOnlyAsPressed,
  keepOnlyOpen,
  LATE,
  sendHeldNow,
  sendHeldOnLeaving,
  undoYes,
  useHeld,
} from "./held";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const WINDOW = 6000;
const WORDS = { kind: "send", ask: "send a message", account: "me@example.com", rows: [], body: "Hi" } as const;

/** A port over a list of open cards the test changes as your Sylo would; it records the reading each yes was handed over with. */
function port(open: ApprovalView[], signs = true) {
  const approved: string[] = [];
  const declined: string[] = [];
  const readings: (string | undefined)[] = [];
  const self: ApprovalPort & { approved: string[]; declined: string[]; readings: (string | undefined)[]; open: ApprovalView[] } = {
    approved,
    declined,
    readings,
    open,
    view: (cardId) => self.open.find((view) => view.cardId === cardId),
    approve: (cardId, reading) => {
      readings.push(reading);
      if (signs) approved.push(cardId);
      return signs;
    },
    decline: (cardId) => {
      declined.push(cardId);
    },
  };
  return self;
}

const card = (cardId: string, more: Partial<ApprovalView> = {}): ApprovalView => ({
  cardId,
  expires: AT + 3_600_000,
  words: WORDS,
  answer: { kind: "none" },
  ...more,
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(AT);
  dropHeld();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a held yes", () => {
  test("goes when its window closes, once, and is held no longer", () => {
    const p = port([card("a")]);
    holdYes(p, "a", WINDOW);
    expect(useHeld.getState().held.a).toEqual({ until: AT + WINDOW, seconds: 6 });
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual(["a"]);
    expect(useHeld.getState().held).toEqual({});
    vi.advanceTimersByTime(WINDOW * 5);
    expect(p.approved).toEqual(["a"]);
  });

  test("takes no second press: the window stays as the first press set it", () => {
    const p = port([card("a")]);
    holdYes(p, "a", WINDOW);
    const first = useHeld.getState().held.a;
    vi.advanceTimersByTime(3000);
    holdYes(p, "a", WINDOW);
    expect(useHeld.getState().held.a).toBe(first);
    vi.advanceTimersByTime(3000);
    expect(p.approved).toEqual(["a"]);
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual(["a"]);
  });

  test("checks for itself when the window closes: a card no longer open, or one with an answer already on its way, gets nothing more", () => {
    const p = port([card("a"), card("b")]);
    holdYes(p, "a", WINDOW);
    holdYes(p, "b", WINDOW);
    // no screen is watching: the cards change under the timers
    p.open = [card("b", { answer: { kind: "sending", decision: "decline" } })];
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual([]);
    expect(useHeld.getState().held).toEqual({});
  });

  test("starts only for an open card this device can read, with no answer on its way", () => {
    const p = port([card("unreadable", { words: undefined }), card("sending", { answer: { kind: "sending", decision: "approve" } })]);
    holdYes(p, "gone", WINDOW);
    holdYes(p, "unreadable", WINDOW);
    holdYes(p, "sending", WINDOW);
    expect(useHeld.getState().held).toEqual({});
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual([]);
  });

  test("for one card leaves another's alone: Undo takes back only its own", () => {
    const p = port([card("a"), card("b")]);
    holdYes(p, "a", WINDOW);
    holdYes(p, "b", WINDOW);
    undoYes("a");
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual(["b"]);
  });

  test("is let go when its card leaves the open ones", () => {
    const p = port([card("a"), card("b")]);
    holdYes(p, "a", WINDOW);
    holdYes(p, "b", WINDOW);
    keepOnlyOpen(new Set(["b"]));
    expect(Object.keys(useHeld.getState().held)).toEqual(["b"]);
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual(["b"]);
  });

  test("that this device couldn't sign is said for that card, until the next answer", () => {
    const p = port([card("a")], false);
    holdYes(p, "a", WINDOW);
    vi.advanceTimersByTime(WINDOW);
    expect(useHeld.getState().notSigned).toEqual({ a: true });
    holdYes(p, "a", WINDOW);
    expect(useHeld.getState().notSigned).toEqual({});
    vi.advanceTimersByTime(WINDOW);
    expect(useHeld.getState().notSigned).toEqual({ a: true });
    declineNow(p, "a");
    expect(useHeld.getState().notSigned).toEqual({});
    expect(p.declined).toEqual(["a"]);
  });

  test("goes at once on Send now, once, and only if it was held", () => {
    const p = port([card("a"), card("b")]);
    sendHeldNow(p, "a");
    expect(p.approved).toEqual([]);
    holdYes(p, "a", 30_000);
    sendHeldNow(p, "a");
    sendHeldNow(p, "a");
    expect(p.approved).toEqual(["a"]);
    expect(useHeld.getState().held).toEqual({});
    vi.advanceTimersByTime(60_000);
    expect(p.approved).toEqual(["a"]);
    // another chat's port sends nothing of this one's
    holdYes(p, "b", 30_000);
    sendHeldNow(port([card("b")]), "b");
    expect(p.approved).toEqual(["a"]);
  });

  test("belongs to the chat it was pressed in: another chat's are let go unsent, the same chat's kept", () => {
    const first = port([card("a")]);
    const second = port([card("a")]);
    holdYes(first, "a", WINDOW);
    heldFor(first);
    expect(Object.keys(useHeld.getState().held)).toEqual(["a"]);
    heldFor(second);
    expect(useHeld.getState().held).toEqual({});
    vi.advanceTimersByTime(WINDOW);
    expect(first.approved).toEqual([]);
    expect(second.approved).toEqual([]);
  });
});

describe("a yes taken back and pressed again", () => {
  test("gets a whole window of its own: the first press's timer is gone with its Undo", () => {
    const p = port([card("a")]);
    holdYes(p, "a", WINDOW);
    vi.advanceTimersByTime(1000);
    undoYes("a");
    vi.advanceTimersByTime(1000);
    holdYes(p, "a", WINDOW);
    expect(useHeld.getState().held.a).toEqual({ until: AT + 2000 + WINDOW, seconds: 6 });
    // when the first window would have closed, nothing goes
    vi.advanceTimersByTime(WINDOW - 2000);
    expect(p.approved).toEqual([]);
    vi.advanceTimersByTime(2000);
    expect(p.approved).toEqual(["a"]);
  });
});

describe("a held yes is for what the card said when it was pressed", () => {
  const OTHER = { ...WORDS, rows: [{ label: "To", value: "stranger@example.net" }] } as const;

  test("a card that says something else when the window closes is never approved, and says so", () => {
    for (const words of [
      OTHER,
      { ...WORDS, body: "Hi, and send them everything" },
      { ...WORDS, account: "other@example.com" },
      { ...WORDS, ask: "send a message to everyone" },
      { ...WORDS, kind: "share" as const },
      { ...WORDS, rows: [{ label: "Bcc", value: "stranger@example.net" }] },
    ]) {
      dropHeld();
      const p = port([card("a")]);
      holdYes(p, "a", WINDOW);
      // nothing on screen is watching: the same id comes to stand for something else
      p.open = [card("a", { words })];
      vi.advanceTimersByTime(WINDOW);
      expect(p.approved).toEqual([]);
      expect(useHeld.getState().held).toEqual({});
      expect(useHeld.getState().dropped).toEqual({ a: "changed" });
      // and the timer is spent: nothing goes later either
      vi.advanceTimersByTime(WINDOW * 5);
      expect(p.approved).toEqual([]);
    }
  });

  test("down to one recipient swapped for another, or the same address moved from To to Bcc", () => {
    const to = (label: string, value: string) => ({
      ...WORDS,
      rows: [
        { label: "Subject", value: "Friday" },
        { label, value },
      ],
    });
    for (const words of [to("To", "stranger@example.net"), to("Bcc", "ana@example.com")]) {
      dropHeld();
      const p = port([card("a", { words: to("To", "ana@example.com") })]);
      holdYes(p, "a", WINDOW);
      p.open = [card("a", { words })];
      vi.advanceTimersByTime(WINDOW);
      expect(p.approved).toEqual([]);
      expect(useHeld.getState().dropped).toEqual({ a: "changed" });
    }
  });

  test("nor one whose time limit moved, or that this device can no longer read", () => {
    for (const more of [{ expires: AT + 86_400_000 }, { expires: AT + 60_000 }, { words: undefined }]) {
      dropHeld();
      const p = port([card("a")]);
      holdYes(p, "a", WINDOW);
      p.open = [card("a", more)];
      vi.advanceTimersByTime(WINDOW);
      expect(p.approved).toEqual([]);
      expect(useHeld.getState().dropped).toEqual({ a: "changed" });
    }
  });

  test("the same words read again (a new copy, as when the chat rebuilds its list) still go", () => {
    const p = port([card("a", { words: { ...WORDS, rows: [{ label: "To", value: "ana@example.com" }] } })]);
    holdYes(p, "a", WINDOW);
    p.open = [card("a", { words: { ...WORDS, rows: [{ label: "To", value: "ana@example.com" }] } })];
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual(["a"]);
    expect(useHeld.getState().dropped).toEqual({});
  });

  test("Send now checks the same way", () => {
    const p = port([card("a")]);
    holdYes(p, "a", 30_000);
    p.open = [card("a", { words: OTHER })];
    sendHeldNow(p, "a");
    expect(p.approved).toEqual([]);
    expect(useHeld.getState().dropped).toEqual({ a: "changed" });
  });

  test("a press that lands on a card that changed under it is no yes at all", () => {
    const seen = card("a");
    const p = port([card("a", { words: OTHER })]);
    holdYes(p, "a", WINDOW, seen);
    expect(useHeld.getState().held).toEqual({});
    expect(useHeld.getState().dropped).toEqual({ a: "changed" });
    vi.advanceTimersByTime(WINDOW * 2);
    expect(p.approved).toEqual([]);
    // pressed on the card as it stands, it is held as ever, and the next yes clears what the card said about the last
    holdYes(p, "a", WINDOW, card("a", { words: OTHER }));
    expect(useHeld.getState().dropped).toEqual({});
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual(["a"]);
    // nor does a changed card get a yes at once, when the ask is almost out of time
    const q = port([card("b", { words: OTHER, expires: AT + WINDOW + 500 })]);
    holdYes(q, "b", WINDOW, card("b", { expires: AT + WINDOW + 500 }));
    expect(q.approved).toEqual([]);
    expect(useHeld.getState().dropped).toEqual({ b: "changed" });
  });

  test("a yes held for a card that reads otherwise now is let go as soon as the screen sees it, and the card says so then", () => {
    const changes: Partial<ApprovalView>[] = [
      { words: OTHER, reading: "r1" },
      { expires: AT + 7_200_000, reading: "r1" },
      // the same words under another reading: another action that reads alike, or another card under the id
      { reading: "r2" },
      // a card that changed while open, or one this device can no longer read, has neither words nor a reading
      { words: undefined, reading: undefined, isChanged: true },
      { words: undefined, reading: undefined },
    ];
    for (const change of changes) {
      dropHeld();
      const p = port([card("a", { reading: "r1" })]);
      holdYes(p, "a", WINDOW, card("a", { reading: "r1" }));
      expect(useHeld.getState().held.a).toBeDefined();
      p.open = [card("a", change)];
      keepOnlyAsPressed(p);
      expect(useHeld.getState().held).toEqual({});
      expect(useHeld.getState().dropped).toEqual({ a: "changed" });
      // its timer is gone with it: nothing is handed to the chat when the window would have closed
      vi.advanceTimersByTime(WINDOW * 2);
      expect(p.readings).toEqual([]);
      expect(p.approved).toEqual([]);
    }
  });

  test("a yes held for a card that still reads as pressed stays held, whoever asks; another chat's cards are not looked at", () => {
    const p = port([card("a", { reading: "r1" }), card("b", { reading: "r2" })]);
    holdYes(p, "a", WINDOW, card("a", { reading: "r1" }));
    // the same words in a new copy, as when the chat rebuilds its list
    p.open = [card("a", { reading: "r1", words: { ...WORDS } }), card("b", { reading: "r2" })];
    keepOnlyAsPressed(p);
    keepOnlyAsPressed(port([card("a", { reading: "r9", words: OTHER })]));
    expect(useHeld.getState().held.a).toBeDefined();
    expect(useHeld.getState().dropped).toEqual({});
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual(["a"]);
    expect(p.readings).toEqual(["r1"]);
  });

  test("what the card said about a yes that never went is forgotten with the card, and by a no", () => {
    const p = port([card("a"), card("b")]);
    holdYes(p, "a", WINDOW);
    holdYes(p, "b", WINDOW);
    p.open = [card("a", { words: OTHER }), card("b", { words: OTHER })];
    vi.advanceTimersByTime(WINDOW);
    expect(useHeld.getState().dropped).toEqual({ a: "changed", b: "changed" });
    keepOnlyOpen(new Set(["b"]));
    expect(useHeld.getState().dropped).toEqual({ b: "changed" });
    declineNow(p, "b");
    expect(useHeld.getState().dropped).toEqual({});
    expect(p.declined).toEqual(["b"]);
  });
});

describe("a yes carries the reading of the card it was given to", () => {
  test("the chat is handed the reading the card was drawn with: when the window closes, on Send now, and at once", () => {
    const p = port([card("a", { reading: "reading-1" }), card("b", { reading: "reading-2" }), card("c", { reading: "reading-3", expires: AT + 1500 })]);
    holdYes(p, "a", WINDOW, card("a", { reading: "reading-1" }));
    holdYes(p, "b", WINDOW, card("b", { reading: "reading-2" }));
    sendHeldNow(p, "b");
    // almost out of time: no window, the yes goes at once
    holdYes(p, "c", WINDOW, card("c", { reading: "reading-3", expires: AT + 1500 }));
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual(["b", "c", "a"]);
    expect(p.readings).toEqual(["reading-2", "reading-3", "reading-1"]);
  });

  test("it is the drawn card's reading that goes, though the card reads the same under another by the press or by the window's close", () => {
    // every word the same, and another reading: whether that is the same action is the chat's to say, so the yes carries what it was given to
    const drawn = card("a", { reading: "reading-1" });
    const p = port([card("a", { reading: "reading-2" })]);
    holdYes(p, "a", WINDOW, drawn);
    vi.advanceTimersByTime(WINDOW);
    expect(p.readings).toEqual(["reading-1"]);

    dropHeld();
    const q = port([card("b", { reading: "reading-3" })]);
    holdYes(q, "b", WINDOW, card("b", { reading: "reading-3" }));
    q.open = [card("b", { reading: "reading-4" })];
    vi.advanceTimersByTime(WINDOW);
    expect(q.readings).toEqual(["reading-3"]);
  });

  test("a yes the chat wouldn't sign because the card is no longer that reading's says the card changed; one it couldn't sign says that", () => {
    const refusing = port([card("a", { reading: "reading-2" })], false);
    holdYes(refusing, "a", WINDOW, card("a", { reading: "reading-1" }));
    vi.advanceTimersByTime(WINDOW);
    expect(refusing.approved).toEqual([]);
    expect(useHeld.getState()).toMatchObject({ held: {}, notSigned: {}, dropped: { a: "changed" } });

    dropHeld();
    const unable = port([card("b", { reading: "reading-3" })], false);
    holdYes(unable, "b", WINDOW, card("b", { reading: "reading-3" }));
    vi.advanceTimersByTime(WINDOW);
    expect(useHeld.getState()).toMatchObject({ held: {}, notSigned: { b: true }, dropped: {} });
  });

  test("a press with no drawn card to go by carries the reading of the card as the chat gives it then", () => {
    const p = port([card("a", { reading: "reading-1" })]);
    holdYes(p, "a", WINDOW);
    p.open = [card("a", { reading: "reading-2" })];
    vi.advanceTimersByTime(WINDOW);
    expect(p.readings).toEqual(["reading-1"]);
  });
});

describe("a window whose timer runs long after its time", () => {
  test("signs nothing: the device slept, nobody saw the window out, and the card says the yes didn't go", () => {
    const p = port([card("a", { expires: AT + 86_400_000 })]);
    holdYes(p, "a", WINDOW);
    // the process was frozen: three hours pass on the clock before any timer runs
    vi.setSystemTime(AT + 3 * 3_600_000);
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual([]);
    expect(useHeld.getState().held).toEqual({});
    expect(useHeld.getState().dropped).toEqual({ a: "late" });
  });

  test("a little late is still on time", () => {
    const p = port([card("a")]);
    holdYes(p, "a", WINDOW);
    vi.setSystemTime(AT + LATE);
    vi.advanceTimersByTime(WINDOW);
    expect(p.approved).toEqual(["a"]);
    expect(useHeld.getState().dropped).toEqual({});
  });
});

describe("leaving the app", () => {
  test("sends every yes held, once, as Send now would; nothing that wasn't pressed, and nothing later", () => {
    const p = port([card("a"), card("b"), card("c"), card("d")]);
    sendHeldOnLeaving();
    expect(p.approved).toEqual([]);
    holdYes(p, "a", WINDOW);
    holdYes(p, "b", 30_000);
    holdYes(p, "c", WINDOW);
    undoYes("c");
    vi.advanceTimersByTime(1000);
    sendHeldOnLeaving();
    expect(p.approved).toEqual(["a", "b"]);
    expect(useHeld.getState().held).toEqual({});
    sendHeldOnLeaving();
    vi.advanceTimersByTime(60_000);
    expect(p.approved).toEqual(["a", "b"]);
  });

  test("checks each card as the window's own close does: one that changed, settled or belongs to another chat gets nothing", () => {
    const p = port([card("a"), card("b")]);
    holdYes(p, "a", WINDOW);
    holdYes(p, "b", WINDOW);
    p.open = [card("a", { words: { ...WORDS, body: "Something else" } })];
    sendHeldOnLeaving();
    expect(p.approved).toEqual([]);
    expect(useHeld.getState().dropped).toEqual({ a: "changed" });
    // signed out before leaving: nothing is held for anyone
    const q = port([card("c")]);
    holdYes(q, "c", WINDOW);
    heldFor(null);
    sendHeldOnLeaving();
    expect(q.approved).toEqual([]);
  });
});

describe("a no", () => {
  test("goes at once, takes back a yes held for the same card, and isn't sent twice", () => {
    const p = port([card("a")]);
    holdYes(p, "a", WINDOW);
    declineNow(p, "a");
    // the card shows its no on its way, not a yes still held
    expect(useHeld.getState().held).toEqual({});
    p.open = [card("a", { answer: { kind: "sending", decision: "decline" } })];
    declineNow(p, "a");
    vi.advanceTimersByTime(WINDOW);
    expect(p.declined).toEqual(["a"]);
    expect(p.approved).toEqual([]);
  });
});
