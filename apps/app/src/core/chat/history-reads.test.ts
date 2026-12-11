import { encodeServerFrame } from "@sylo/protocol/client/codec";
import type { AroundMessage, MessagesPageFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { ChatSession, type Step } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import { EACH_SIDE, forgetOpened, type HistoryMemory, KEEP_ROWS, nothingKept, planRead, takePage } from "./history-reads.ts";
import { Thread } from "./thread.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);

/** A thread after a sync that replayed seq 301 to 305 of a conversation that goes back to 1: everything before 301 is kept, not shown. */
function synced(top = 305) {
  const session = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "id" });
  const thread = new Thread(() => AT);
  const feed = (...frames: ServerFrame[]): void => {
    for (const frame of frames) {
      const before = session.pending;
      const step: Step = session.received(encodeServerFrame(frame));
      thread.apply(step.events, before);
    }
  };
  const before = session.pending;
  thread.apply(session.connected().events, before);
  feed({ type: "welcome", minor: 0, latestSeq: top }, { type: "presence", state: "idle", since: AT });
  for (let seq = top - 4; seq <= top; seq += 1) {
    feed(line(seq));
  }
  feed({ type: "pong" });
  const memory: HistoryMemory = { exhausted: new Set(), opened: new Set(), more: { before: false, after: false } };
  return { thread, memory };
}

function line(seq: number): ServerFrame {
  return {
    type: "message",
    seq,
    at: AT + seq,
    from: seq % 2 === 0 ? "sylo" : "person",
    text: `line ${seq}`,
    ...(seq % 2 === 0 ? { messageId: `m-${seq}` } : { clientMessageId: `c-${seq}` }),
  } as ServerFrame;
}

function around(from: number, to: number, more: { before: boolean; after: boolean }): MessagesPageFrame {
  const messages: AroundMessage[] = [];
  for (let seq = from; seq <= to; seq += 1) {
    messages.push(
      (seq % 2 === 0
        ? { seq, at: AT + seq, from: "sylo", text: `line ${seq}`, messageId: `m-${seq}` }
        : { seq, at: AT + seq, from: "person", text: `line ${seq}`, clientMessageId: `c-${seq}` }) as AroundMessage,
    );
  }
  return { type: "messages_page", requestId: "r", messages, found: true, moreBefore: more.before, moreAfter: more.after };
}

const texts = (thread: Thread) => thread.items([]).flatMap((item) => ("text" in item ? [item.text] : []));

describe("reading further back", () => {
  it("shows only what the sync replayed until an earlier page is read", () => {
    const { thread } = synced();
    expect(texts(thread)).toEqual(["line 301", "line 302", "line 303", "line 304", "line 305"]);
    expect(thread.edge(undefined, "oldest")).toBe(301);
  });

  it("asks for the page before the oldest message shown, and joins it above", () => {
    const { thread, memory } = synced();
    const planned = planRead({ kind: "earlier" }, thread, memory);
    expect(planned).toEqual({ seq: 301, thread: undefined, before: EACH_SIDE, after: 0 });
    const result = takePage({ kind: "earlier" }, undefined, around(281, 301, { before: true, after: true }), thread, memory);
    expect(result).toBe("added");
    expect(texts(thread)[0]).toBe("line 281");
    expect(texts(thread)).toHaveLength(25);
    expect(thread.edge(undefined, "oldest")).toBe(281);
  });

  it("ends at the start of the conversation and asks no more", () => {
    const { thread, memory } = synced();
    takePage({ kind: "earlier" }, undefined, around(201, 301, { before: false, after: true }), thread, memory);
    expect(planRead({ kind: "earlier" }, thread, memory)).toBe("end");
  });

  it("a page with nothing in it is not kept", () => {
    const { thread, memory } = synced();
    const empty: MessagesPageFrame = { type: "messages_page", requestId: "r", messages: [], found: false, moreBefore: false, moreAfter: false };
    expect(takePage({ kind: "earlier" }, undefined, empty, thread, memory)).toBe("gone");
  });
});

