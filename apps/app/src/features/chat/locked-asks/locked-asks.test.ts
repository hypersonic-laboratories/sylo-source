// The two Locked cards: what ends a card by itself, the words on it, and what this device's answer does. The dock's settle() is the one place an answer is made.
import { describe, expect, it, vi } from "vitest";

import type { Answer, LockedWorld } from "../../library/locked/locked-world";
import { settle } from "./settle";
import { type LockedAsk, LockedAskShelf, OPEN_MS, PUT_MS, RECEIPT_MS } from "./shelf";
import { ELSEWHERE_WORDS, lockedAsk } from "./words";

const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
const FOLDER = "dBBBBBBBBBBBBBBBBBBBBB";
const items = [
  { id: FILE, name: "Passport scan.pdf" },
  { id: FOLDER, name: "Taxes" },
];
const noop = () => undefined;
const input = (card: LockedAsk | undefined, canAnswer = true) => {
  if (card === undefined) throw new Error("no card");
  return { card, name: "your Sylo", checkName: "Face ID", canAnswer, onYes: noop, onNotNow: noop };
};

describe("the shelf", () => {
  it("holds one card per request and ends an opening at the command's own wait", () => {
    const shelf = new LockedAskShelf();
    expect(shelf.heard({ kind: "lock_open_request", request: "r1", said: "check my passport" }, 0)).toBe(true);
    expect(shelf.heard({ kind: "lock_open_request", request: "r1" }, 1)).toBe(false);
    expect(shelf.list(OPEN_MS - 1)[0]?.outcome).toBeUndefined();
    expect(shelf.list(OPEN_MS)[0]?.outcome).toBe("expired");
    expect(shelf.answerable("r1", OPEN_MS)).toBe(false);
    expect(shelf.list(OPEN_MS + RECEIPT_MS)).toEqual([]);
  });

  it("ends a move card when every item it names has left the Drive (answered on another device), not before", () => {
    const shelf = new LockedAskShelf();
    shelf.heard({ kind: "lock_put_request", request: "p1", items }, 0);
    expect(shelf.heard({ kind: "file_gone", id: "fSomethingElse00000000" }, 5)).toBe(false);
    expect(shelf.heard({ kind: "file_gone", id: FILE }, 5)).toBe(false);
    expect(shelf.list(6)[0]?.outcome).toBeUndefined();
    expect(shelf.heard({ kind: "folder_gone", id: FOLDER }, 7)).toBe(true);
    expect(shelf.list(8)[0]?.outcome).toBe("elsewhere");
    expect(shelf.answerable("p1", 8)).toBe(false);
  });

  it("leaves a move card this device is answering to its own answer, and times out one nobody answers", () => {
    const shelf = new LockedAskShelf();
    shelf.heard({ kind: "lock_put_request", request: "p2", items: [{ id: FILE, name: "Passport scan.pdf" }] }, 0);
    shelf.answering("p2", true);
    shelf.heard({ kind: "file_gone", id: FILE }, 1);
    expect(shelf.list(2)[0]?.outcome).toBe("answering");
    shelf.settled("p2", "done", 3);
    expect(shelf.list(4)[0]?.outcome).toBe("done");
    shelf.heard({ kind: "lock_put_request", request: "p3", items }, 10);
    expect(shelf.list(10 + PUT_MS).find((card) => card.request === "p3")?.outcome).toBe("expired");
  });

  it("takes one answer per card, and a check that came to nothing leaves it open with the words", () => {
    const shelf = new LockedAskShelf();
    shelf.heard({ kind: "lock_open_request", request: "r2" }, 0);
    expect(shelf.answerable("r2", 1)).toBe(true);
    shelf.answering("r2", true);
    expect(shelf.answerable("r2", 1)).toBe(false);
    shelf.settled("r2", "retry", 2, "Locked stayed closed.");
    expect(shelf.answerable("r2", 3)).toBe(true);
    expect(shelf.list(3)[0]).toMatchObject({ words: "Locked stayed closed." });
  });
});

