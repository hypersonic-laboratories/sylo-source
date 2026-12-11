// Your Sylo's helpers for one chat, driven the way the app drives them: src/core's real chat store over a socket that never touches the
// network, the run book linked to it as a session links it, and ./model.ts read for the chat on screen. What a person would read, and what
// a press reaches (a word aimed at one helper, a stop), is read from the frames the socket was sent.
import { decodeClientFrame, encodeServerFrame, OWN_SPEECH } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { SocketLike } from "../../core/chat/connection";
import { ChatStore } from "../../core/chat/store";
import { attach, endLive } from "../chat/live-chat";
import { linkRuns, stopRun, useRuns } from "../things/run-link";
import type { GoingRun } from "../things/runs";
import { countWords, doneToday, type Extras, elapsed, type Helper, helpersFor, NO_HELPERS, NO_TOLD, sentence, span, tally } from "./model";
import { chatKey, useTasksSheet } from "./sheet";
import { taskIn } from "./task";

const AT = Date.UTC(2026, 9, 12, 14, 41, 0);
const MIN = 60_000;
const SIDE = "side-gift";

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
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame, OWN_SPEECH) });
  }
}

const start = (runId: string, title: string, ago: number, thread?: string): ServerFrame => ({
  type: "run_start",
  runId,
  title,
  at: AT - ago,
  ...(thread === undefined ? {} : { thread }),
});
const stepOf = (runId: string, stepId: string, label: string, ago: number, state: "running" | "done" = "done"): ServerFrame => ({
  type: "run_step",
  runId,
  stepId,
  state,
  label,
  at: AT - ago,
});
const waits = (runId: string): ServerFrame => ({ type: "run_update", runId, state: "waiting" });
const wrote = (runId: string, seq: number, text: string, ago = 0): ServerFrame => ({
  type: "message",
  seq,
  at: AT - ago,
  from: "sylo",
  messageId: `m-${seq}`,
  runId,
  text,
});

let unlinks: (() => void)[] = [];

afterEach(() => {
  for (const unlink of unlinks) unlink();
  unlinks = [];
  endLive();
});

/** A connected session whose Sylo holds `holds`; the book is read as the screens read it. */
async function signIn(...holds: ServerFrame[]) {
  const sockets: FakeSocket[] = [];
  let next = 0;
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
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
  socket.receive({ type: "welcome", minor: 3, latestSeq: 0 }, { type: "presence", state: "working", since: AT }, ...holds, { type: "pong" });
  unlinks.push(
    attach(store, () => {}, "user-1"),
    linkRuns(store, () => AT),
  );
  const helpers = (thread: string | null) => {
    const { book, written } = useRuns.getState();
    return helpersFor(book, written, thread, NO_TOLD);
  };
  return { socket, helpers, receive: (...frames: ServerFrame[]) => socket.receive(...frames) };
}