describe("the newest page of a side thread that nothing is held of", () => {
  it("asks for the newest messages of that thread, with no message to be around", () => {
    const { thread, memory } = synced();
    expect(planRead({ kind: "latest", thread: "side-1" }, thread, memory)).toEqual({
      seq: undefined,
      newest: true,
      thread: "side-1",
      before: EACH_SIDE,
      after: 0,
    });
  });

  it("holds the page below the sync's messages and shows the thread from it", () => {
    const { thread, memory } = synced();
    expect(thread.edge("side-1", "newest")).toBeUndefined();
    const result = takePage({ kind: "latest", thread: "side-1" }, "side-1", around(21, 30, { before: true, after: false }), thread, memory);
    expect(result).toBe("added");
    expect(thread.edge("side-1", "oldest")).toBe(21);
    expect(thread.edge("side-1", "newest")).toBe(30);
    // the main thread is unmoved
    expect(thread.edge(undefined, "oldest")).toBe(301);
    // more of it lies before: the ordinary earlier read goes on from here
    expect(planRead({ kind: "earlier", thread: "side-1" }, thread, memory)).toEqual({ seq: 21, thread: "side-1", before: EACH_SIDE, after: 0 });
  });

  it("a thread the record says is `gone` is not read again on this connection, and is read again when a message of it arrives or a connection begins", () => {
    const { thread, memory } = synced();
    expect(nothingKept({ kind: "latest", thread: "side-1" }, memory)).toBe("gone");
    expect(planRead({ kind: "latest", thread: "side-1" }, thread, memory)).toBe("end");
    // another thread's is not marked
    expect(planRead({ kind: "latest", thread: "side-2" }, thread, memory)).toMatchObject({ newest: true, thread: "side-2" });
    // a message of another thread does not lift it; a message of this one does
    expect(forgetOpened(memory, ["side-2", undefined])).toBe(false);
    expect(planRead({ kind: "latest", thread: "side-1" }, thread, memory)).toBe("end");
    expect(forgetOpened(memory, ["side-1"])).toBe(true);
    expect(planRead({ kind: "latest", thread: "side-1" }, thread, memory)).toMatchObject({ newest: true, thread: "side-1" });
    nothingKept({ kind: "latest", thread: "side-1" }, memory);
    expect(forgetOpened(memory, undefined)).toBe(true);
    expect(planRead({ kind: "latest", thread: "side-1" }, thread, memory)).toMatchObject({ newest: true });
  });

  it("an empty page that carries no `gone` is not nothing kept: it is asked again later, and the thread is not marked", () => {
    const { thread, memory } = synced();
    const empty: MessagesPageFrame = { type: "messages_page", requestId: "r", messages: [], found: false, moreBefore: false, moreAfter: false };
    expect(takePage({ kind: "latest", thread: "side-1" }, "side-1", empty, thread, memory)).toBe("later");
    expect(planRead({ kind: "latest", thread: "side-1" }, thread, memory)).toMatchObject({ newest: true, thread: "side-1" });
    expect(memory.exhausted.has("side-1")).toBe(false);
  });

  it("the main thread is read the same way, without a thread, and marked as the main thread", () => {
    const { thread, memory } = synced();
    expect(planRead({ kind: "latest" }, thread, memory)).toEqual({ seq: undefined, newest: true, thread: undefined, before: EACH_SIDE, after: 0 });
    nothingKept({ kind: "latest" }, memory);
    expect(planRead({ kind: "latest" }, thread, memory)).toBe("end");
    expect(memory.opened.has("")).toBe(true);
  });

  it("a page read that leaves rows the chat does not draw still counts as the newest page read: no loop of the same read", () => {
    const { thread, memory } = synced();
    takePage({ kind: "latest", thread: "side-1" }, "side-1", around(21, 30, { before: true, after: false }), thread, memory);
    expect(planRead({ kind: "latest", thread: "side-1" }, thread, memory)).toBe("end");
  });

  it("a thread whose whole record fits the page is marked as read to its start", () => {
    const { thread, memory } = synced();
    takePage({ kind: "latest", thread: "side-1" }, "side-1", around(21, 30, { before: false, after: false }), thread, memory);
    expect(planRead({ kind: "earlier", thread: "side-1" }, thread, memory)).toBe("end");
  });
});

describe("a window around an old message", () => {
  it("shows the run in place of the live end, then grows both ways", () => {
    const { thread, memory } = synced();
    expect(takePage({ kind: "window", seq: 250 }, undefined, around(230, 270, { before: true, after: true }), thread, memory)).toBe("added");
    expect(thread.window).toEqual({ thread: undefined, lo: 230, hi: 270 });
    expect(texts(thread)[0]).toBe("line 230");
    expect(texts(thread).at(-1)).toBe("line 270");
    expect(texts(thread)).not.toContain("line 305");

    expect(planRead({ kind: "earlier" }, thread, memory)).toEqual({ seq: 230, thread: undefined, before: EACH_SIDE, after: 0 });
    takePage({ kind: "earlier" }, undefined, around(210, 230, { before: true, after: true }), thread, memory);
    expect(thread.window?.lo).toBe(210);

    expect(planRead({ kind: "newer" }, thread, memory)).toEqual({ seq: 270, thread: undefined, before: 0, after: EACH_SIDE });
    takePage({ kind: "newer" }, undefined, around(270, 290, { before: true, after: true }), thread, memory);
    expect(thread.window?.hi).toBe(290);
  });

  it("joins the live end when a page after it meets the rows the sync brought", () => {
    const { thread, memory } = synced();
    takePage({ kind: "window", seq: 285 }, undefined, around(280, 295, { before: true, after: true }), thread, memory);
    takePage({ kind: "newer" }, undefined, around(295, 301, { before: true, after: true }), thread, memory);
    expect(thread.window).toBeUndefined();
    expect(texts(thread)[0]).toBe("line 280");
    expect(texts(thread).at(-1)).toBe("line 305");
    expect(planRead({ kind: "newer" }, thread, memory)).toBe("end");
  });

  it("a window that already touches the live end is not a window", () => {
    const { thread, memory } = synced();
    takePage({ kind: "window", seq: 295 }, undefined, around(290, 303, { before: true, after: false }), thread, memory);
    expect(thread.window).toBeUndefined();
    expect(texts(thread)[0]).toBe("line 290");
  });

  it("closing the window brings the live end back", () => {
    const { thread, memory } = synced();
    takePage({ kind: "window", seq: 250 }, undefined, around(230, 270, { before: true, after: true }), thread, memory);
    thread.closeWindow();
    expect(thread.window).toBeUndefined();
    expect(texts(thread)).toEqual(["line 301", "line 302", "line 303", "line 304", "line 305"]);
  });
});

