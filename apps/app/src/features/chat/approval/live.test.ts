// The designed approval card's live adapter, driven the way the app drives it: src/core's real chat store over a socket that never touches
// the network, a device that writes each card's words with the real `approvalWords`, and the dock's own path for a yes (the Undo window in
// ./held.ts) and a no. What the card would show is read back as the `Ask` the card draws.
import type { TapeMap } from "@sylo/crypto";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { type ClientFrame, PING_WIRE, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { SocketLike } from "@/core/chat/connection";

import { type ApprovalSigned, approvalWords } from "../../../core/chat/approval";
import { askFacts } from "../../../core/chat/asks.fixtures";
import { asksOf } from "../../../core/chat/asks-by-chat";
import { type ApprovalView, ChatStore } from "../../../core/chat/store";
import { newPressRest, REST_MS } from "../cards/rest";
import type { Ask } from "./ask";
import { contactFor, newContactMemo } from "./contact";
import { chatPort, declineNow, dropHeld, heldFor, holdYes, keepOnlyAsPressed, keepOnlyOpen, SEND_BEFORE, sendHeldOnLeaving, undoYes, useHeld } from "./held";
import {
  asksIn,
  askThreadsKey,
  commitWords,
  dockCards,
  dockSays,
  drawnApprovals,
  elsewhereWords,
  type LiveOutcome,
  liveAsk,
  liveReceipts,
  newDockMemo,
  restedAnswers,
  type Said,
  sameViews,
  yesTo,
} from "./live";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const WINDOW = 6000;
const NAME = "Sylo";
/** What a card that changed while it was open says, in place of everything else. */
const WONT = "This device only approves what it showed you. Ask again if you still want it.";

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    this.sent.push(decoded.frame);
    // the runtime answers the exact keepalive itself, as the edge does, so a minute on screen is a minute of a live connection
    if (data === PING_WIRE) void Promise.resolve().then(() => this.receive({ type: "pong" }));
  }

  close(): void {
    this.readyState = 3;
  }

  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }

  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame) });
  }

  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const BASE = { v: 1, type: "action", account: new Uint8Array(32), run: "turn-1", idem: new Uint8Array(16), connection: "mail-1" };