describe("a chat's helpers", () => {
  test("each chat has its own: the main chat's are never the side chat's", async () => {
    const { helpers } = await signIn(
      start("a", "Finding flights", 5 * MIN),
      start("b", "Finding hotels", 4 * MIN),
      start("c", "Finding a scarf", 2 * MIN, SIDE),
    );
    expect(helpers(null).working.map((h) => h.title)).toEqual(["Finding flights", "Finding hotels"]);
    expect(helpers(SIDE).working.map((h) => h.title)).toEqual(["Finding a scarf"]);
    expect(helpers("side-other")).toBe(NO_HELPERS);
    expect(tally(helpers(null))).toEqual({ working: 2, asking: 0, finished: 0 });
  });

  test("a helper that works says what it is doing now, and its log runs oldest first with the line it is on last", async () => {
    const { helpers } = await signIn(
      start("a", "finding flights to Lisbon", 11 * MIN),
      stepOf("a", "s1", "I started looking at flights.", 11 * MIN),
      stepOf("a", "s2", "i found 14 flights", 9 * MIN),
      stepOf("a", "s3", "I’m comparing baggage fees…", 40_000, "running"),
    );
    const [h] = helpers(null).working;
    expect(h.title).toBe("Finding flights to Lisbon");
    expect(h.state).toBe("working");
    expect(h.doing).toBe("I’m comparing baggage fees");
    expect(h.log.map((l) => l.text)).toEqual(["I started looking at flights", "I found 14 flights", "I’m comparing baggage fees"]);
    expect(h.log.map((l) => l.now === true)).toEqual([false, false, true]);
    expect(elapsed(h, AT)).toBe("11 min");
  });

  test("a helper carries the number its run says, and none when the run says none", async () => {
    const { helpers } = await signIn(start("a", "Finding flights", 5 * MIN), start("b", "Finding hotels", 4 * MIN), {
      type: "run_update",
      runId: "a",
      state: "running",
      progress: 40,
    });
    expect(helpers(null).working.map((h) => [h.id, h.progress])).toEqual([
      ["a", 40],
      ["b", undefined],
    ]);
  });

  test("a helper that has told no step has started, and says so", async () => {
    const { helpers } = await signIn(start("a", "Booking the dentist", 90_000));
    const [h] = helpers(null).working;
    expect(h.doing).toBe("Working on it");
    expect(h.log).toEqual([{ id: "start", at: AT - 90_000, text: "I started on it" }]);
  });

  test("a helper that waits on you is asking, and its question is the last thing it wrote in the chat", async () => {
    const { helpers } = await signIn(start("a", "Booking Saturday dinner", 7 * MIN), waits("a"), wrote("a", 1, "Which would you like, 7:30 or 9:00?", 50_000));
    const [h] = helpers(null).working;
    expect(h.state).toBe("asking");
    expect(h.question).toBe("Which would you like, 7:30 or 9:00?");
    expect(h.doing).toBe("I need you to answer something");
    expect(tally(helpers(null)).asking).toBe(1);
    expect(countWords(tally(helpers(null)))).toBe("A background task needs you");
  });

  test("a helper that waits on you is listed first, the rest in the order they were started", async () => {
    const { helpers } = await signIn(
      start("a", "Finding flights", 9 * MIN),
      start("b", "Finding hotels", 8 * MIN),
      start("c", "Booking Saturday dinner", 7 * MIN),
      waits("c"),
      wrote("c", 1, "Which would you like?", 50_000),
    );
    expect(helpers(null).working.map((h) => h.title)).toEqual(["Booking Saturday dinner", "Finding flights", "Finding hotels"]);
  });

  test("the sheet's state lives outside the screen: whether it is open, and for which chat, survives anything that rebuilds the chat", () => {
    const sheet = useTasksSheet;
    sheet.getState().show("main");
    // what a reconnect does to the screen: nothing here is held by it, so reading again finds all of it
    expect(sheet.getState()).toMatchObject({ at: "main" });
    expect(chatKey(null)).toBe("main");
    expect(chatKey(SIDE)).toBe(SIDE);
    sheet.getState().hide();
    expect(sheet.getState()).toMatchObject({ at: null });
  });

  test("a helper that ends moves to Done with what it wrote; a stopped one says so and shows no result", async () => {
    const { helpers, receive } = await signIn(
      start("a", "Checking visa rules", 12 * MIN),
      start("b", "Finding a taxi", 5 * MIN),
      start("c", "Reading mail", 4 * MIN),
    );
    receive(
      wrote("a", 1, "You don’t need a visa. A US passport gets you 90 days without one. It must be valid for 3 months.", 1000),
      { type: "run_end", runId: "a", outcome: "done", at: AT },
      { type: "run_end", runId: "b", outcome: "stopped", at: AT },
      { type: "run_end", runId: "c", outcome: "failed", at: AT },
    );
    const { working, finished } = helpers(null);
    expect(working).toEqual([]);
    const by = Object.fromEntries(finished.map((h) => [h.id, h]));
    expect(by.a.state).toBe("done");
    expect(by.a.summary).toBe("You don’t need a visa.");
    expect(by.a.result).toMatch(/^You don’t need a visa\. A US passport/);
    expect(elapsed(by.a, AT)).toBe("12 min");
    expect(by.b.state).toBe("stopped");
    expect(by.b.doing).toBe("Stopped");
    expect(by.b.result).toBeUndefined();
    expect(by.c.state).toBe("failed");
    expect(tally(helpers(null))).toEqual({ working: 0, asking: 0, finished: 3 });
  });

  test("a helper the account's limit stopped says which limit, on its row and its task's card; any other failure says it couldn't finish", async () => {
    const { helpers, receive } = await signIn(
      start("w", "Comparing robot vacuums", 6 * MIN),
      start("d", "Finding flights", 5 * MIN),
      start("f", "Reading mail", 4 * MIN),
    );
    receive(
      { type: "run_end", runId: "w", outcome: "failed", at: AT, reason: "sparks_out" },
      { type: "run_end", runId: "d", outcome: "failed", at: AT, reason: "day_limit" },
      { type: "run_end", runId: "f", outcome: "failed", at: AT },
    );
    const by = Object.fromEntries(helpers(null).finished.map((h) => [h.id, h]));
    expect(by.w).toMatchObject({ state: "failed", doing: "I ran out of this week’s Sparks" });
    expect(by.d).toMatchObject({ state: "failed", doing: "I reached my limit for today" });
    expect(by.f).toMatchObject({ state: "failed", doing: "I couldn’t finish this" });
    const { book, written } = useRuns.getState();
    expect(taskIn(book, written, "w", new Map())?.now).toBe("I ran out of this week’s Sparks");
    expect(taskIn(book, written, "d", new Map())?.now).toBe("I reached my limit for today");
    expect(taskIn(book, written, "f", new Map())?.now).toBe("I couldn’t finish this");
  });

  test("the members the helpers wire adds win over the chat's words once the run book carries them", async () => {
    const { helpers } = await signIn(start("a", "Booking Saturday dinner", 7 * MIN), waits("a"), wrote("a", 1, "an older message", 50_000));
    const { book, written } = useRuns.getState();
    const run = { ...(book.going[0] as GoingRun), question: "7:30 or 9:00?" } as GoingRun & Extras;
    const [h] = helpersFor({ going: [run], ended: [] }, written, null).working;
    expect(h.question).toBe("7:30 or 9:00?");
    expect(helpers(null).working[0].question).toBe("an older message");
  });

  test("a helper's own helpers are counted under it and are no items of their own; an import is not a helper", async () => {
    const { book, written } = await signIn(
      start("a", "Finding flights", 5 * MIN),
      start("a1", "Reading Kayak", 4 * MIN),
      start("a2", "Reading TAP", 4 * MIN),
      start("i", "Adding memories", 3 * MIN),
    ).then(() => useRuns.getState());
    const as = (run: GoingRun, more: Extras) => ({ ...run, ...more }) as GoingRun & Extras;
    const going = book.going.map((r) => (r.runId === "a1" || r.runId === "a2" ? as(r, { parent: "a" }) : r.runId === "i" ? as(r, { kind: "import" }) : r));
    const { working } = helpersFor({ going, ended: book.ended }, written, null);
    expect(working.map((h) => [h.id, h.helpers])).toEqual([["a", 2]]);
  });

  test("what you told a helper joins its log, by time, in your words", async () => {
    const { helpers } = await signIn(
      start("a", "Finding flights", 11 * MIN),
      stepOf("a", "s1", "I found 14 flights", 9 * MIN),
      stepOf("a", "s2", "I dropped the red-eyes", 5 * MIN),
    );
    const told = new Map([["a", [{ at: AT - 7 * MIN, text: "Skip the red-eyes please" }]]]);
    const { book, written } = useRuns.getState();
    const log = helpersFor(book, written, null, told).working[0].log;
    expect(log.map((l) => [l.text, l.you === true])).toEqual([
      ["I found 14 flights", false],
      ["Skip the red-eyes please", true],
      ["I dropped the red-eyes", false],
    ]);
    expect(helpers(null).working[0].log.some((l) => l.you)).toBe(false);
  });
});