describe("far from where the reader is", () => {
  const Top = 4000;
  /** Reads earlier pages (each its 20 messages) until `pages` have been taken. */
  const readUp = (thread: Thread, memory: HistoryMemory, pages: number) => {
    for (let n = 0; n < pages; n += 1) {
      const planned = planRead({ kind: "earlier" }, thread, memory);
      if (typeof planned === "string") {
        return;
      }
      const seq = planned.seq ?? 0;
      takePage({ kind: "earlier" }, undefined, around(Math.max(1, seq - EACH_SIDE), seq, { before: seq - EACH_SIDE > 1, after: true }), thread, memory);
    }
  };

  it("reading up the live view lets the newest rows go once more than KEEP_ROWS are shown, and asks for them again on the way down", () => {
    const { thread, memory } = synced(Top);
    readUp(thread, memory, 60);
    expect(texts(thread)).toHaveLength(5 + 60 * EACH_SIDE);
    expect(thread.window).toBeUndefined();
    readUp(thread, memory, 30);
    const shown = texts(thread);
    expect(shown).toHaveLength(KEEP_ROWS);
    // the oldest end kept, the live end let go: a window from the oldest row, the sync's rows held but not shown
    expect(shown[0]).toBe(`line ${Top - 4 - 90 * EACH_SIDE}`);
    expect(shown).not.toContain(`line ${Top}`);
    expect(thread.window).toEqual({ thread: undefined, lo: Top - 4 - 90 * EACH_SIDE, hi: Top - 4 - 90 * EACH_SIDE + KEEP_ROWS - 1 });
    expect(memory.more).toEqual({ before: true, after: true });
    // the next page up goes on from the oldest row, and the length holds
    readUp(thread, memory, 3);
    expect(texts(thread)).toHaveLength(KEEP_ROWS);
    expect(thread.window?.lo).toBe(Top - 4 - 93 * EACH_SIDE);
    // back down: the rows after the window are asked for, one page at a time
    const next = planRead({ kind: "newer" }, thread, memory);
    expect(next).toEqual({ seq: thread.window?.hi, thread: undefined, before: 0, after: EACH_SIDE });
  });

  it("reading on down a window lets the oldest rows go, and the way up is open again", () => {
    const { thread, memory } = synced(Top);
    takePage({ kind: "window", seq: 500 }, undefined, around(480, 520, { before: true, after: true }), thread, memory);
    for (let n = 0; n < 80; n += 1) {
      const planned = planRead({ kind: "newer" }, thread, memory);
      if (typeof planned === "string") {
        break;
      }
      const seq = planned.seq ?? 0;
      takePage({ kind: "newer" }, undefined, around(seq, seq + EACH_SIDE, { before: true, after: true }), thread, memory);
    }
    expect(texts(thread)).toHaveLength(KEEP_ROWS);
    expect(thread.window?.hi).toBe(520 + 80 * EACH_SIDE);
    expect(thread.window?.lo).toBe(520 + 80 * EACH_SIDE - KEEP_ROWS + 1);
    expect(memory.more.before).toBe(true);
    expect(planRead({ kind: "earlier" }, thread, memory)).toEqual({ seq: thread.window?.lo, thread: undefined, before: EACH_SIDE, after: 0 });
  });

  it("a thread that stays under KEEP_ROWS is not cut", () => {
    const { thread, memory } = synced(Top);
    readUp(thread, memory, 70);
    expect(texts(thread)).toHaveLength(5 + 70 * EACH_SIDE);
    expect(thread.window).toBeUndefined();
  });
});