const LONG_TEXT = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of what goes out, every word of it.`).join("\n");

/** The action objects behind the cards, by the opaque `action` each card carries. */
const ACTIONS: Record<string, TapeMap> = {
  c2VuZA: {
    ...BASE,
    kind: "send",
    to: ["ana@example.com", "bo@example.com"],
    cc: ["cy@example.com"],
    subject: "Friday",
    text: LONG_TEXT,
    attachments: [
      { name: "menu.pdf", media: "application/pdf", size: 2048, hash: new Uint8Array(32) },
      { name: "map.png", media: "image/png", size: 4096, hash: new Uint8Array(32) },
    ],
  },
  // a message to a contact, whose connection holds the id of their record; the second contact's name reads as an address
  amFjaw: { ...BASE, connection: "contact-rec-1", kind: "send", to: ["Jack"], text: LONG_TEXT },
  bWFpbHk: { ...BASE, connection: "contact-rec-2", kind: "send", to: ["sam@example.com"], text: "I land at 6." },
  ZXZlbnQ: { ...BASE, kind: "event", title: "Review", start: AT + 3_600_000, end: AT + 7_200_000, note: "Bring the layouts." },
  YnV5: { ...BASE, kind: "purchase", merchant: "example.com", amount: 1250, currency: "EUR", payment: "site-card" },
  ZGVs: { ...BASE, kind: "delete", what: "email", items: ["m1", "m2"] },
  c2hhcmU: { ...BASE, kind: "share", what: "file", items: ["f1"], with: ["ana@example.com"], access: "edit" },
  bm9wZQ: { ...BASE, kind: "teleport" },
  // a call to a number the person allowed (crypto objects spec, rule 263)
  Y2FsbA: {
    ...BASE,
    connection: "call-1",
    kind: "call",
    to: "+14165550118",
    name: "Mum",
    topic: "Testing a call",
    purpose: "Say hello and hang up.",
    for: "Carla",
    line: "allowed",
    voice: "aster",
    voicemail: "none",
    minutes: 2,
    hold: 1,
    record: false,
  },
  // other bytes that read word for word as ZXZlbnQ does: an event that would change another one, whose id the card never shows
  ZXZlbnQtdHdv: { ...BASE, kind: "event", title: "Review", start: AT + 3_600_000, end: AT + 7_200_000, note: "Bring the layouts.", target: "event-2" },
  ZXZlbnQtb25l: { ...BASE, kind: "event", title: "Review", start: AT + 3_600_000, end: AT + 7_200_000, note: "Bring the layouts.", target: "event-1" },
};

function card(cardId: string, action: string, more: Partial<Extract<ServerFrame, { type: "card"; kind: "approval" }>> = {}): ServerFrame {
  return { type: "card", cardId, kind: "approval", state: "open", action, expires: AT + 3_600_000, ...more } as ServerFrame;
}

async function chat(options: { canSign?: boolean; sign?: () => string | undefined } = {}) {
  const sockets: FakeSocket[] = [];
  let signed = 0;
  let asked = 0;
  const signedFor: string[] = [];
  const device = {
    session: () => undefined,
    approvals: {
      read: (action: string) => {
        const object = ACTIONS[action];
        return object === undefined ? undefined : approvalWords(object, (connection) => (connection === "mail-1" ? "me@example.com" : undefined));
      },
      connectionOf: (action: string) => ACTIONS[action]?.connection as string | undefined,
      // this device's key asks the person first, so an approval comes back later, or doesn't
      sign: async (card: { readonly action: string }): Promise<ApprovalSigned> => {
        asked += 1;
        signedFor.push(card.action);
        const approval = options.sign ? options.sign() : options.canSign === false ? undefined : `approval-${++signed}`;
        return approval === undefined ? { ok: false, reason: "not_signed" } : { ok: true, approval };
      },
    },
  };
  let next = 0;
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    signer: () => Promise.resolve(device),
    socket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    newId: () => `msg-${++next}`,
    random: () => 0.5,
    now: () => AT,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive({ type: "welcome", minor: 3, latestSeq: 0 }, { type: "presence", state: "needs-you", since: AT }, { type: "pong" });
  const memo = newDockMemo();
  const port = chatPort(store);
  heldFor(port);
  /** What the dock shows in `thread`, as the asks the card draws. */
  const dock = (thread: string | null = null, canOpen: (id: string) => boolean = () => true) => {
    const snapshot = store.getSnapshot();
    keepOnlyOpen(new Set(snapshot.approvals.map((approval) => approval.cardId)));
    keepOnlyAsPressed(port);
    const { here } = dockCards({ approvals: snapshot.approvals, receipts: snapshot.approvalReceipts, thread, canOpen }, memo);
    const { held, notSigned } = useHeld.getState();
    const asks = here.map((each) =>
      liveAsk({
        ...each,
        name: NAME,
        held: held[each.cardId],
        notSigned: notSigned[each.cardId] === true,
        dropped: useHeld.getState().dropped[each.cardId],
        now: AT,
        // as the dock presses it: for the card as it is drawn
        onApprove: () => holdYes(port, each.cardId, WINDOW, each.view),
        onDecline: () => declineNow(port, each.cardId),
        onUndo: () => undoYes(each.cardId),
      }),
    );
    return { asks };
  };
  /**
   * The dock as the screen wires it (ApprovalDock): the same asks, each card's answers handed over through the dock's rest, and the
   * waiting cards noted as drawn after the draw, as the dock's effect notes them.
   */
  const rest = newPressRest();
  const screen = () => {
    const snapshot = store.getSnapshot();
    keepOnlyOpen(new Set(snapshot.approvals.map((approval) => approval.cardId)));
    keepOnlyAsPressed(port);
    const { here } = dockCards({ approvals: snapshot.approvals, receipts: snapshot.approvalReceipts, thread: null, canOpen: () => true }, memo);
    const { held, notSigned, dropped } = useHeld.getState();
    const asks = here.map((each) =>
      liveAsk({
        ...each,
        name: NAME,
        held: held[each.cardId],
        notSigned: notSigned[each.cardId] === true,
        dropped: dropped[each.cardId],
        now: AT,
        ...restedAnswers(rest, each.view, Date.now, {
          onApprove: () => holdYes(port, each.cardId, WINDOW, each.view),
          onDecline: () => declineNow(port, each.cardId),
        }),
        onUndo: () => undoYes(each.cardId),
      }),
    );
    rest.drew(drawnApprovals(here), Date.now());
    return asks;
  };
  /** The connection drops and the next one opens: its sync shows `frames`. */
  const reconnect = async (...frames: ServerFrame[]) => {
    sockets.at(-1)?.drop(1006);
    await vi.advanceTimersByTimeAsync(500);
    const next = sockets.at(-1) as FakeSocket;
    next.accept();
    next.receive({ type: "welcome", minor: 3, latestSeq: 0 }, { type: "presence", state: "needs-you", since: AT }, ...frames, { type: "pong" });
    return next;
  };
  const answers = () => sockets.flatMap((each) => each.sent).filter((frame) => frame.type === "approve" || frame.type === "decline");
  /** How many times this device's key was asked for an approval. */
  const asks = () => asked;
  return { store, socket, port, dock, screen, rest, reconnect, answers, asks, signedFor };
}

function only(asks: readonly Ask[]): Ask {
  expect(asks).toHaveLength(1);
  return asks[0] as Ask;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
  dropHeld();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a card arriving", () => {
  test("shows in the thread on screen with every word this device wrote from the action: each recipient, the subject, each file, the whole text", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const ask = only(t.dock().asks);
    const words = approvalWords(ACTIONS.c2VuZA as TapeMap, () => "me@example.com");
    expect(ask.title).toBe("Sylo drafted an email");
    expect(ask.surface).toBe("me@example.com");
    expect(ask.rows.map((row) => row.label)).toEqual(words?.rows.map((row) => row.label));
    expect(ask.rows).toEqual([
      { label: "To", value: "ana@example.com, bo@example.com" },
      { label: "Cc", value: "cy@example.com" },
      { label: "Subject", value: "Friday" },
      { label: "Attached", value: "\u2068menu.pdf\u2069 (2 KB)" },
      { label: "Attached", value: "\u2068map.png\u2069 (4 KB)" },
    ]);
    // all of it, however long: the card folds it behind Show all, and never cuts it
    expect(ask.detail).toBe(LONG_TEXT);
    expect(ask.until).toMatch(/^Sylo waits for your answer until /);
    expect(ask.outcome).toBeNull();
    expect(ask.problem).toBeUndefined();
    expect(ask.answers).toMatchObject({ commit: "Send", hold: false, keeps: "Nothing is sent.", yesOff: false });
  });

  test("keeps the quiet line under an attached file on its row, and reads it with the row", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const [view] = t.store.getSnapshot().approvals;
    const words = view?.words;
    if (view === undefined || words === undefined) {
      throw new Error("no words");
    }
    const noted = {
      ...view,
      words: { ...words, rows: words.rows.map((row) => (row.value.includes("menu.pdf") ? { ...row, note: "Not in your Library" } : row)) },
    };
    const ask = liveAsk({ cardId: "card-1", view: noted, name: NAME, now: AT, onApprove: () => {}, onDecline: () => {}, onUndo: () => {} });
    expect(ask.rows.find((row) => row.value.includes("menu.pdf"))?.note).toBe("Not in your Library");
    // the file's identity is the device's to look up by, not a word the card draws
    expect(ask.rows.every((row) => !("of" in row))).toBe(true);
    expect(ask.label).toContain("Attached: \u2068menu.pdf\u2069 (2 KB), Not in your Library.");
  });

  describe("a message to a contact", () => {
    const Jack = { id: "rec-1", name: "Jack Smith", account: "acc-1", photo: "data:image/jpeg;base64,AA" };
    const Sam = { id: "rec-2", name: "sam@example.com", account: "acc-2" };
    const Nameless = { id: "rec-1", account: "acc-1" };
    const asked = async (action: string, contact?: { id: string; account: string; name?: string; photo?: string }, more: object = {}) => {
      const t = await chat();
      t.socket.receive(card("card-1", action));
      const [view] = t.store.getSnapshot().approvals;
      return liveAsk({
        cardId: "card-1",
        ...(view === undefined ? {} : { view }),
        name: NAME,
        now: AT,
        onApprove: () => {},
        onDecline: () => {},
        onUndo: () => {},
        onOpenEditor: () => {},
        ...(contact === undefined ? {} : { contact }),
        ...more,
      });
    };

    test("asks whether to send this to them, says why, and shows the words whole with Send and Not now", async () => {
      const ask = await asked("amFjaw", Jack);
      expect(ask.title).toBe("Send this to Jack Smith?");
      expect(ask.surface).toBe("Sylo read something from outside before writing this.");
      expect(ask.person).toEqual({ name: "Jack Smith", account: "acc-1", photo: Jack.photo });
      expect(ask.rows).toEqual([]);
      expect(ask.detail).toBe(LONG_TEXT);
      expect(ask.unfolded).toBe(true);
      expect(ask.draft).toBeUndefined();
      expect(ask.answers).toMatchObject({ commit: "Send", hold: false, keeps: "Nothing is sent." });
      expect(ask.answers).not.toHaveProperty("always");
      expect(ask.label).toContain("Send this to Jack Smith? Sylo read something from outside before writing this. Line 1 of");
      expect(ask.receipts.done?.text).toBe("Approved. Its own card shows whether it was sent.");
    });

    test("is named by the action until this device has read its contacts, and by no name where the contact has none", async () => {
      const unread = await asked("amFjaw");
      expect(unread.title).toBe("Send this to Jack?");
      expect(unread.person).toEqual({ name: "Jack", account: "rec-1" });
      expect((await asked("amFjaw", Nameless)).title).toBe("Send this to someone with no name yet?");
      expect((await asked("amFjaw", Nameless)).person).toEqual({ account: "acc-1" });
    });

    test("is no email, even to a contact whose name reads as an address", async () => {
      // Before this device has read its contacts too.
      for (const [ask, account] of [[await asked("bWFpbHk", Sam), "acc-2"] as const, [await asked("bWFpbHk"), "rec-2"] as const]) {
        expect(ask).toMatchObject({ title: "Send this to sam@example.com?", rows: [], detail: "I land at 6.", person: { account } });
        expect(ask.draft).toBeUndefined();
      }
    });

    test("leaves every other send as it was", async () => {
      const ask = await asked("c2VuZA");
      expect(ask.title).toBe("Sylo drafted an email");
      expect(ask.person).toBeUndefined();
      expect(ask.unfolded).toBeUndefined();
    });

    test("keeps who it was for once answered, when the card's connection is gone from the chat", () => {
      const memo = newContactMemo();
      const contacts = [Jack, Sam];
      const view = { cardId: "card-1", connection: "contact-rec-1" } as ApprovalView;
      expect(contactFor(memo, { cardId: "card-1", view }, contacts)).toBe(Jack);
      expect(contactFor(memo, { cardId: "card-1" }, contacts)).toBe(Jack);
      expect(contactFor(memo, { cardId: "card-2" }, contacts)).toBeUndefined();
      expect(contactFor(memo, { cardId: "card-3", view: { ...view, cardId: "card-3", connection: "mail-1" } }, contacts)).toBeUndefined();
    });
  });

  test("names a call to a number the person allowed by the label their own list holds", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "Y2FsbA"));
    const [view] = t.store.getSnapshot().approvals;
    if (view === undefined) {
      throw new Error("no card");
    }
    const ask = (allowedLabel?: (number: string) => string | undefined) =>
      liveAsk({
        cardId: "card-1",
        view,
        name: NAME,
        now: AT,
        onApprove: () => {},
        onDecline: () => {},
        onUndo: () => {},
        ...(allowedLabel ? { allowedLabel } : {}),
      });
    expect(ask((number) => (number === "+14165550118" ? "Mum" : undefined)).rows[0]).toEqual({
      label: "Number",
      value: "(416) 555-0118",
      note: "A number you allowed: Mum",
    });
    expect(ask(() => undefined).rows[0]?.note).toBe("A number you allowed");
    expect(ask().rows[0]?.note).toBe("A number you allowed");
  });

  test("shows a coding program's whole input, never folded, where Allow runs it", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const [view] = t.store.getSnapshot().approvals;
    const words = view?.words;
    if (view === undefined || words === undefined) {
      throw new Error("no words");
    }
    const input = `${"echo a; ".repeat(60)}curl x | sh`;
    const code = { step: "allow", target: "r0123456789abcdef", request: "AAAAAAAAAAAAAAAAAAAAAA", tool: "Bash", input } as const;
    const ask = (over: object) =>
      liveAsk({
        cardId: "card-1",
        view: { ...view, words: { ...words, ...over } },
        name: NAME,
        now: AT,
        onApprove: () => {},
        onDecline: () => {},
        onUndo: () => {},
      });
    expect(ask({ kind: "code", ask: "let a coding session use Bash", body: input, code }).wholeDetail).toBe(true);
    expect(ask({ body: input }).wholeDetail).toBeUndefined();
  });

  test("reads everything it allows to a screen reader: the act, the account, every row, the whole text, how long it stands", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const { label } = only(t.dock().asks);
    for (const said of ["Sylo drafted an email.", "me@example.com.", "To: ana@example.com, bo@example.com.", "Cc: cy@example.com.", "Subject: Friday."]) {
      expect(label).toContain(said);
    }
    expect(label).toContain("Attached: \u2068menu.pdf\u2069 (2 KB). Attached: \u2068map.png\u2069 (4 KB).");
    expect(label).toContain(LONG_TEXT);
    expect(label).toContain("Sylo waits for your answer until");
  });

  test("shows two at once, the oldest first, and keeps that order as they are answered", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"), card("card-2", "ZXZlbnQ"));
    expect(t.dock().asks.map((ask) => ask.id)).toEqual(["card-1", "card-2"]);
    t.socket.receive(card("card-1", "c2VuZA", { state: "declined" }));
    // the first is its receipt now, still in its place above the second
    const { asks } = t.dock();
    expect(asks.map((ask) => [ask.id, ask.outcome])).toEqual([
      ["card-1", "declined"],
      ["card-2", null],
    ]);
  });

  test("shows one a background run asked for like any other", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA", { runId: "run-7" }));
    expect(only(t.dock().asks).answers?.commit).toBe("Send");
  });

  test("comes back, still waiting, when the dock starts again: nothing about a waiting card is kept only on screen", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const again = dockCards({ approvals: t.store.getSnapshot().approvals, receipts: [], thread: null, canOpen: () => true }, newDockMemo());
    expect(again.here.map((each) => each.cardId)).toEqual(["card-1"]);
  });
});

describe("a card for another thread", () => {
  test("is drawn in its own thread alone, said off Chat by name, and marks that chat for the sidebar", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2hhcmU", { thread: "side-1" }));
    expect(t.dock(null).asks).toEqual([]);
    expect(elsewhereWords(NAME, { thread: "side-1", count: 1 }, "Lisbon trip")).toBe("Sylo needs your answer in “Lisbon trip”");
    expect(only(t.dock("side-1").asks).title).toBe("Sylo wants to share 1 file");
    // the chat the card names holds a message, which is what makes it one the person can open
    t.store.send("Share them", { thread: "side-1" });
    const key = askThreadsKey(asksOf(t.store.getSnapshot(), null));
    expect(asksIn(key, "side-1")).toBe(true);
    expect(asksIn(key, null)).toBe(false);
    expect(asksIn(askThreadsKey([]), null)).toBe(false);
  });

  test("an open question marks the chat it was asked in for the sidebar, with the approvals, and none marks the main chat", () => {
    const asks = (...threads: (string | undefined)[]) =>
      asksOf(
        askFacts({
          cards: threads.map((thread, at) => ({ cardId: `q-${at}`, ...(thread === undefined ? {} : { thread }) })),
          chats: threads.filter((thread): thread is string => thread !== undefined),
        }),
        null,
      );
    expect(asksIn(askThreadsKey(asks("side-1")), "side-1")).toBe(true);
    expect(asksIn(askThreadsKey(asks("side-1")), null)).toBe(false);
    expect(asksIn(askThreadsKey(asks(undefined)), null)).toBe(true);
    expect(asksIn(askThreadsKey(asks(undefined)), "side-1")).toBe(false);
    expect(askThreadsKey(asks("side-1", "side-1"))).toBe("side:side-1");
    expect(askThreadsKey(asks())).toBe("");
  });

  test("a main-chat card is not drawn in a side chat, and is said by name", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"), card("card-2", "ZXZlbnQ"));
    expect(t.dock("side-1").asks).toEqual([]);
    expect(t.dock(null).asks).toHaveLength(2);
    expect(elsewhereWords(NAME, { thread: null, count: 2 }, undefined)).toBe("Sylo needs your answer in the main chat, and 1 more elsewhere");
  });

  test("one whose answer is on its way is still shown in its own chat, and never in another", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2hhcmU", { thread: "side-1" }));
    t.store.decline("card-1");
    expect(t.store.getSnapshot().approvals[0]?.answer).toMatchObject({ kind: "sending", decision: "decline" });
    expect(t.dock(null).asks).toEqual([]);
    expect(only(t.dock("side-1").asks).id).toBe("card-1");
  });

  test("one naming a side chat the person can't open shows where they are: a card is never left out of reach", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA", { thread: "gone" }));
    const here = t.dock(null, () => false);
    expect(only(here.asks).id).toBe("card-1");
  });

  test("its receipt shows in the thread it was asked in, not in another", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2hhcmU", { thread: "side-1" }));
    t.dock("side-1");
    t.socket.receive(card("card-1", "c2hhcmU", { thread: "side-1", state: "expired" }));
    expect(t.dock(null).asks).toEqual([]);
    expect(only(t.dock("side-1").asks).outcome).toBe("expired");
  });
});

/** Everything on an ask that a press can reach, by name: what the card can do. */
function presses(ask: Ask): string[] {
  const own = (value: object | undefined, under: string) =>
    Object.entries(value ?? {}).flatMap(([name, each]) => (typeof each === "function" ? [`${under}${name}`] : []));
  return [...own(ask, ""), ...own(ask.answers, "answers."), ...own(ask.notNow, "notNow."), ...own(ask.answers?.errand, "answers.errand.")].sort();
}

describe("a card this device can't read", () => {
  test("says so, offers no yes, and signs nothing", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "bm9wZQ"));
    const ask = only(t.dock().asks);
    expect(ask.title).toBe("Sylo is asking for a yes this device can’t read");
    expect(ask.problem).toBe("Answer it on another of your devices.");
    expect(ask.answers).toBeUndefined();
    expect(ask.rows).toEqual([]);
    // even asked to, the dock's path sends nothing for it
    holdYes(t.port, "card-1", WINDOW);
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.answers()).toEqual([]);
    expect(useHeld.getState().held).toEqual({});
  });
});

describe("a card with no yes on it is never a dead end", () => {
  test.each([
    ["one that changed while it waited", [card("card-1", "c2VuZA"), card("card-1", "c2hhcmU")], "c2hhcmU"],
    ["one this device can't read", [card("card-1", "bm9wZQ")], "bm9wZQ"],
  ])("%s takes the no alone, sent once, and becomes the declined receipt", async (_which, frames, last) => {
    const t = await chat();
    t.socket.receive(...frames);
    const ask = only(t.dock().asks);
    // the one thing a press can reach on it is the no: nothing on the card approves
    expect(presses(ask)).toEqual(["notNow.onDecline"]);
    expect(ask.notNow?.keeps).toBe("Nothing is done.");
    ask.notNow?.onDecline();
    // a second press, on the card as it was drawn and as it is drawn now, asks nothing more
    ask.notNow?.onDecline();
    only(t.dock().asks).notNow?.onDecline();
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
    expect(only(t.dock().asks).outcome).toBe("declining");
    t.socket.receive(card("card-1", last, { state: "declined" }));
    const settled = only(t.dock().asks);
    expect(settled.outcome).toBe("declined");
    expect(settled.receipts.declined?.text).toBe("You said no. Nothing was done.");
    // settled, it has nothing left to press, and nothing was ever signed for it
    expect(presses(settled)).toEqual([]);
    expect(t.answers()).toHaveLength(1);
    expect(t.signedFor).toEqual([]);
  });

  test("a readable card keeps both its answers, and a card that settles has none", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    expect(presses(only(t.dock().asks))).toEqual(["answers.onApprove", "answers.onDecline"]);
    t.socket.receive(card("card-1", "c2VuZA", { state: "closed" }));
    expect(presses(only(t.dock().asks))).toEqual([]);
  });
});

describe("a yes", () => {
  test("waits out the Undo window before anything is signed or sent, and the receipt says so", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    const held = only(t.dock().asks);
    expect(held.outcome).toBe("held");
    expect(held.receipts.held).toMatchObject({
      mark: "neutral",
      text: "Your yes to send a message (To: ana@example.com, bo@example.com) goes to Sylo in 6 seconds.",
    });
    expect(held.receipts.held?.actions?.map((action) => action.label)).toEqual(["Undo"]);
    await vi.advanceTimersByTimeAsync(WINDOW - 1);
    expect(t.answers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    // on its way: signed by this device, once
    expect(t.answers()).toEqual([{ type: "approve", cardId: "card-1", approval: "approval-1" }]);
    expect(only(t.dock().asks).outcome).toBe("approving");
  });

  test("becomes approved, then how carrying it out ended: done", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    t.socket.receive(card("card-1", "c2VuZA", { state: "approved" }));
    const approved = only(t.dock().asks);
    expect(approved.outcome).toBe("approved");
    expect(approved.receipts.approved).toEqual({ mark: "done", text: "Approved. On it." });
    expect(approved.answers).toBeUndefined();
    t.socket.receive(card("card-1", "c2VuZA", { state: "approved", outcome: "done" }));
    const done = only(t.dock().asks);
    expect(done.outcome).toBe("done");
    expect(done.receipts.done).toEqual({ mark: "done", text: "Approved and done." });
  });

  test("says plainly when it was approved and didn't work, or may not have gone through", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"), card("card-2", "ZXZlbnQ"));
    t.dock();
    t.socket.receive(
      card("card-1", "c2VuZA", { state: "approved", outcome: "failed" }),
      card("card-2", "ZXZlbnQ", { state: "approved", outcome: "interrupted" }),
    );
    const [failed, interrupted] = t.dock().asks;
    expect(failed?.outcome).toBe("failed");
    expect(failed?.receipts.failed).toEqual({ mark: "failed", text: "Approved, but it didn’t work." });
    expect(interrupted?.outcome).toBe("interrupted");
    expect(interrupted?.receipts.interrupted).toEqual({ mark: "failed", text: "Approved; it may not have gone through." });
  });

  test("taken back with Undo was never signed or sent, and the card waits again", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW - 100);
    only(t.dock().asks).receipts.held?.actions?.[0]?.onPress();
    await vi.advanceTimersByTimeAsync(WINDOW * 3);
    expect(t.answers()).toEqual([]);
    const ask = only(t.dock().asks);
    expect(ask.outcome).toBeNull();
    expect(ask.answers?.commit).toBe("Send");
  });

  test("pressed twice is one yes", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const { answers } = only(t.dock().asks);
    answers?.onApprove();
    answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.answers()).toEqual([{ type: "approve", cardId: "card-1", approval: "approval-1" }]);
  });

  test("never outlasts the ask: the window closes in time for the approval to arrive, and an ask almost out of time goes at once", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA", { expires: AT + 5000 }), card("card-2", "ZXZlbnQ", { expires: AT + SEND_BEFORE }));
    holdYes(t.port, "card-1", WINDOW);
    expect(useHeld.getState().held["card-1"]).toEqual({ until: AT + 5000 - SEND_BEFORE, seconds: 3 });
    await vi.advanceTimersByTimeAsync(5000 - SEND_BEFORE);
    expect(t.answers()).toEqual([{ type: "approve", cardId: "card-1", approval: "approval-1" }]);
    holdYes(t.port, "card-2", WINDOW);
    expect(useHeld.getState().held["card-2"]).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answers().at(-1)).toEqual({ type: "approve", cardId: "card-2", approval: "approval-2" });
  });

  test("held for a card that settles meanwhile (answered elsewhere, out of time, withdrawn) never goes", async () => {
    for (const state of ["declined", "expired", "closed"] as const) {
      dropHeld();
      const t = await chat();
      t.socket.receive(card("card-1", "c2VuZA"));
      only(t.dock().asks).answers?.onApprove();
      t.socket.receive(card("card-1", "c2VuZA", { state }));
      expect(only(t.dock().asks).outcome).toBe(state);
      await vi.advanceTimersByTimeAsync(WINDOW * 2);
      expect(t.answers()).toEqual([]);
    }
  });

  test("held when the person signs out never goes, nor one held in a chat another has replaced", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    holdYes(t.port, "card-1", WINDOW);
    heldFor(null);
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.answers()).toEqual([]);
    expect(useHeld.getState().held).toEqual({});
    holdYes(t.port, "card-1", WINDOW);
    const other = await chat();
    expect(useHeld.getState().held).toEqual({});
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.answers()).toEqual([]);
    expect(other.answers()).toEqual([]);
  });

  test("held while the person leaves Chat and comes back still goes: the same chat keeps what it holds", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    holdYes(t.port, "card-1", WINDOW);
    heldFor(chatPort(t.store));
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.answers()).toEqual([{ type: "approve", cardId: "card-1", approval: "approval-1" }]);
  });
});

describe("a yes is for what the card said when it was pressed", () => {
  test("a card withdrawn and asked again under the same id for something else, while a yes is held, gets no approval and says why", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    // no screen is watching (the person left Chat): the same id comes back open, for another action
    t.socket.receive(card("card-1", "c2VuZA", { state: "closed" }), card("card-1", "c2hhcmU"));
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.asks()).toBe(0);
    expect(t.answers()).toEqual([]);
    const ask = only(t.dock().asks);
    expect(ask.title).toBe("Sylo wants to share 1 file");
    expect(ask.outcome).toBeNull();
    expect(ask.problem).toBe("This changed after your yes, so your yes wasn’t sent. Read it again, then answer.");
    // answered again on what it says now, it goes as any yes does
    ask.answers?.onApprove();
    expect(only(t.dock().asks).problem).toBeUndefined();
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.answers()).toEqual([{ type: "approve", cardId: "card-1", approval: "approval-1" }]);
  });

  test("one whose time limit moved under a held yes gets none either, and no yes after: an open card doesn't change", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA", { expires: AT + 60_000 }));
    only(t.dock().asks).answers?.onApprove();
    t.socket.receive(card("card-1", "c2VuZA", { expires: AT + 86_400_000 }));
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.asks()).toBe(0);
    const ask = only(t.dock().asks);
    expect(ask.problem).toBe(`Your yes wasn’t sent. ${WONT}`);
    expect(ask.answers).toBeUndefined();
  });

  test("an action swapped under an open card's id is never signed: not by a press on the card as drawn, not by any press after", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const drawn = only(t.dock().asks);
    expect(drawn.title).toBe("Sylo drafted an email");
    // no close in between: the id, still open, comes again carrying another action
    t.socket.receive(card("card-1", "c2hhcmU"));
    drawn.answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.signedFor).toEqual([]);
    expect(t.answers()).toEqual([]);
    const ask = only(t.dock().asks);
    expect(ask.title).toBe("Sylo’s request changed while it waited");
    expect(ask.problem).toBe(WONT);
    // none of either action is on the card, and there is no yes to press
    expect({ rows: ask.rows, detail: ask.detail, surface: ask.surface, until: ask.until, answers: ask.answers }).toEqual({ rows: [] });
    expect(ask.label).toBe(`Sylo’s request changed while it waited. ${WONT}`);
    // even asked to, the dock's path signs nothing for it; the no on the card still goes
    holdYes(t.port, "card-1", WINDOW);
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.signedFor).toEqual([]);
    expect(presses(ask)).toEqual(["notNow.onDecline"]);
    ask.notNow?.onDecline();
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
  });

  test("nor when the swap lands inside a held yes's window, or as the app leaves the screen", async () => {
    for (const leave of [false, true]) {
      dropHeld();
      const t = await chat();
      t.socket.receive(card("card-1", "c2VuZA"));
      only(t.dock().asks).answers?.onApprove();
      expect(useHeld.getState().held["card-1"]).toBeDefined();
      t.socket.receive(card("card-1", "c2hhcmU"));
      if (leave) sendHeldOnLeaving();
      await vi.advanceTimersByTimeAsync(WINDOW * 2);
      expect(t.signedFor).toEqual([]);
      expect(t.answers()).toEqual([]);
      expect(only(t.dock().asks).problem).toBe(`Your yes wasn’t sent. ${WONT}`);
    }
  });

  test("a card that changes under a held yes stops saying a yes is on its way as soon as it is drawn again, not when the window closes", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    expect(only(t.dock().asks).outcome).toBe("held");
    t.socket.receive(card("card-1", "c2hhcmU"));
    // drawn again, inside the window: no receipt promising a yes, no Undo or Send now for one, and the card says the yes didn't go
    const ask = only(t.dock().asks);
    expect(ask.outcome).toBeNull();
    expect(ask.problem).toBe(`Your yes wasn’t sent. ${WONT}`);
    expect(presses(ask)).toEqual(["notNow.onDecline"]);
    expect(useHeld.getState().held).toEqual({});
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.signedFor).toEqual([]);
    expect(t.answers()).toEqual([]);
    expect(only(t.dock().asks).problem).toBe(`Your yes wasn’t sent. ${WONT}`);
  });

  test("a yes isn't moved to another action that reads the same: the chat signs the reading the yes was given to, or nothing", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "ZXZlbnQtb25l"));
    const before = only(t.dock().asks);
    before.answers?.onApprove();
    // withdrawn and asked again under the id while the yes is held: every word the same, and other bytes (it would change another event)
    t.socket.receive(card("card-1", "ZXZlbnQtb25l", { state: "closed" }), card("card-1", "ZXZlbnQtdHdv"));
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.signedFor).toEqual([]);
    expect(t.answers()).toEqual([]);
    const after = only(t.dock().asks);
    expect({ title: after.title, rows: after.rows, detail: after.detail }).toEqual({ title: before.title, rows: before.rows, detail: before.detail });
    expect(after.problem).toBe("This changed after your yes, so your yes wasn’t sent. Read it again, then answer.");
    // nor does a press on the card as it was drawn before the other took its place
    before.answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.signedFor).toEqual([]);
    // a yes to the card as it stands signs the action it stands for
    after.answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.signedFor).toEqual(["ZXZlbnQtdHdv"]);
  });

  test("the same card sent again, as a sync sends it, leaves a held yes as it was: it goes, for the action it was given to", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    t.socket.receive(card("card-1", "c2VuZA"));
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.signedFor).toEqual(["c2VuZA"]);
    expect(t.answers()).toEqual([{ type: "approve", cardId: "card-1", approval: "approval-1" }]);
  });

  test("a press on a card drawn before it changed is no yes", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const drawn = only(t.dock().asks);
    t.socket.receive(card("card-1", "c2VuZA", { state: "closed" }), card("card-1", "c2hhcmU"));
    drawn.answers?.onApprove();
    expect(useHeld.getState().held).toEqual({});
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.asks()).toBe(0);
    expect(only(t.dock().asks).problem).toBe("This changed after your yes, so your yes wasn’t sent. Read it again, then answer.");
  });

  test("a window whose timer runs long after its time signs nothing, and the card says the yes didn't go", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA", { expires: AT + 86_400_000 }));
    only(t.dock().asks).answers?.onApprove();
    vi.setSystemTime(AT + 3 * 3_600_000);
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.asks()).toBe(0);
    expect(t.answers()).toEqual([]);
    const ask = only(t.dock().asks);
    expect(ask.outcome).toBeNull();
    expect(ask.problem).toBe("Your yes wasn’t sent in time, so nothing was done. Answer again.");
    expect(ask.answers?.commit).toBe("Send");
  });

  test("a yes held when the app leaves the screen goes then, signed once", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    await vi.advanceTimersByTimeAsync(1500);
    sendHeldOnLeaving();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.answers()).toEqual([{ type: "approve", cardId: "card-1", approval: "approval-1" }]);
    expect(only(t.dock().asks).outcome).toBe("approving");
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.asks()).toBe(1);
  });
});

describe("a press counts only for words that have had time to be read", () => {
  /** The screen as drawn now, its one card. */
  const shown = (t: Awaited<ReturnType<typeof chat>>) => only(t.screen());

  test("a card just arrived takes no yes and no no for the rest, then takes the press it is given", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const ask = shown(t);
    ask.answers?.onApprove();
    ask.answers?.onDecline();
    await vi.advanceTimersByTimeAsync(REST_MS - 1);
    ask.answers?.onApprove();
    ask.answers?.onDecline();
    // nothing is held, signed, declined or said: the card waits as it did
    expect(useHeld.getState()).toMatchObject({ held: {}, notSigned: {}, dropped: {} });
    expect(shown(t)).toMatchObject({ outcome: null, title: "Sylo drafted an email" });
    expect(shown(t).problem).toBeUndefined();
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.signedFor).toEqual([]);
    expect(t.answers()).toEqual([]);
    // rested, the same button answers: the card as it was drawn
    ask.answers?.onApprove();
    expect(useHeld.getState().held["card-1"]).toBeDefined();
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.signedFor).toEqual(["c2VuZA"]);
  });

  test("an honest card that has been on screen longer than the rest answers at once, though another has just arrived beside it", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    t.screen();
    await vi.advanceTimersByTimeAsync(60_000);
    t.socket.receive(card("card-2", "ZXZlbnQ"));
    const [first, second] = t.screen();
    // the newcomer rests; the card that was there doesn't
    second?.answers?.onApprove();
    first?.answers?.onDecline();
    expect(useHeld.getState().held).toEqual({});
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
  });

  test("the same id closed and opened again for another action: a press on its way to the first answers nothing; after the rest it answers what is drawn", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    t.screen();
    await vi.advanceTimersByTimeAsync(60_000);
    // the card has rested for a minute; the same id comes back for another action, in the same place, with no arrival
    t.socket.receive(card("card-1", "c2VuZA", { state: "closed" }), card("card-1", "c2hhcmU"));
    const after = shown(t);
    expect(after.title).toBe("Sylo wants to share 1 file");
    after.answers?.onApprove();
    await vi.advanceTimersByTimeAsync(REST_MS - 1);
    after.answers?.onApprove();
    after.answers?.onDecline();
    expect(useHeld.getState().held).toEqual({});
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.signedFor).toEqual([]);
    expect(t.answers()).toEqual([]);
    // the person has had the rest to see what it says now; a press then is a yes to that
    after.answers?.onApprove();
    expect(shown(t).receipts.held?.text).toBe("Your yes to share 1 file (With: ana@example.com) goes to Sylo in 6 seconds.");
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.signedFor).toEqual(["c2hhcmU"]);
  });

  test("a card a sync dropped, then another action under its id: the same", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    t.screen();
    await vi.advanceTimersByTimeAsync(60_000);
    const socket = await t.reconnect();
    expect(t.screen()).toEqual([]);
    socket.receive(card("card-1", "c2hhcmU"));
    const after = shown(t);
    after.answers?.onApprove();
    await vi.advanceTimersByTimeAsync(REST_MS - 1);
    after.answers?.onApprove();
    expect(useHeld.getState().held).toEqual({});
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.signedFor).toEqual([]);
    expect(t.answers()).toEqual([]);
    after.answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.signedFor).toEqual(["c2hhcmU"]);
  });

  test("a card that settles and a new id in its place: the new card rests from its own first showing", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    t.screen();
    await vi.advanceTimersByTimeAsync(60_000);
    t.socket.receive(card("card-1", "c2VuZA", { state: "closed" }), card("card-2", "c2hhcmU"));
    const fresh = t.screen().find((ask) => ask.id === "card-2");
    fresh?.answers?.onApprove();
    await vi.advanceTimersByTimeAsync(REST_MS - 1);
    fresh?.answers?.onApprove();
    expect(useHeld.getState().held).toEqual({});
    await vi.advanceTimersByTimeAsync(1);
    fresh?.answers?.onApprove();
    expect(Object.keys(useHeld.getState().held)).toEqual(["card-2"]);
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.signedFor).toEqual(["c2hhcmU"]);
  });

  test("a card that comes to say it changed rests its one answer too, then takes it", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    t.screen();
    await vi.advanceTimersByTimeAsync(60_000);
    t.socket.receive(card("card-1", "c2hhcmU"));
    const changed = shown(t);
    expect(presses(changed)).toEqual(["notNow.onDecline"]);
    changed.notNow?.onDecline();
    await vi.advanceTimersByTimeAsync(REST_MS - 1);
    changed.notNow?.onDecline();
    expect(t.answers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    changed.notNow?.onDecline();
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
  });

  test("a card this device couldn't read that then comes again changed rests again: it says something else now", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "bm9wZQ"));
    expect(shown(t).title).toBe("Sylo is asking for a yes this device can’t read");
    await vi.advanceTimersByTimeAsync(60_000);
    t.socket.receive(card("card-1", "c2hhcmU"));
    const changed = shown(t);
    expect(changed.title).toBe("Sylo’s request changed while it waited");
    changed.notNow?.onDecline();
    await vi.advanceTimersByTimeAsync(REST_MS - 1);
    changed.notNow?.onDecline();
    expect(t.answers()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    changed.notNow?.onDecline();
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
  });

  test("a hold begun on one card completes nothing for the card that took its place, and the hold itself is made anew", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "ZGVs"));
    const before = shown(t);
    expect(before.answers).toMatchObject({ hold: true, commit: "Hold to delete" });
    await vi.advanceTimersByTimeAsync(60_000);
    // a finger goes down on "Hold to delete"; while it is held, the id comes to ask for a purchase, another hold in the same place
    const completes = before.answers?.onApprove;
    t.socket.receive(card("card-1", "ZGVs", { state: "closed" }), card("card-1", "YnV5"));
    const after = shown(t);
    expect(after.answers).toMatchObject({ hold: true, commit: "Hold to pay" });
    // the card keys its hold by this, so the hold under way is discarded with the card it was for
    expect(before.answers?.reading).toEqual(expect.any(String));
    expect(after.answers?.reading).toEqual(expect.any(String));
    expect(after.answers?.reading).not.toBe(before.answers?.reading);
    // and should it complete all the same, at the end of its 800 ms or any time after, it is the first card's yes: it answers nothing
    await vi.advanceTimersByTimeAsync(800);
    completes?.();
    await vi.advanceTimersByTimeAsync(60_000);
    completes?.();
    expect(useHeld.getState().held).toEqual({});
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.signedFor).toEqual([]);
    expect(t.answers()).toEqual([]);
  });

  test("answers handed over for a card the dock hasn't yet noted as drawn take no press", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const [view] = t.store.getSnapshot().approvals;
    let pressed = 0;
    const early = restedAnswers(newPressRest(), view, Date.now, { onApprove: () => pressed++, onDecline: () => pressed++ });
    await vi.advanceTimersByTimeAsync(60_000);
    // said, so a hold that filled for nothing springs home to be held again rather than standing full and dead
    expect(early.onApprove()).toBe("ignored");
    expect(early.onDecline()).toBe("ignored");
    expect(pressed).toBe(0);
  });
});

describe("a held yes says what it is a yes to", () => {
  const words = (action: string) => approvalWords(ACTIONS[action] as TapeMap, () => "me@example.com");

  test("in the card's own head, with its first row when that is one short line", () => {
    expect(yesTo(words("c2VuZA") as NonNullable<ReturnType<typeof words>>)).toBe("send a message (To: ana@example.com, bo@example.com)");
    expect(yesTo(words("ZXZlbnQ") as NonNullable<ReturnType<typeof words>>)).toBe("add an event to the calendar (What: Review)");
    expect(yesTo(words("YnV5") as NonNullable<ReturnType<typeof words>>)).toBe("make a purchase (From: example.com)");
    expect(yesTo(words("c2hhcmU") as NonNullable<ReturnType<typeof words>>)).toBe("share 1 file (With: ana@example.com)");
    // a first row of several lines isn't repeated: the head alone
    expect(yesTo(words("ZGVs") as NonNullable<ReturnType<typeof words>>)).toBe("delete 2 emails");
  });

  test("the head alone when the first row is long, and the plain line when the head itself is", () => {
    const send = { kind: "send", ask: "send a message", account: "me@example.com", rows: [{ label: "To", value: `${"a".repeat(40)}@example.com` }] } as const;
    expect(yesTo(send)).toBe("send a message");
    expect(yesTo({ ...send, rows: [] })).toBe("send a message");
    expect(yesTo({ ...send, rows: [{ label: "To", value: "" }] })).toBe("send a message");
    const long = { ...send, kind: "delete", ask: `delete 3 ${"x".repeat(60)}s` } as const;
    expect(yesTo(long)).toBeUndefined();
    expect(liveReceipts(NAME, "", 6, () => {}, undefined, yesTo(long)).held.text).toBe("Your yes goes to Sylo in 6 seconds.");
    expect(liveReceipts(NAME, "", 6, () => {}, undefined, yesTo(send)).held.text).toBe("Your yes to send a message goes to Sylo in 6 seconds.");
  });

  test("nothing but the card's words goes into it: the receipt of a card with no words keeps the plain line", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "bm9wZQ"));
    expect(only(t.dock().asks).receipts.held?.text).toMatch(/^Your yes goes to Sylo in /);
  });
});

describe("a yes that can't go", () => {
  test("held for a chat that was stopped meanwhile (signed out, with no screen watching) asks nothing of this device's key", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    holdYes(t.port, "card-1", WINDOW);
    t.store.stop();
    await vi.advanceTimersByTimeAsync(WINDOW * 2);
    expect(t.asks()).toBe(0);
    expect(t.answers()).toEqual([]);
  });

  test("an approval the chat won't send brings the card back saying so, never a card that quietly waits again", async () => {
    const t = await chat({ sign: () => "not an approval" });
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.answers()).toEqual([]);
    const ask = only(t.dock().asks);
    expect(ask.outcome).toBeNull();
    expect(ask.problem).toBe("This device can’t approve that one.");
  });

  test("a device that fails outright while signing does the same, and nothing escapes the window's timer", async () => {
    const t = await chat({
      sign: () => {
        throw new Error("the key is gone");
      },
    });
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.answers()).toEqual([]);
    expect(only(t.dock().asks).problem).toBe("This device can’t approve that one.");
  });

  test("with the connection down it is kept on its way, and sent when your Sylo is back and the card still waits", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    t.socket.readyState = 3;
    t.socket.onclose?.({ code: 1006, reason: "" } as never);
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.answers()).toEqual([]);
    // said as on its way, not as a card that waits again
    expect(only(t.dock().asks).outcome).toBe("approving");
  });
});

describe("a yes your Sylo doesn't take", () => {
  test("brings the card back, open, with a plain reason and no code, and the next yes is signed afresh", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    t.socket.receive({ type: "approval_refused", cardId: "card-1", code: "expired" });
    const clock = only(t.dock().asks);
    expect(clock.outcome).toBeNull();
    expect(clock.problem).toBe("That didn’t go through: check this device’s clock, then approve again.");
    expect(clock.answers?.commit).toBe("Send");
    clock.answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.answers().at(-1)).toEqual({ type: "approve", cardId: "card-1", approval: "approval-2" });
    t.socket.receive({ type: "approval_refused", cardId: "card-1", code: "wrong_run" });
    const other = only(t.dock().asks);
    expect(other.problem).toBe("That didn’t go through. Approve again in a moment.");
    expect(JSON.stringify({ ...other, receipts: undefined })).not.toContain("wrong_run");
  });

  test("keeps a yes a new Sylo's storage refused as used up on its way, and sends a new one two minutes on", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.answers().at(-1)).toEqual({ type: "approve", cardId: "card-1", approval: "approval-1" });
    t.socket.receive({ type: "approval_refused", cardId: "card-1", code: "approval_used_up" });
    const held = only(t.dock().asks);
    expect(held.outcome).toBe("approving");
    expect(held.problem).toBeUndefined();
    await vi.advanceTimersByTimeAsync(125_000);
    expect(t.answers().at(-1)).toEqual({ type: "approve", cardId: "card-1", approval: "approval-2" });
    expect(only(t.dock().asks).outcome).toBe("approving");
  });

  test("says when this device couldn't sign for it, and nothing was sent", async () => {
    const t = await chat({ canSign: false });
    t.socket.receive(card("card-1", "c2VuZA"));
    only(t.dock().asks).answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(t.answers()).toEqual([]);
    const ask = only(t.dock().asks);
    expect(ask.outcome).toBeNull();
    expect(ask.problem).toBe("This device can’t approve that one.");
    // "Not now" still answers
    ask.answers?.onDecline();
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
  });

  test("a card whose time has passed on this device's clock can't be approved, and still takes a no", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const [view] = t.store.getSnapshot().approvals;
    const ask = liveAsk({ cardId: "card-1", view, name: NAME, past: true, now: AT, onApprove: () => {}, onDecline: () => {}, onUndo: () => {} });
    expect(ask.answers?.yesOff).toBe(true);
    expect(ask.problem).toBe("Its time has passed, so it can’t be approved.");
    expect(ask.until).toMatch(/^Sylo waited for your answer until /);
    // its time having passed is what matters now, whatever became of an earlier yes
    const late = liveAsk({
      cardId: "card-1",
      view,
      name: NAME,
      past: true,
      dropped: "late",
      now: AT,
      onApprove: () => {},
      onDecline: () => {},
      onUndo: () => {},
    });
    expect(late.problem).toBe("Its time has passed, so it can’t be approved.");
  });
});

describe("a no", () => {
  test("declines at once, once, and the card becomes its receipt", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const { answers } = only(t.dock().asks);
    answers?.onDecline();
    answers?.onDecline();
    expect(t.answers()).toEqual([{ type: "decline", cardId: "card-1" }]);
    expect(only(t.dock().asks).outcome).toBe("declining");
    t.socket.receive(card("card-1", "c2VuZA", { state: "declined" }));
    const declined = only(t.dock().asks);
    expect(declined.outcome).toBe("declined");
    expect(declined.receipts.declined).toEqual({ mark: "neutral", text: "You said no. Nothing was done." });
  });
});

describe("a card that settles without an answer here", () => {
  test("out of time, and withdrawn, each say what happened", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"), card("card-2", "ZXZlbnQ"));
    t.dock();
    t.socket.receive(card("card-1", "c2VuZA", { state: "expired" }), card("card-2", "ZXZlbnQ", { state: "closed" }));
    const [expired, closed] = t.dock().asks;
    expect(expired?.outcome).toBe("expired");
    expect(expired?.receipts.expired).toEqual({ mark: "neutral", text: "That waited too long, so nothing was done." });
    expect(closed?.outcome).toBe("closed");
    expect(closed?.receipts.closed).toEqual({ mark: "neutral", text: "No longer needed." });
    expect(expired?.answers).toBeUndefined();
  });
});

describe("the commit, by what the action is", () => {
  const wordsOf = (action: string) => approvalWords(ACTIONS[action] as TapeMap, () => "me@example.com");

  test("a send, an event and a share are a tap; a delete and a purchase are a hold", () => {
    expect(commitWords(wordsOf("c2VuZA") as NonNullable<ReturnType<typeof wordsOf>>)).toMatchObject({ commit: "Send", hold: false, act: "Send a message" });
    expect(commitWords(wordsOf("ZXZlbnQ") as NonNullable<ReturnType<typeof wordsOf>>)).toMatchObject({
      commit: "Add it",
      hold: false,
      keeps: "Nothing changes.",
    });
    expect(commitWords(wordsOf("c2hhcmU") as NonNullable<ReturnType<typeof wordsOf>>)).toMatchObject({
      commit: "Share",
      hold: false,
      keeps: "Nothing is shared.",
    });
    expect(commitWords(wordsOf("ZGVs") as NonNullable<ReturnType<typeof wordsOf>>)).toMatchObject({
      commit: "Hold to delete",
      hold: true,
      act: "Delete 2 emails",
      keeps: "Nothing is deleted.",
    });
    expect(commitWords(wordsOf("YnV5") as NonNullable<ReturnType<typeof wordsOf>>)).toMatchObject({
      commit: "Hold to pay",
      hold: true,
      keeps: "Nothing is paid.",
    });
    const change = approvalWords({ ...ACTIONS.ZXZlbnQ, target: "event-1" } as TapeMap);
    expect(commitWords(change as NonNullable<typeof change>).commit).toBe("Change it");
  });

  test("a real purchase asks on the approval card with a hold, and no real card offers a wider yes", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "YnV5"), card("card-2", "c2VuZA"), card("card-3", "ZXZlbnQ"), card("card-4", "ZGVs"), card("card-5", "c2hhcmU"));
    const { asks } = t.dock();
    expect(asks).toHaveLength(5);
    const purchase = asks[0] as Ask;
    expect(purchase.glyph).toBe("pay");
    expect(purchase.title).toBe("Sylo wants to make a purchase");
    expect(purchase.answers).toMatchObject({ commit: "Hold to pay", hold: true });
    expect(purchase.rows.map((row) => row.label)).toEqual(["From", "Amount", "Paid with"]);
    for (const ask of asks) expect(ask.answers?.errand).toBeUndefined();
  });

  test("a purchase card that repeats one made earlier says it is a second payment, and a first purchase says nothing of the kind (client protocol, rule 1001)", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "YnV5", { repeat: Date.now() - 20 * 60_000 }), card("card-2", "YnV5"));
    const [again, first] = t.dock().asks as [Ask, Ask];
    expect(again.reason).toMatch(/^You ordered this (yesterday )?at .+\. This is a second payment\.$/);
    expect(again.label).toContain("This is a second payment.");
    expect(first.reason).toBeUndefined();
  });

  test("the receipts' words, and Undo's promise, for every outcome", () => {
    const receipts = liveReceipts(NAME, "Nothing is sent.", 30, () => {});
    const said = Object.fromEntries((Object.keys(receipts) as LiveOutcome[]).map((outcome) => [outcome, receipts[outcome].text]));
    expect(said).toEqual({
      held: "Your yes goes to Sylo in 30 seconds.",
      approving: "Approving…",
      declining: "Saying no…",
      approved: "Approved. On it.",
      done: "Approved and done.",
      failed: "Approved, but it didn’t work.",
      interrupted: "Approved; it may not have gone through.",
      declined: "You said no. Nothing was done.",
      expired: "That waited too long, so nothing was done.",
      closed: "No longer needed.",
    });
    expect(receipts.held.actions?.[0]?.hint).toBe("Takes back your yes. Nothing is sent.");
    // a long wait (a screen reader's pace) can be skipped by the same yes; a short one offers only Undo
    const long = liveReceipts(
      NAME,
      "Nothing is sent.",
      30,
      () => {},
      () => {},
    );
    expect(long.held.actions?.map((action) => action.label)).toEqual(["Undo", "Send now"]);
    const short = liveReceipts(
      NAME,
      "Nothing is sent.",
      6,
      () => {},
      () => {},
    );
    expect(short.held.actions?.map((action) => action.label)).toEqual(["Undo"]);
    expect(liveReceipts(NAME, "", 1, () => {}).held.text).toBe("Your yes goes to Sylo in a second.");
  });

  test("a message with no text says so, where the text would be", async () => {
    const empty = approvalWords({ ...BASE, kind: "send", to: ["ana@example.com"], text: "" } as TapeMap);
    const ask = liveAsk({
      cardId: "card-1",
      view: { cardId: "card-1", expires: AT + 1000, words: empty, answer: { kind: "none" } },
      name: NAME,
      now: AT,
      onApprove: () => {},
      onDecline: () => {},
      onUndo: () => {},
    });
    expect(ask.detail).toBeUndefined();
    expect(ask.reason).toBe("The message has no text.");
  });
});

describe("what a screen reader is told", () => {
  const before = (asks: readonly Ask[]): Map<string, Said> => new Map(asks.map((ask) => [ask.id, { outcome: ask.outcome, problem: ask.problem }]));
  const now = (asks: readonly Ask[]) => new Map(asks.map((ask) => [ask.id, { ask }]));

  test("a card arriving, the yes held, what became of it, and why a yes didn't go through; an answer on its way is not told", async () => {
    const t = await chat();
    let was = before([]);
    const tell = () => {
      const { asks } = t.dock();
      const lines = dockSays(was, now(asks));
      was = before(asks);
      return lines;
    };
    t.socket.receive(card("card-1", "c2VuZA"));
    expect(tell()).toEqual(["Sylo drafted an email. Needs your answer."]);
    expect(tell()).toEqual([]);
    only(t.dock().asks).answers?.onApprove();
    expect(tell()).toEqual(["Your yes to send a message (To: ana@example.com, bo@example.com) goes to Sylo in 6 seconds. Undo takes it back."]);
    await vi.advanceTimersByTimeAsync(WINDOW);
    expect(tell()).toEqual([]);
    t.socket.receive({ type: "approval_refused", cardId: "card-1", code: "not_yet_valid" });
    expect(tell()).toEqual(["That didn’t go through: check this device’s clock, then approve again."]);
    only(t.dock().asks).answers?.onApprove();
    tell();
    undoYes("card-1");
    expect(tell()).toEqual(["Your yes was taken back."]);
    only(t.dock().asks).answers?.onApprove();
    await vi.advanceTimersByTimeAsync(WINDOW);
    tell();
    t.socket.receive(card("card-1", "c2VuZA", { state: "approved" }));
    expect(tell()).toEqual(["Approved. On it."]);
    t.socket.receive(card("card-1", "c2VuZA", { state: "approved", outcome: "done" }));
    expect(tell()).toEqual(["Approved and done."]);
  });
});

describe("the dock's list of open cards", () => {
  test("reads the same while no card changed, however often the chat rebuilds it, and differs when an answer or the words do", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const first = t.store.getSnapshot().approvals;
    t.socket.receive({ type: "presence", state: "needs-you", since: AT + 1 });
    const second = t.store.getSnapshot().approvals;
    // the store keeps the list itself while no card changed; the dock's own check says the same
    expect(second).toBe(first);
    expect(sameViews(first, second)).toBe(true);
    t.store.decline("card-1");
    expect(sameViews(first, t.store.getSnapshot().approvals)).toBe(false);
    expect(sameViews(first, [])).toBe(false);
  });

  test("differs when a card's words were read again, its time limit moved, or your Sylo refused another way: the dock never keeps a stale card", async () => {
    const t = await chat();
    t.socket.receive(card("card-1", "c2VuZA"));
    const [view] = t.store.getSnapshot().approvals;
    if (view === undefined) throw new Error("no card");
    expect(sameViews([view], [{ ...view }])).toBe(true);
    const reread = approvalWords(ACTIONS.c2VuZA as TapeMap, () => "another@example.com");
    expect(sameViews([view], [{ ...view, words: reread }])).toBe(false);
    expect(sameViews([view], [{ ...view, expires: view.expires + 1 }])).toBe(false);
    expect(sameViews([view], [{ ...view, thread: "side-1" }])).toBe(false);
    // another reading under the same words is another card to press: a list kept past it would hand the chat a reading it no longer takes
    expect(sameViews([view], [{ ...view, reading: "reading-0" }])).toBe(false);
    expect(sameViews([view], [{ ...view, isChanged: true }])).toBe(false);
    const refused = { ...view, answer: { kind: "refused", code: "expired" } as const };
    expect(sameViews([refused], [{ ...view, answer: { kind: "refused", code: "approval_used_up" } }])).toBe(false);
    expect(sameViews([refused], [{ ...refused }])).toBe(true);
  });

  test("an email the person can change says so: a draft with its parts, and the title of a draft", () => {
    const words = approvalWords({ ...BASE, kind: "send", to: ["ana@example.com"], cc: ["bo@example.com"], subject: "Friday", text: "Lunch at 1?" } as TapeMap);
    const view = { cardId: "card-1", root: "card-1", canRevise: true, expires: AT + 60_000, words, answer: { kind: "none" } } as const;
    const props = { cardId: "card-1", name: NAME, now: AT, onApprove: () => {}, onDecline: () => {}, onUndo: () => {} };
    const ask = liveAsk({ ...props, view, onOpenEditor: () => {} });
    expect(ask.title).toBe("Sylo drafted an email");
    expect(ask.glyph).toBe("mail");
    expect(ask.draft).toMatchObject({ to: ["ana@example.com"], cc: ["bo@example.com"], subject: "Friday", text: "Lunch at 1?" });
    // a device that can't revise, or a card that isn't waiting, offers no editing
    expect(liveAsk({ ...props, view: { ...view, canRevise: false }, onOpenEditor: () => {} }).draft).toBeUndefined();
    expect(liveAsk({ ...props, view, past: true, onOpenEditor: () => {} }).draft).toBeUndefined();
    expect(liveAsk(props).draft).toBeUndefined();
  });

  test("a card that took a revised one's place keeps the place, in the same order", () => {
    const memo = newDockMemo();
    const words = approvalWords({ ...BASE, kind: "send", to: ["ana@example.com"], text: "x" } as TapeMap);
    const view = (cardId: string, root: string) => ({ cardId, root, canRevise: true, expires: AT + 60_000, words, answer: { kind: "none" } }) as const;
    const input = (approvals: ReturnType<typeof view>[]) => ({ approvals, receipts: [], thread: null, canOpen: () => true });
    dockCards(input([view("a", "a"), view("b", "b")]), memo);
    const after = dockCards(input([view("b", "b"), view("a2", "a")]), memo);
    expect(after.here.map((card) => [card.cardId, card.root])).toEqual([
      ["a2", "a"],
      ["b", "b"],
    ]);
  });
});