describe("what a press reaches", () => {
  test("Stop asks once, and the helper shows it is stopping until the chat says it ended", async () => {
    const { socket, helpers, receive } = await signIn(start("a", "Finding flights", 5 * MIN));
    stopRun("a");
    stopRun("a");
    expect(socket.sent.filter((f) => f.type === "stop")).toHaveLength(1);
    expect(helpers(null).working[0].stop).toBe("asked");
    receive({ type: "run_end", runId: "a", outcome: "stopped", at: AT });
    expect(helpers(null).finished[0].state).toBe("stopped");
  });
});

describe("the words", () => {
  test("how long", () => {
    expect(span(400)).toBe("1 s");
    expect(span(40_000)).toBe("40 s");
    expect(span(11 * MIN)).toBe("11 min");
    expect(span(65 * MIN)).toBe("1 h 5 min");
    expect(span(120 * MIN)).toBe("2 h");
  });
  test("a log line reads as a sentence", () => {
    expect(sentence("  reading  reviews of Hotel Santiago… ")).toBe("Reading reviews of Hotel Santiago");
    expect(sentence("")).toBe("");
  });
  test("the sheet's Done today keeps what ended since midnight on this device, and drops the rest", () => {
    const at = (h: number, d = 0) => new Date(2026, 9, 20 - d, h, 0, 0).getTime();
    const one = (id: string, endedAt: number | undefined): Helper => ({
      id,
      title: id,
      state: "done",
      startedAt: at(6, 1),
      ...(endedAt === undefined ? {} : { endedAt }),
      doing: "",
      doingAt: 0,
      log: [],
      stop: "none",
      helpers: 0,
    });
    const finished = [one("a", at(9)), one("b", at(0)), one("c", at(23, 1)), one("d", at(8, 3))];
    expect(doneToday(finished, at(15)).map((h) => h.id)).toEqual(["a", "b"]);
    expect(doneToday([], at(15))).toEqual([]);
  });
  test("the count", () => {
    expect(countWords({ working: 0, asking: 0, finished: 0 })).toBe("No background tasks running");
    expect(countWords({ working: 1, asking: 0, finished: 0 })).toBe("1 background task running");
    expect(countWords({ working: 3, asking: 0, finished: 1 })).toBe("3 background tasks running");
    expect(countWords({ working: 3, asking: 2, finished: 0 })).toBe("2 background tasks need you");
  });
  test("nothing told is nothing", () => {
    expect(NO_TOLD.size).toBe(0);
  });
});