describe("the words", () => {
  it("says a move card's items are gone, not that another device answered", () => {
    const shelf = new LockedAskShelf();
    shelf.heard({ kind: "lock_put_request", request: "p1", items }, 0);
    shelf.heard({ kind: "file_gone", id: FILE }, 1);
    shelf.heard({ kind: "folder_gone", id: FOLDER }, 1);
    const ask = lockedAsk(input(shelf.list(2)[0]));
    expect(ask.outcome).toBe("elsewhere");
    expect(ask.receipts.elsewhere?.text).toBe("Those items are gone.");
  });

  it("writes the opening card in the app's words with the person's own message quoted", () => {
    const shelf = new LockedAskShelf();
    shelf.heard({ kind: "lock_open_request", request: "r1", said: "check my passport" }, 0);
    const ask = lockedAsk(input(shelf.list(1)[0]));
    expect(ask.title).toBe("Let your Sylo look in Locked?");
    expect(ask.rows).toEqual([{ label: "You said", value: "“check my passport”" }]);
    expect(ask.answers).toMatchObject({ commit: "Open", keeps: "Locked stays closed." });
    expect(ask.outcome).toBeNull();
  });

  it("names the items on the move card, with every name behind Show all when there are many", () => {
    const shelf = new LockedAskShelf();
    shelf.heard({ kind: "lock_put_request", request: "p1", items }, 0);
    const ask = lockedAsk(input(shelf.list(1)[0]));
    expect(ask.title).toBe("Move into Locked?");
    expect(ask.rows[0]).toEqual({ label: "Items", value: "Passport scan.pdf, Taxes" });
    const many = Array.from({ length: 9 }, (_, at) => ({ id: `f${String(at).padEnd(21, "x")}`, name: `File ${at}` }));
    shelf.heard({ kind: "lock_put_request", request: "p2", items: many }, 0);
    const long = lockedAsk(input(shelf.list(1)[1]));
    expect(long.rows[0]?.value).toContain("and 3 more");
    expect(long.detail?.split("\n")).toHaveLength(9);
  });

  it("shows a browser's card to read: no answer on it, and where to answer", () => {
    const shelf = new LockedAskShelf();
    shelf.heard({ kind: "lock_open_request", request: "r1" }, 0);
    const ask = lockedAsk(input(shelf.list(1)[0], false));
    expect(ask.answers).toBeUndefined();
    expect(ask.notNow).toBeUndefined();
    expect(ask.problem).toBe(ELSEWHERE_WORDS);
    expect(ELSEWHERE_WORDS).toBe("Answer on your phone or computer.");
  });

  it("says the server's refusal on the card that it ended", () => {
    const shelf = new LockedAskShelf();
    shelf.heard({ kind: "lock_put_request", request: "p1", items }, 0);
    shelf.answering("p1", true);
    shelf.settled("p1", "refused", 1, "Locked is full. Take something out first.");
    const ask = lockedAsk(input(shelf.list(2)[0]));
    expect(ask.outcome).toBe("refused");
    expect(ask.receipts.refused.text).toBe("Locked is full. Take something out first.");
  });
});

const world = (parts: Partial<LockedWorld>): LockedWorld => parts as LockedWorld;

describe("this device's answer", () => {
  const opening = () => {
    const shelf = new LockedAskShelf();
    shelf.heard({ kind: "lock_open_request", request: "r1" }, Date.now());
    return { shelf, card: shelf.list(Date.now())[0] as LockedAsk };
  };

  it("Open runs the world's check and opening for that request", async () => {
    const { shelf, card } = opening();
    const answerOpen = vi.fn(async (_request: string): Promise<Answer> => ({ ok: true }));
    shelf.answering("r1", true);
    await settle(shelf, card, true, world({ answerOpen }));
    expect(answerOpen).toHaveBeenCalledWith("r1");
    expect(shelf.list(Date.now())[0]?.outcome).toBe("done");
  });

  it("Not now sends the decline and never asks a check", async () => {
    const { shelf, card } = opening();
    const declineOpen = vi.fn();
    const answerOpen = vi.fn();
    shelf.answering("r1", false);
    await settle(shelf, card, false, world({ declineOpen, answerOpen }));
    expect(declineOpen).toHaveBeenCalledWith("r1");
    expect(answerOpen).not.toHaveBeenCalled();
    expect(shelf.list(Date.now())[0]?.outcome).toBe("declined");
  });

  it("a cancelled check leaves the card to try again, and the server's refusal ends it with its words", async () => {
    const { shelf, card } = opening();
    shelf.answering("r1", true);
    await settle(shelf, card, true, world({ answerOpen: async () => ({ ok: false, words: "Locked stayed closed.", retry: true }) }));
    expect(shelf.answerable("r1", Date.now())).toBe(true);
    shelf.answering("r1", true);
    await settle(shelf, card, true, world({ answerOpen: async () => ({ ok: false, words: "Your Sylo is busy. Try again." }) }));
    expect(shelf.list(Date.now())[0]).toMatchObject({ outcome: "refused", words: "Your Sylo is busy. Try again." });
  });

  it("Move runs the world's lock-put move for the card's ids, and a No on a move sends no decline", async () => {
    const shelf = new LockedAskShelf();
    shelf.heard({ kind: "lock_put_request", request: "p1", items }, Date.now());
    shelf.heard({ kind: "lock_put_request", request: "p2", items }, Date.now());
    const [first, second] = shelf.list(Date.now()) as [LockedAsk, LockedAsk];
    const answerPut = vi.fn(async (_ids: readonly string[]): Promise<Answer> => ({ ok: true }));
    shelf.answering("p1", true);
    await settle(shelf, first, true, world({ answerPut }));
    expect(answerPut).toHaveBeenCalledWith([FILE, FOLDER]);
    const declineOpen = vi.fn();
    shelf.answering("p2", false);
    await settle(shelf, second, false, world({ declineOpen }));
    expect(declineOpen).not.toHaveBeenCalled();
  });
});
