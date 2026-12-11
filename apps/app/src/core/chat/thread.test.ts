import type { ArtifactRef } from "@sylo/protocol/client/artifacts";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { ChatSession, type Step } from "@sylo/protocol/client/session";
import { describe, expect, it, vi } from "vitest";
import { Thread } from "./thread.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);

/** A session and its thread, fed the way the store feeds them: each step's events with the queue as it stood before the step. */
function chat() {
  let next = 0;
  const session = new ChatSession({
    afterSeq: 0,
    now: () => AT,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
  });
  const thread = new Thread(() => AT);
  const run = (input: () => Step): Step => {
    const before = session.pending;
    const step = input();
    thread.apply(step.events, before);
    return step;
  };
  const feed = (...frames: ServerFrame[]): void => {
    for (const frame of frames) {
      // A replace is written only for a connection that said `delta_replace` (rule 22), a document in Trash only for one that said `doc_trash`.
      const replace = frame.type === "delta" && frame.replace === true;
      const trashed = frame.type === "artifact" && frame.artifact.trashed !== undefined;
      run(() =>
        session.received(
          encodeServerFrame(frame, replace || trashed ? { minor: CAPS_MINOR, caps: new Set([replace ? "delta_replace" : "doc_trash"]) } : undefined),
        ),
      );
    }
  };
  const items = () => thread.items(session.pending);
  return { session, thread, run, feed, items };
}

function open(c: ReturnType<typeof chat>): void {
  c.run(() => c.session.connected());
  c.feed({ type: "welcome", minor: 0, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
}

describe("the thread", () => {
  it("shows a message from typing to committed under one key, sending, then sent", () => {
    const c = chat();
    open(c);
    c.run(() => c.session.send("Book dinner for Friday"));
    expect(c.items()).toEqual([{ kind: "person", key: "p:msg-1", text: "Book dinner for Friday", status: "sending" }]);
    c.feed({ type: "ack", clientMessageId: "msg-1", seq: 1, at: AT });
    expect(c.items()).toEqual([{ kind: "person", key: "p:msg-1", text: "Book dinner for Friday", status: "sent", seq: 1, receipt: "sent" }]);
    c.feed({ type: "message", seq: 1, at: AT + 1, from: "person", text: "Book dinner for Friday", clientMessageId: "msg-1" });
    expect(c.items()).toEqual([{ kind: "person", key: "p:msg-1", text: "Book dinner for Friday", status: "sent", seq: 1, at: AT + 1, receipt: "sent" }]);
  });

  describe("what became of a message (client protocol, rules 1012 and 1013)", () => {
    const receipts = (c: ReturnType<typeof chat>) => c.items().map((item) => (item.kind === "person" ? item.receipt : undefined));
    const sendOne = (c: ReturnType<typeof chat>, text: string, id: string, seq: number) => {
      c.run(() => c.session.send(text));
      c.feed({ type: "ack", clientMessageId: id, seq, at: AT }, { type: "message", seq, at: AT, from: "person", text, clientMessageId: id });
    };

    it("is Sent at the ack, Delivered and then Read as the server tells them", () => {
      const c = chat();
      open(c);
      sendOne(c, "hi", "msg-1", 1);
      expect(receipts(c)).toEqual(["sent"]);
      c.feed({ type: "message_state", state: "delivered", seqs: [1], at: AT });
      expect(receipts(c)).toEqual(["delivered"]);
      c.feed({ type: "message_state", state: "read", seqs: [1], at: AT });
      expect(receipts(c)).toEqual(["read"]);
    });

    it("never goes down: a late Delivered after Read, or a repeated ack, changes nothing", () => {
      const c = chat();
      open(c);
      sendOne(c, "hi", "msg-1", 1);
      c.feed({ type: "message_state", state: "read", seqs: [1], at: AT });
      c.feed({ type: "message_state", state: "delivered", seqs: [1], at: AT + 5 });
      expect(receipts(c)).toEqual(["read"]);
      c.feed({ type: "ack", clientMessageId: "msg-1", seq: 1, at: AT });
      expect(receipts(c)).toEqual(["read"]);
    });

    it("hands the same item back when a frame changes nothing, so no row draws again", () => {
      const c = chat();
      open(c);
      sendOne(c, "hi", "msg-1", 1);
      c.feed({ type: "message_state", state: "read", seqs: [1], at: AT });
      const before = c.items();
      c.feed({ type: "message_state", state: "delivered", seqs: [1], at: AT + 5 });
      expect(c.items()[0]).toBe(before[0]);
    });

    it("tells each message of a double text its own state", () => {
      const c = chat();
      open(c);
      sendOne(c, "one", "msg-1", 1);
      sendOne(c, "two", "msg-2", 2);
      c.feed({ type: "message_state", state: "delivered", seqs: [1, 2], at: AT });
      c.feed({ type: "message_state", state: "read", seqs: [1], at: AT });
      expect(receipts(c)).toEqual(["read", "delivered"]);
      c.feed({ type: "message_state", state: "read", seqs: [2], at: AT });
      expect(receipts(c)).toEqual(["read", "read"]);
    });

    it("knows nothing of a message it did not see acknowledged, until it is told", () => {
      const c = chat();
      open(c);
      c.feed({ type: "message", seq: 1, at: AT, from: "person", text: "from the other phone", clientMessageId: "other-1" });
      expect(receipts(c)).toEqual([undefined]);
      c.feed({ type: "message_state", state: "delivered", seqs: [1], at: AT });
      expect(receipts(c)).toEqual(["delivered"]);
    });

    it("holds a state told before the message itself arrives", () => {
      const c = chat();
      open(c);
      c.feed({ type: "message_state", state: "read", seqs: [1], at: AT });
      c.feed({ type: "message", seq: 1, at: AT, from: "person", text: "hello", clientMessageId: "other-1" });
      expect(receipts(c)).toEqual(["read"]);
    });

    it("forgets every state when the thread starts over (a new welcome with a lower latestSeq)", () => {
      const c = chat();
      open(c);
      sendOne(c, "hi", "msg-1", 1);
      c.feed({ type: "message_state", state: "read", seqs: [1], at: AT });
      c.run(() => c.session.disconnected());
      c.run(() => c.session.connected());
      c.feed({ type: "welcome", minor: 0, latestSeq: 0 });
      c.feed({ type: "message", seq: 1, at: AT, from: "person", text: "a new first", clientMessageId: "new-1" });
      expect(receipts(c)).toEqual([undefined]);
    });
  });

  it("carries a voice message's length and clip from the frame to the item, and a typed one has none", () => {
    const c = chat();
    open(c);
    c.feed({
      type: "message",
      seq: 1,
      at: AT,
      from: "person",
      text: "Move my dentist to Thursday",
      clientMessageId: "other-1",
      voice: { ms: 4200, clip: "clip-1" },
    });
    c.feed({ type: "message", seq: 2, at: AT, from: "person", text: "Thanks", clientMessageId: "other-2" });
    const [spoken, typed] = c.items();
    expect(spoken).toMatchObject({ kind: "person", text: "Move my dentist to Thursday", voice: { ms: 4200, clip: "clip-1" } });
    expect(typed).not.toHaveProperty("voice");
  });

  it("keeps the person's later messages above a reply still being written, and the reply's key when it commits", () => {
    const c = chat();
    open(c);
    c.feed({ type: "delta", messageId: "m-1", text: "Looking" });
    c.run(() => c.session.send("also lunch"));
    expect(c.items().map((item) => item.key)).toEqual(["p:msg-1", "s:m-1"]);
    expect(c.thread.isStreaming).toBe(true);
    c.feed(
      { type: "ack", clientMessageId: "msg-1", seq: 1, at: AT },
      { type: "message", seq: 1, at: AT, from: "person", text: "also lunch", clientMessageId: "msg-1" },
      { type: "delta", messageId: "m-1", text: " now" },
    );
    expect(c.items().at(-1)).toEqual({ kind: "sylo", key: "s:m-1", text: "Looking now", isStreaming: true });
    c.feed({ type: "message", seq: 2, at: AT + 2, from: "sylo", text: "Looking now.", messageId: "m-1" });
    expect(c.items().at(-1)).toEqual({ kind: "sylo", key: "s:m-1", text: "Looking now.", isStreaming: false, seq: 2, at: AT + 2 });
    expect(c.thread.isStreaming).toBe(false);
  });

  it("takes a reply back with a delta that replaces: the text is swapped in one step, an empty one removes it, the next starts it in place, the message ends it", () => {
    const c = chat();
    open(c);
    c.feed({ type: "delta", messageId: "m-1", text: "Done, I booked it" });
    expect(c.items().at(-1)).toEqual({ kind: "sylo", key: "s:m-1", text: "Done, I booked it", isStreaming: true });
    c.feed({ type: "delta", messageId: "m-1", text: "Almost, still working", replace: true });
    expect(c.items().at(-1)).toEqual({ kind: "sylo", key: "s:m-1", text: "Almost, still working", isStreaming: true });
    c.feed({ type: "delta", messageId: "m-1", text: "", replace: true });
    expect(c.items().filter((item) => item.kind === "sylo")).toEqual([]);
    expect(c.thread.isStreaming).toBe(false);
    c.feed({ type: "delta", messageId: "m-1", text: "I could not book it" }, { type: "delta", messageId: "m-1", text: ", sorry" });
    expect(c.items().filter((item) => item.kind === "sylo")).toEqual([{ kind: "sylo", key: "s:m-1", text: "I could not book it, sorry", isStreaming: true }]);
    c.feed({ type: "message", seq: 1, at: AT, from: "sylo", text: "I could not book it, sorry.", messageId: "m-1" });
    expect(c.items().filter((item) => item.kind === "sylo")).toEqual([
      { kind: "sylo", key: "s:m-1", text: "I could not book it, sorry.", isStreaming: false, seq: 1, at: AT },
    ]);
  });

  // A turn that goes to the background shows a sign as a delta on the message its task's answer will fill, and the turn's frames end there: nothing is running for it, and
  // a run's `message` frame (a different writer, no `turn` of its own beside the sign's) then takes the stream's place under the same key, in one render.
  it("keeps a stream with no turn running until its message frame, which a task's reply may be, and then shows one message", () => {
    const c = chat();
    open(c);
    c.feed({ type: "message", seq: 1, at: AT, from: "person", text: "Summarise the latest news on the Fed", clientMessageId: "c-1" });
    c.feed({ type: "delta", messageId: "m-9", text: "Still looking. The answer will come here.", turn: "turn-1" });
    expect(c.items().at(-1)).toMatchObject({ kind: "sylo", key: "s:m-9", text: "Still looking. The answer will come here.", isStreaming: true });
    // The turn ended and a task carries it on: with no turn running, the stream stays as it stood.
    expect(c.items().filter((item) => item.kind === "sylo")).toMatchObject([{ key: "s:m-9", isStreaming: true }]);
    expect(c.thread.isStreaming).toBe(true);
    c.feed({ type: "message", seq: 2, at: AT, from: "sylo", text: "The Fed held rates.", messageId: "m-9", runId: "run-1", turn: "turn-1" });
    expect(c.items().filter((item) => item.kind === "sylo")).toMatchObject([{ key: "s:m-9", text: "The Fed held rates.", isStreaming: false, seq: 2 }]);
    expect(c.thread.isStreaming).toBe(false);
  });

  it("shows a reply in several messages as separate messages, in seq order", () => {
    const c = chat();
    open(c);
    c.run(() => c.session.send("Plan Saturday"));
    c.feed(
      { type: "ack", clientMessageId: "msg-1", seq: 1, at: AT },
      { type: "message", seq: 1, at: AT, from: "person", text: "Plan Saturday", clientMessageId: "msg-1" },
      { type: "message", seq: 2, at: AT, from: "sylo", text: "On it.", messageId: "m-1" },
      { type: "message", seq: 3, at: AT, from: "sylo", text: "Brunch at 11, then the market?", messageId: "m-2" },
    );
    expect(c.items().map((item) => (item.kind === "gap" ? "gap" : item.text))).toEqual(["Plan Saturday", "On it.", "Brunch at 11, then the market?"]);
  });

  it("marks where the replay leaves earlier messages out", () => {
    const c = chat();
    c.run(() => c.session.connected());
    c.feed({ type: "welcome", minor: 0, latestSeq: 300 }, { type: "message", seq: 101, at: AT, from: "sylo", text: "From the replay", messageId: "m-101" });
    expect(c.items()[0]).toEqual({ kind: "gap", key: "gap:101", missing: 100 });
  });

  it("drops a side thread erased on any device, what was being written there too, and keeps what came after", () => {
    const c = chat();
    open(c);
    c.feed(
      { type: "message", seq: 1, at: AT, from: "person", text: "Main", clientMessageId: "other-1" },
      { type: "message", seq: 2, at: AT, from: "person", text: "Side", clientMessageId: "other-2", thread: "side-1" },
      { type: "message", seq: 3, at: AT, from: "sylo", text: "Side reply", messageId: "m-3", thread: "side-1" },
      { type: "message", seq: 4, at: AT, from: "sylo", text: "Elsewhere", messageId: "m-4", thread: "side-2" },
      { type: "delta", messageId: "m-5", text: "Still writ", thread: "side-1" },
    );
    c.run(() => c.session.send("Not sent yet", { thread: "side-1" }));
    c.feed({ type: "error", code: "invalid_frame", version: "1.0", clientMessageId: "msg-1" });
    c.feed({ type: "thread_erased", seq: 5, at: AT, thread: "side-1" });
    expect(c.items().map((item) => (item.kind === "gap" ? "gap" : item.text))).toEqual(["Main", "Elsewhere"]);
    expect(c.thread.isStreaming).toBe(false);
    c.feed({ type: "message", seq: 6, at: AT, from: "person", text: "Written there after", clientMessageId: "other-6", thread: "side-1" });
    expect(c.items().map((item) => (item.kind === "gap" ? "gap" : item.text))).toEqual(["Main", "Elsewhere", "Written there after"]);
  });

  it("shows a refused message as not sent, with the code, and doesn't resend it", () => {
    const c = chat();
    open(c);
    c.run(() => c.session.send("refused"));
    c.feed({ type: "error", code: "invalid_frame", version: "1.0", clientMessageId: "msg-1" });
    expect(c.items()).toEqual([{ kind: "person", key: "p:msg-1", text: "refused", status: "not_sent", refusal: "invalid_frame" }]);
  });

  it("keeps a half-written reply on screen while the connection is away, until the sync says how it goes on (rule 42)", () => {
    const c = chat();
    open(c);
    c.feed({ type: "message", seq: 1, at: AT, from: "sylo", text: "Hi", messageId: "m-1" }, { type: "delta", messageId: "m-2", text: "Half" });
    c.run(() => c.session.disconnected());
    expect(c.items().map((item) => item.key)).toEqual(["s:m-1", "s:m-2"]);
    c.run(() => c.session.connected());
    c.feed({ type: "welcome", minor: 0, latestSeq: 1 });
    expect(c.items().map((item) => item.key)).toEqual(["s:m-1", "s:m-2"]);
    // the catch-up is the text so far: it replaces what was shown
    c.feed({ type: "delta", messageId: "m-2", text: "Half a reply" });
    expect(c.items()[1]).toMatchObject({ key: "s:m-2", text: "Half a reply", isStreaming: true });
  });

  it("drops the transcript and what was being written when your Sylo's was reset", () => {
    const c = chat();
    open(c);
    c.feed({ type: "message", seq: 1, at: AT, from: "sylo", text: "Hi", messageId: "m-1" }, { type: "delta", messageId: "m-2", text: "Half" });
    c.run(() => c.session.disconnected());
    c.run(() => c.session.connected());
    c.feed({ type: "welcome", minor: 0, latestSeq: 0 });
    expect(c.items()).toEqual([]);
  });

  it("keeps each message's side thread from sending to committed, and a reply's while it's written", () => {
    const c = chat();
    open(c);
    c.run(() => c.session.send("Which take my insurance?", { thread: "side-1" }));
    expect(c.items()).toEqual([{ kind: "person", key: "p:msg-1", text: "Which take my insurance?", status: "sending", thread: "side-1" }]);
    c.feed({ type: "ack", clientMessageId: "msg-1", seq: 1, at: AT });
    expect(c.items()[0]).toMatchObject({ status: "sent", thread: "side-1" });
    c.feed(
      { type: "message", seq: 1, at: AT + 1, from: "person", text: "Which take my insurance?", clientMessageId: "msg-1", thread: "side-1" },
      { type: "delta", messageId: "m-1", text: "Two of", thread: "side-1" },
    );
    expect(c.items()).toEqual([
      { kind: "person", key: "p:msg-1", text: "Which take my insurance?", status: "sent", seq: 1, at: AT + 1, thread: "side-1", receipt: "sent" },
      { kind: "sylo", key: "s:m-1", text: "Two of", isStreaming: true, thread: "side-1" },
    ]);
    c.feed({ type: "message", seq: 2, at: AT + 2, from: "sylo", text: "Two of them do.", messageId: "m-1", thread: "side-1" });
    expect(c.items()[1]).toEqual({ kind: "sylo", key: "s:m-1", text: "Two of them do.", isStreaming: false, seq: 2, at: AT + 2, thread: "side-1" });
  });

  it("shows a turn's steps with the reply being written, keeps them with its first message, and drops them on a reconnect", () => {
    const c = chat();
    open(c);
    const search = { type: "step", stepId: "step-1", kind: "search", label: "Searching the web for “tables”" } as const;
    c.feed({ ...search, state: "running" });
    expect(c.thread.pendingSteps).toEqual([{ stepId: "step-1", state: "running", kind: "search", label: "Searching the web for “tables”", startedAt: AT }]);
    c.feed({ ...search, state: "done" }, { type: "delta", messageId: "m-1", text: "Two places" });
    expect(c.items().at(-1)).toMatchObject({ key: "s:m-1", isStreaming: true, steps: [{ stepId: "step-1", state: "done", endedAt: AT }] });
    c.feed(
      { type: "message", seq: 1, at: AT + 1, from: "sylo", text: "Two places have room.", messageId: "m-1" },
      { type: "message", seq: 2, at: AT + 2, from: "sylo", text: "Want me to book one?", messageId: "m-2" },
    );
    expect(c.thread.pendingSteps).toEqual([]);
    expect(c.items()).toMatchObject([{ key: "s:m-1", steps: [{ stepId: "step-1" }] }, { key: "s:m-2" }]);
    expect(c.items()[1]).not.toHaveProperty("steps");
    c.feed({ ...search, stepId: "step-2", state: "running" });
    c.run(() => c.session.disconnected());
    expect(c.thread.pendingSteps).toEqual([]);
  });

  it("keeps the app of a step done on the person's Mac, and shows an older Sylo's plain step as it comes", () => {
    const c = chat();
    c.run(() => c.session.connected());
    c.feed({ type: "welcome", minor: 1, latestSeq: 0 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    c.feed({ type: "step", stepId: "step-1", state: "running", kind: "device", app: "notes", label: "Looking at Notes on your Mac" });
    expect(c.thread.pendingSteps).toEqual([
      { stepId: "step-1", state: "running", kind: "device", app: "notes", label: "Looking at Notes on your Mac", startedAt: AT },
    ]);
    // a Sylo speaking minor 0 sends the same step as `other`, with no app
    const older = chat();
    open(older);
    older.feed({ type: "step", stepId: "step-1", state: "running", kind: "other", label: "Looking at Notes on your Mac" });
    expect(older.thread.pendingSteps).toEqual([{ stepId: "step-1", state: "running", kind: "other", label: "Looking at Notes on your Mac", startedAt: AT }]);
  });

  it("shows a turn's steps with the first message written in its thread, not with a task's in another", () => {
    const c = chat();
    open(c);
    c.feed(
      { type: "step", stepId: "step-1", state: "running", kind: "search", label: "Searching the web for “tables”", thread: "side-1" },
      { type: "delta", messageId: "m-1", text: "Comparing prices" },
      { type: "delta", messageId: "m-2", text: "Two places", thread: "side-1" },
    );
    expect(c.items()).toMatchObject([{ key: "s:m-1" }, { key: "s:m-2", steps: [{ stepId: "step-1" }] }]);
    expect(c.items()[0]).not.toHaveProperty("steps");
  });

  it("carries the run a steer went to and the card an answer is for", () => {
    const c = chat();
    open(c);
    c.feed(
      { type: "run_start", runId: "run-1", title: "Finding dentists", at: AT },
      {
        type: "card",
        cardId: "card-1",
        kind: "choice",
        state: "open",
        title: "Which day?",
        options: [{ id: "sat", label: "Saturday" }],
        multiple: false,
      },
    );
    c.run(() => c.session.steer("only Saturdays", "run-1"));
    c.run(() => c.session.answerCard("card-1", ["sat"]));
    expect(c.items()).toEqual([
      { kind: "person", key: "p:msg-1", text: "only Saturdays", status: "sending", runId: "run-1" },
      { kind: "person", key: "p:msg-2", text: "Saturday", status: "sending", cardId: "card-1" },
    ]);
  });

  describe("a message on its way stays in the chat it was made in", () => {
    const side = (c: ReturnType<typeof chat>) => {
      c.run(() => c.session.connected());
      c.feed({ type: "welcome", minor: 201, latestSeq: 0, serverMinor: 201 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
      const question: ServerFrame = {
        type: "card",
        cardId: "card-1",
        kind: "choice",
        state: "open",
        title: "Which day?",
        options: [{ id: "sat", label: "Saturday" }],
        multiple: false,
        thread: "side-1",
      };
      c.run(() => c.session.received(encodeServerFrame(question, 201)));
    };

    it("takes a side chat's question card's chat for the answer while it is sending", () => {
      const c = chat();
      side(c);
      c.run(() => c.session.answerCard("card-1", ["sat"]));
      expect(c.items()).toEqual([{ kind: "person", key: "p:msg-1", text: "Saturday", status: "sending", cardId: "card-1", thread: "side-1" }]);
    });

    it("keeps it there once acked, and when it is refused", () => {
      const c = chat();
      side(c);
      c.run(() => c.session.answerCard("card-1", ["sat"]));
      c.feed({ type: "ack", clientMessageId: "msg-1", seq: 1, at: AT });
      expect(c.items()).toMatchObject([{ key: "p:msg-1", status: "sent", thread: "side-1" }]);
      c.run(() => c.session.answerCard("card-1", ["sat"]));
      c.feed({ type: "error", code: "invalid_frame", version: "1.0", clientMessageId: "msg-2" });
      expect(c.items()).toMatchObject([
        { key: "p:msg-1", thread: "side-1" },
        { key: "p:msg-2", status: "not_sent", thread: "side-1" },
      ]);
    });

    it("gives a message and a steer their own chat the same way, and the main chat none", () => {
      const c = chat();
      open(c);
      c.run(() => c.session.send("one", { thread: "side-2" }));
      c.run(() => c.session.send("two"));
      expect(c.items()).toMatchObject([{ key: "p:msg-1", thread: "side-2" }, { key: "p:msg-2" }]);
      expect(c.items()[1]).not.toHaveProperty("thread");
    });
  });
});

describe("a long history while a reply is written", () => {
  const history = (count: number): ServerFrame[] =>
    Array.from({ length: count }, (_, at) =>
      at % 2 === 0
        ? { type: "message", seq: at + 1, at: AT, from: "person", text: `Question ${at}`, clientMessageId: `c-${at}` }
        : { type: "message", seq: at + 1, at: AT, from: "sylo", text: `Answer ${at}`, messageId: `m-${at}` },
    );

  it("gives the same items while nothing changed, and keeps every committed row through a streamed word", () => {
    const c = chat();
    open(c);
    c.feed(...history(6));
    const first = c.items();
    expect(c.items()).toBe(first);
    c.feed({ type: "delta", messageId: "m-live", text: "Look" });
    const writing = c.items();
    expect(writing).not.toBe(first);
    expect(writing.slice(0, 6)).toEqual(first);
    for (const [at, item] of writing.slice(0, 6).entries()) {
      expect(item).toBe(first[at]);
    }
    c.feed({ type: "delta", messageId: "m-live", text: "ing" });
    expect(c.items().at(-1)).toMatchObject({ key: "s:m-live", text: "Looking", isStreaming: true });
    expect(c.items()).toBe(c.items());
  });

  it("sorts nothing for a streamed word at 10,000 messages, nor for a message that lands at the end", () => {
    const c = chat();
    open(c);
    c.feed(...history(10_000));
    expect(c.items()).toHaveLength(10_000);
    const sort = vi.spyOn(Array.prototype, "sort");
    try {
      c.feed({ type: "delta", messageId: "m-live", text: "Look" });
      expect(c.items()).toHaveLength(10_001);
      c.feed({ type: "message", seq: 10_001, at: AT, from: "sylo", text: "Looking", messageId: "m-live" });
      expect(c.items().at(-1)).toMatchObject({ key: "s:m-live", seq: 10_001, isStreaming: false });
      expect(sort).not.toHaveBeenCalled();
    } finally {
      sort.mockRestore();
    }
  });

  it("keeps what a streamed word doesn't touch the same object: the steps, the documents, the erased threads", () => {
    const c = chat();
    open(c);
    c.feed(...history(2), { type: "step", stepId: "step-1", state: "running", kind: "search", label: "Looking it up" });
    const steps = c.thread.pendingSteps;
    const documents = c.thread.documents;
    const erased = c.thread.erased;
    const erasures = c.thread.erasures;
    c.feed({ type: "delta", messageId: "m-live", text: "Look" });
    expect(c.thread.pendingSteps).toBe(steps);
    expect(c.thread.documents).toBe(documents);
    expect(c.thread.erased).toBe(erased);
    expect(c.thread.erasures).toBe(erasures);
  });

  it("puts a message that comes before one already shown in its place by seq, and takes an erased one out of the middle", () => {
    const c = chat();
    open(c);
    c.feed(
      { type: "message", seq: 1, at: AT, from: "person", text: "One", clientMessageId: "c-1" },
      { type: "message", seq: 2, at: AT, from: "sylo", text: "Two", messageId: "m-2", thread: "side-1" },
    );
    c.run(() => c.session.send("Five"));
    c.feed({ type: "ack", clientMessageId: "msg-1", seq: 5, at: AT });
    // your Sylo's message numbered before the ack, landing after it
    c.feed({ type: "message", seq: 4, at: AT, from: "sylo", text: "Four", messageId: "m-4" });
    const texts = () => c.items().map((item) => (item.kind === "gap" ? "gap" : item.text));
    expect(texts()).toEqual(["One", "Two", "Four", "Five"]);
    c.feed({ type: "message", seq: 5, at: AT + 1, from: "person", text: "Five", clientMessageId: "msg-1" });
    expect(texts()).toEqual(["One", "Two", "Four", "Five"]);
    expect(c.items().at(-1)).toMatchObject({ seq: 5, at: AT + 1 });
    c.feed({ type: "thread_erased", seq: 6, at: AT, thread: "side-1" });
    expect(texts()).toEqual(["One", "Four", "Five"]);
    c.feed({ type: "message", seq: 7, at: AT, from: "sylo", text: "Seven", messageId: "m-7" });
    expect(texts()).toEqual(["One", "Four", "Five", "Seven"]);
  });
});

describe("reactions", () => {
  const conversation: ServerFrame[] = [
    { type: "message", seq: 1, at: AT, from: "person", text: "Find a dentist", clientMessageId: "other-1" },
    { type: "message", seq: 2, at: AT, from: "sylo", text: "Two near you.", messageId: "m-2" },
    { type: "message", seq: 3, at: AT, from: "person", text: "In the side chat", clientMessageId: "other-3", thread: "side-1" },
    { type: "message", seq: 4, at: AT, from: "sylo", text: "Over here.", messageId: "m-4", thread: "side-1" },
  ];
  const kept = (seq: number, emoji?: string): ServerFrame => ({ type: "reaction", seq, at: AT, ...(emoji === undefined ? {} : { emoji }) });
  const reactions = (c: ReturnType<typeof chat>, reacting?: ReadonlyMap<number, string | undefined>) =>
    c.thread.items(c.session.pending, reacting).map((item) => (item.kind === "gap" ? undefined : item.reaction));

  it("shows the reaction your Sylo keeps on a message, its or the person's, and none once it's taken back", () => {
    const c = chat();
    open(c);
    c.feed(...conversation, kept(2, "❤️"), kept(1, "👍"));
    expect(c.items()[1]).toEqual({ kind: "sylo", key: "s:m-2", text: "Two near you.", isStreaming: false, seq: 2, at: AT, reaction: "❤️" });
    expect(reactions(c)).toEqual(["👍", "❤️", undefined, undefined]);
    c.feed(kept(2));
    expect(c.items()[1]).not.toHaveProperty("reaction");
  });

  it("shows this device's reaction over your Sylo's until your Sylo shows it back, a reaction taken back too", () => {
    const c = chat();
    open(c);
    c.feed(...conversation, kept(2, "❤️"));
    expect(reactions(c, new Map([[2, "😂"]]))).toEqual([undefined, "😂", undefined, undefined]);
    expect(reactions(c, new Map([[2, undefined]]))).toEqual([undefined, undefined, undefined, undefined]);
    expect(reactions(c, new Map([[4, "🙏"]]))).toEqual([undefined, "❤️", undefined, "🙏"]);
  });

  it("lets go of the reactions on an erased side thread's messages, and of all of them when the transcript was reset", () => {
    const c = chat();
    open(c);
    c.feed(...conversation, kept(2, "❤️"), kept(4, "🙏"), { type: "thread_erased", seq: 5, at: AT, thread: "side-1" });
    expect(reactions(c)).toEqual([undefined, "❤️"]);
    c.run(() => c.session.disconnected());
    c.run(() => c.session.connected());
    c.feed({ type: "welcome", minor: 0, latestSeq: 0 }, conversation[1] as ServerFrame);
    expect(reactions(c)).toEqual([undefined]);
  });

  it("says when a reaction changes nothing it shows, as a sync repeats them, and keeps every unchanged row the same object", () => {
    const c = chat();
    open(c);
    c.feed(...conversation, kept(2, "❤️"));
    const before = c.items();
    const repeat = c.session.received(encodeServerFrame(kept(2, "❤️")));
    expect(c.thread.apply(repeat.events, c.session.pending)).toBe(false);
    expect(c.items()).toEqual(before);
    expect(c.items().every((item, index) => item === before[index])).toBe(true);
    const changed = c.session.received(encodeServerFrame(kept(4, "🙏")));
    expect(c.thread.apply(changed.events, c.session.pending)).toBe(true);
    const after = c.items();
    expect(after.slice(0, 3).every((item, index) => item === before[index])).toBe(true);
    expect(after[3]).not.toBe(before[3]);
    expect(after[3]).toMatchObject({ key: "s:m-4", reaction: "🙏" });
  });

  describe("your Sylo's own", () => {
    const sylos = (seq: number, emoji?: string): ServerFrame => ({ type: "reaction", seq, at: AT, ...(emoji === undefined ? {} : { emoji }), from: "sylo" });
    const own = (c: ReturnType<typeof chat>, reacting?: ReadonlyMap<number, string | undefined>) =>
      c.thread.items(c.session.pending, reacting).map((item) => (item.kind === "person" ? item.syloReaction : "not theirs"));

    it("shows on the person's message beside their own reaction, neither as the other's, and none once taken back", () => {
      const c = chat();
      open(c);
      c.feed(...conversation, kept(1, "👍"), sylos(1, "❤️"), sylos(3, "👍"));
      expect(c.items()[0]).toEqual({
        kind: "person",
        key: "p:other-1",
        text: "Find a dentist",
        status: "sent",
        seq: 1,
        at: AT,
        reaction: "👍",
        syloReaction: "❤️",
      });
      expect(reactions(c)).toEqual(["👍", undefined, undefined, undefined]);
      expect(own(c)).toEqual(["❤️", "not theirs", "👍", "not theirs"]);
      c.feed(sylos(1));
      expect(c.items()[0]).not.toHaveProperty("syloReaction");
      expect(reactions(c)).toEqual(["👍", undefined, undefined, undefined]);
      // The person taking theirs back leaves your Sylo's, and a reaction this device set shows over theirs only.
      c.feed(kept(3, "🙏"), kept(3));
      expect(own(c, new Map([[3, "😂"]]))).toEqual([undefined, "not theirs", "👍", "not theirs"]);
      expect(reactions(c, new Map([[3, "😂"]]))).toEqual(["👍", undefined, "😂", undefined]);
    });

    it("shows on none of your Sylo's own messages, whatever a frame names", () => {
      const c = chat();
      open(c);
      c.feed(...conversation, sylos(2, "❤️"));
      expect(c.items()[1]).toEqual({ kind: "sylo", key: "s:m-2", text: "Two near you.", isStreaming: false, seq: 2, at: AT });
    });

    it("goes with an erased side thread's messages, and with all of them when the transcript was reset", () => {
      const c = chat();
      open(c);
      c.feed(...conversation, sylos(1, "❤️"), sylos(3, "👍"), { type: "thread_erased", seq: 5, at: AT, thread: "side-1" });
      expect(own(c)).toEqual(["❤️", "not theirs"]);
      c.run(() => c.session.disconnected());
      c.run(() => c.session.connected());
      c.feed({ type: "welcome", minor: 0, latestSeq: 0 }, conversation[0] as ServerFrame);
      expect(own(c)).toEqual([undefined]);
    });

    it("is kept when it comes before its message, and shows on the message once it's here", () => {
      const c = chat();
      open(c);
      c.feed(sylos(1, "❤️"));
      expect(c.items()).toEqual([]);
      c.feed(conversation[0] as ServerFrame, conversation[1] as ServerFrame);
      expect(own(c)).toEqual(["❤️", "not theirs"]);
    });

    it("shows on a message this device sent as soon as your Sylo has numbered it, under the key it had from the first", () => {
      const c = chat();
      open(c);
      c.run(() => c.session.send("ok thanks"));
      c.feed({ type: "ack", clientMessageId: "msg-1", seq: 1, at: AT }, sylos(1, "👍"));
      expect(c.items()).toEqual([{ kind: "person", key: "p:msg-1", text: "ok thanks", status: "sent", seq: 1, syloReaction: "👍", receipt: "sent" }]);
      c.feed({ type: "message", seq: 1, at: AT + 1, from: "person", text: "ok thanks", clientMessageId: "msg-1" });
      expect(c.items()).toEqual([
        { kind: "person", key: "p:msg-1", text: "ok thanks", status: "sent", seq: 1, at: AT + 1, syloReaction: "👍", receipt: "sent" },
      ]);
    });

    it("stays through a dropped connection and the sync that follows, and goes when that sync says it was taken back", () => {
      const c = chat();
      open(c);
      c.feed(...conversation, sylos(1, "❤️"), sylos(3, "👍"));
      c.run(() => c.session.disconnected());
      expect(own(c)).toEqual(["❤️", "not theirs", "👍", "not theirs"]);
      c.run(() => c.session.connected());
      c.feed({ type: "welcome", minor: 5, latestSeq: 4 }, sylos(1, "❤️"), sylos(3), { type: "presence", state: "idle", since: AT }, { type: "pong" });
      expect(own(c)).toEqual(["❤️", "not theirs", undefined, "not theirs"]);
    });

    it("stays when a sync says nothing of it, as for a message older than the ones a sync repeats", () => {
      const c = chat();
      open(c);
      c.feed(...conversation, sylos(1, "❤️"));
      c.run(() => c.session.disconnected());
      c.run(() => c.session.connected());
      c.feed({ type: "welcome", minor: 5, latestSeq: 4 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
      expect(own(c)).toEqual(["❤️", "not theirs", undefined, "not theirs"]);
    });

    it("changes nothing it shows when a sync repeats it, and rebuilds only its message's row when it changes", () => {
      const c = chat();
      open(c);
      c.feed(...conversation, sylos(1, "❤️"));
      const before = c.items();
      const repeat = c.session.received(encodeServerFrame(sylos(1, "❤️")));
      expect(c.thread.apply(repeat.events, c.session.pending)).toBe(false);
      expect(c.items().every((item, index) => item === before[index])).toBe(true);
      const changed = c.session.received(encodeServerFrame(sylos(1, "🎉")));
      expect(c.thread.apply(changed.events, c.session.pending)).toBe(true);
      const after = c.items();
      expect(after[0]).toMatchObject({ key: "p:other-1", syloReaction: "🎉" });
      expect(after.slice(1).every((item, index) => item === before[index + 1])).toBe(true);
    });
  });

  it("says which turn wrote each of your Sylo's messages, while it is written and once it is whole, and which run", () => {
    const c = chat();
    open(c);
    c.feed({ type: "delta", messageId: "m-1", text: "On", turn: "turn-1", thread: "side-1" });
    c.feed({ type: "delta", messageId: "m-2", text: "Found", runId: "run-1" });
    c.feed({ type: "delta", messageId: "m-3", text: "Paused" });
    expect(c.items()).toEqual([
      { kind: "sylo", key: "s:m-1", text: "On", isStreaming: true, thread: "side-1", turn: "turn-1" },
      { kind: "sylo", key: "s:m-2", text: "Found", isStreaming: true, runId: "run-1" },
      { kind: "sylo", key: "s:m-3", text: "Paused", isStreaming: true },
    ]);
    c.feed(
      { type: "message", seq: 1, at: AT, from: "sylo", text: "On it", messageId: "m-1", turn: "turn-1", thread: "side-1" },
      { type: "message", seq: 2, at: AT, from: "sylo", text: "Found three", messageId: "m-2", runId: "run-1" },
      { type: "message", seq: 3, at: AT, from: "sylo", text: "Paused your routines", messageId: "m-3" },
    );
    expect(c.items()).toEqual([
      { kind: "sylo", key: "s:m-1", text: "On it", isStreaming: false, seq: 1, at: AT, thread: "side-1", turn: "turn-1" },
      { kind: "sylo", key: "s:m-2", text: "Found three", isStreaming: false, seq: 2, at: AT, runId: "run-1" },
      { kind: "sylo", key: "s:m-3", text: "Paused your routines", isStreaming: false, seq: 3, at: AT },
    ]);
  });

  it("takes a message's turn from the message itself: one replayed with no name has none, whatever its deltas said", () => {
    const c = chat();
    open(c);
    c.feed({ type: "delta", messageId: "m-1", text: "On", turn: "turn-1" });
    c.feed({ type: "message", seq: 1, at: AT, from: "sylo", text: "On it", messageId: "m-1" });
    expect(c.items()).toEqual([{ kind: "sylo", key: "s:m-1", text: "On it", isStreaming: false, seq: 1, at: AT }]);
  });
});

describe("the documents under a message", () => {
  const Id = "report".padEnd(22, "-");
  const ref = (over: Record<string, unknown> = {}) => ({
    id: Id,
    kind: "document" as const,
    format: "md" as const,
    title: "Report",
    version: 1,
    state: "ready" as const,
    excerpt: "# Report\n\nWords.",
    bytes: 17,
    at: "2026-10-16T09:00:00.000Z",
    changedAt: "2026-10-16T09:04:12.000Z",
    kept: false,
    ...over,
  });
  const opened = () => {
    const c = chat();
    c.run(() => c.session.connected());
    c.feed({ type: "welcome", minor: 33, latestSeq: 0, serverMinor: 33 }, { type: "presence", state: "idle", since: AT }, { type: "pong" });
    return c;
  };
  const sylo = (artifacts?: unknown): ServerFrame =>
    ({ type: "message", seq: 1, at: AT, from: "sylo", messageId: "m-1", text: "Here is the report.", ...(artifacts ? { artifacts } : {}) }) as ServerFrame;

  it("carries a message's documents on its item, and none on one without", () => {
    const c = opened();
    c.feed(sylo([ref()]), { type: "message", seq: 2, at: AT + 1, from: "sylo", messageId: "m-2", text: "Anything else?" });
    const [first, second] = c.items();
    expect(first).toMatchObject({ kind: "sylo", artifacts: [{ id: Id, title: "Report", version: 1 }] });
    expect(second).not.toHaveProperty("artifacts");
  });

  it("shows a document as it stands now: a later version of it replaces the one the message carried, an older one does not", () => {
    const c = opened();
    c.feed(sylo([ref()]));
    const before = c.items()[0];
    c.feed({ type: "artifact", artifact: ref({ version: 2, title: "Report, revised", kept: true }) });
    const now = c.items()[0];
    expect(now).not.toBe(before);
    expect(now).toMatchObject({ artifacts: [{ version: 2, title: "Report, revised", kept: true }] });
    c.feed({ type: "artifact", artifact: ref({ version: 1, title: "stale" }) });
    expect(c.items()[0]).toMatchObject({ artifacts: [{ version: 2, title: "Report, revised" }] });
  });

  it("builds the same row again while nothing about its documents changed", () => {
    const c = opened();
    c.feed(sylo([ref()]));
    expect(c.items()[0]).toBe(c.items()[0]);
  });

  it("marks a document gone when your Sylo says so, and keeps it gone", () => {
    const c = opened();
    c.feed(sylo([ref()]));
    c.feed({ type: "artifact_gone", id: Id });
    expect(c.items()[0]).toMatchObject({ goneArtifacts: [Id] });
    expect(c.thread.documents).toEqual([]);
    c.feed({ type: "artifact", artifact: ref({ version: 3 }) });
    expect(c.items()[0]).toMatchObject({ goneArtifacts: [Id] });
  });

  it("shows a document moved to Trash as gone until it is put back (doc_trash)", () => {
    const c = opened();
    c.feed(sylo([ref()]));
    c.feed({ type: "artifact", artifact: ref({ trashed: 5 }) });
    expect(c.items()[0]).toMatchObject({ goneArtifacts: [Id] });
    expect(c.thread.documents).toEqual([]);
    c.feed({ type: "artifact", artifact: ref() });
    expect(c.items()[0]).not.toHaveProperty("goneArtifacts");
    expect(c.thread.documents.map((each) => each.id)).toEqual([Id]);
  });

  it("knows the documents of a library page that hang under no message here, the latest change first", () => {
    const c = opened();
    c.run(() => c.session.listArtifacts("list-1"));
    c.feed({
      type: "artifacts_page",
      requestId: "list-1",
      artifacts: [ref({ id: "newer".padEnd(22, "-"), title: "Newer", changedAt: "2026-10-16T10:00:00.000Z" }), ref()],
    });
    expect(c.thread.documents.map((d) => d.title)).toEqual(["Newer", "Report"]);
    expect(c.items()).toEqual([]);
  });
});

describe("a card from the moment its document is ready (client protocol, rules 432, 433 and 444)", () => {
  const Doc = "page".padEnd(22, "-");
  const AtIso = new Date(AT).toISOString();
  const page = (seq: number | undefined, version = 1): ArtifactRef => ({
    id: Doc,
    kind: "document",
    format: "md",
    title: "How it works",
    version,
    state: "ready",
    excerpt: `Version ${version}`,
    bytes: 12,
    at: AtIso,
    changedAt: AtIso,
    kept: false,
    runId: "r1",
    ...(seq === undefined ? {} : { seq }),
  });
  const opener = { type: "message", seq: 1, at: AT, from: "sylo", text: "On it, writing that page.", messageId: "m-1", runId: "r1" } as const;
  const cards = (c: ReturnType<typeof chat>) =>
    c.items().map((item) => (item.kind === "sylo" ? (item.artifacts ?? []).map((ref) => `${ref.id}@${ref.version}`) : []));
  const frameOf = (c: ReturnType<typeof chat>, seq: number) => c.thread.keepable(50, 50).frames.find((frame) => frame.seq === seq);

  it("hangs the card on the message its seq names when the document arrives, and keeps it there", () => {
    const c = chat();
    open(c);
    c.feed(opener);
    expect(cards(c)).toEqual([[]]);
    c.feed({ type: "artifact", artifact: page(1) });
    expect(cards(c)).toEqual([[`${Doc}@1`]]);
    expect(frameOf(c, 1)).toMatchObject({ artifacts: [{ id: Doc, seq: 1 }] });
  });

  it("draws no second card under a later message that carries the reference at the opener's seq", () => {
    const c = chat();
    open(c);
    c.feed(opener, { type: "artifact", artifact: page(1) });
    c.feed({ type: "message", seq: 2, at: AT + 1, from: "sylo", text: "Here is your page.", messageId: "m-2", runId: "r1", artifacts: [page(1)] });
    expect(cards(c)).toEqual([[`${Doc}@1`], []]);
    expect(frameOf(c, 2)).not.toHaveProperty("artifacts");
  });

  it("hangs a card a later message carries for an earlier one when that one has not got it", () => {
    const c = chat();
    open(c);
    c.feed(opener);
    c.feed({ type: "message", seq: 2, at: AT + 1, from: "sylo", text: "Here is your page.", messageId: "m-2", runId: "r1", artifacts: [page(1)] });
    expect(cards(c)).toEqual([[`${Doc}@1`], []]);
  });

  it("shows a later version on the same card", () => {
    const c = chat();
    open(c);
    c.feed(opener, { type: "artifact", artifact: page(1) }, { type: "artifact", artifact: page(1, 2) });
    expect(cards(c)).toEqual([[`${Doc}@2`]]);
  });

  it("changes nothing for a reference the message at its seq already carries", () => {
    const c = chat();
    open(c);
    c.feed({ ...opener, artifacts: [page(1)] });
    const frame = frameOf(c, 1);
    c.feed({ type: "artifact", artifact: page(1) });
    expect(frameOf(c, 1)).toBe(frame);
  });

  it("hangs nothing for a reference with no seq, or one a library page brings", () => {
    const c = chat();
    open(c);
    c.feed(opener, { type: "artifact", artifact: page(undefined) });
    expect(cards(c)).toEqual([[]]);
  });
});

describe("deleted messages", () => {
  const conversation: ServerFrame[] = [
    { type: "message", seq: 1, at: AT, from: "person", text: "Find a dentist", clientMessageId: "other-1" },
    { type: "message", seq: 2, at: AT, from: "sylo", text: "Two near you.", messageId: "m-2" },
    { type: "message", seq: 3, at: AT, from: "person", text: "Thanks", clientMessageId: "other-3" },
  ];
  const texts = (c: ReturnType<typeof chat>, deleting?: ReadonlySet<number>) =>
    c.thread.items(c.session.pending, undefined, deleting).map((item) => (item.kind === "gap" ? "gap" : item.text));

  it("hides a message at once while its deletion is asked, and brings it back if the ask is let go", () => {
    const c = chat();
    open(c);
    c.feed(...conversation);
    expect(texts(c, new Set([2]))).toEqual(["Find a dentist", "Thanks"]);
    expect(texts(c, new Set())).toEqual(["Find a dentist", "Two near you.", "Thanks"]);
  });

  it("drops a message when your Sylo says it is deleted, its reaction with it, and keeps the others", () => {
    const c = chat();
    open(c);
    c.feed(...conversation, { type: "reaction", seq: 2, at: AT, emoji: "❤️" });
    c.feed({ type: "message_deleted", seq: 4, at: AT, message: 2 });
    expect(texts(c)).toEqual(["Find a dentist", "Thanks"]);
    expect(c.thread.lastSeq).toBe(4);
  });

  it("never shows a deleted message again, whether a replay brings it or the history lags", () => {
    const c = chat();
    open(c);
    c.feed(...conversation, { type: "message_deleted", seq: 4, at: AT, message: 1 });
    c.feed(conversation[0] as ServerFrame);
    expect(texts(c)).toEqual(["Two near you.", "Thanks"]);
  });

  it("starts the deleted over when your Sylo's transcript is reset", () => {
    const c = chat();
    open(c);
    c.feed(...conversation, { type: "message_deleted", seq: 4, at: AT, message: 1 });
    c.run(() => c.session.disconnected());
    c.run(() => c.session.connected());
    c.feed({ type: "welcome", minor: 0, latestSeq: 0 });
    c.feed(conversation[0] as ServerFrame);
    expect(texts(c)).toEqual(["Find a dentist"]);
  });

  it("deletes the person's own message that is acknowledged but not yet committed", () => {
    const c = chat();
    open(c);
    c.run(() => c.session.send("Five"));
    c.feed({ type: "ack", clientMessageId: "msg-1", seq: 5, at: AT });
    expect(texts(c)).toEqual(["Five"]);
    c.feed({ type: "message_deleted", seq: 6, at: AT, message: 5 });
    expect(texts(c)).toEqual([]);
    c.feed({ type: "message", seq: 5, at: AT, from: "person", text: "Five", clientMessageId: "msg-1" });
    expect(texts(c)).toEqual([]);
  });

  it("keeps the words of what was deleted, with its id, for a reply that quotes it", () => {
    const c = chat();
    open(c);
    c.feed(...conversation);
    expect(c.thread.deletedMessages).toEqual([]);
    c.feed({ type: "message_deleted", seq: 4, at: AT, message: 2 }, { type: "message_deleted", seq: 5, at: AT, message: 3 });
    expect(c.thread.deletedMessages).toEqual([
      { id: "m-2", words: "Two near you." },
      { id: "other-3", words: "Thanks" },
    ]);
  });

  it("moves the gap marker that stood before a deleted message to the next one", () => {
    const c = chat();
    c.run(() => c.session.connected());
    c.feed(
      { type: "welcome", minor: 0, latestSeq: 300 },
      { type: "message", seq: 101, at: AT, from: "sylo", text: "From the replay", messageId: "m-101" },
      { type: "message", seq: 102, at: AT, from: "person", text: "After it", clientMessageId: "c-102" },
    );
    expect(c.items()[0]).toEqual({ kind: "gap", key: "gap:101", missing: 100 });
    c.feed({ type: "message_deleted", seq: 301, at: AT, message: 101 });
    expect(c.items().map((item) => (item.kind === "gap" ? item.key : item.text))).toEqual(["gap:102", "After it"]);
  });
});
