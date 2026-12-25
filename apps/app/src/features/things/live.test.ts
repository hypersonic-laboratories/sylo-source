// A signed-in build's Things, driven the way the app drives it: src/core's real chat store over a socket that never touches the network,
// the run book linked to it as the session links it (./run-link.ts), the chat's own link for what the composer sends
// (features/chat/live-chat.ts), and the source the designed screens draw (./live-model.ts). What a person would read and what a press
// reaches are read from that source; nothing draws.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { SocketLike } from "@/core/chat/connection";
import { ChatStore } from "../../core/chat/store";
import { REST_MS } from "../chat/cards/rest";
import { slotMode } from "../chat/composer-rules";
import { aimLive, attach, endLive, sendLive, showThread, stopLive } from "../chat/live-chat";
import { dropAim, useRunAim } from "../chat/run-aim";
import { canStopTurn, newMemo, threadItems } from "../chat/thread-map";
import { actsKey, type PageWords, pageNews, takesAct } from "./acts";
import { pageParts, stateWords } from "./derive";
import { type ChatNames, listRead, liveSource, mainChat, unavailableWords, unlinkedSource, unlistedChat, waitingLine } from "./live-model";
import { BOOK_FRAME_MS, type BrowserRecords, flushRuns, linkRuns, liveDoes, stopRun, useRuns } from "./run-link";
import { MAX_ENDED, type PastRun, restored, STOP_GRACE_MS } from "./runs";
import type { ThingsSource } from "./shape";
import { offeredDraft } from "./starters";
import { taskSections } from "./tasks";
import type { Thing } from "./types";

const AT = Date.UTC(2026, 9, 12, 9, 41, 0);
const NAME = "Sylo";
const CHATS: ChatNames = new Map([["side-1", "Lisbon weekend"]]);

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  /** What the other end does the moment a frame reaches it, if a test says. */
  answers: ((frame: ClientFrame) => void) | null = null;

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    this.sent.push(decoded.frame);
    this.answers?.(decoded.frame);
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
    // the screens are given a book whose tasks only read otherwise within a frame (./run-link.ts `BOOK_FRAME_MS`): these tests read it as heard
    flushRuns();
  }

  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

const start = (runId: string, title: string, thread?: string): ServerFrame => ({
  type: "run_start",
  runId,
  title,
  at: AT,
  ...(thread === undefined ? {} : { thread }),
});
const update = (runId: string, state: "running" | "waiting", label?: string): ServerFrame => ({
  type: "run_update",
  runId,
  state,
  ...(label === undefined ? {} : { label }),
});
const end = (runId: string, outcome: "done" | "failed" | "stopped", at = AT): ServerFrame => ({ type: "run_end", runId, outcome, at });
/** A sync's frames: the welcome, what your Sylo holds, and the pong that ends it. */
const sync = (...holds: ServerFrame[]): ServerFrame[] => [
  { type: "welcome", minor: 3, latestSeq: 0 },
  { type: "presence", state: "idle", since: AT },
  ...holds,
  { type: "pong" },
];

let unlinks: (() => void)[] = [];

/** A signed-in session: the chat connected and caught up, its runs linked, and the screens' source read afresh on each call. */
async function signIn(options: { readonly chats?: ChatNames; readonly browsers?: BrowserRecords } = {}) {
  const sockets: FakeSocket[] = [];
  const clock = { now: AT };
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
    now: () => clock.now,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const first = sockets.at(-1) as FakeSocket;
  first.accept();
  first.receive(...sync());
  // the app around the screens: the chat that goes on screen, as the side chats' list puts it there
  const app = { opened: [] as (string | null)[], focused: 0, taken: 0, refused: 0, canOpen: true };
  const does = liveDoes({
    openChat: (thread) => {
      if (!app.canOpen) return false;
      app.opened.push(thread);
      showThread(thread);
      return true;
    },
    focusComposer: () => {
      app.focused += 1;
    },
    taken: () => {
      app.taken += 1;
    },
    refused: () => {
      app.refused += 1;
    },
  });
  unlinks.push(
    attach(store, () => {}, "user-1"),
    linkRuns(store, () => clock.now, undefined, undefined, options.browsers),
  );
  // as the screens' hook builds it (./live.ts), the first read's grace not yet run out
  const source = (): ThingsSource => {
    const runs = useRuns.getState();
    return liveSource({ book: runs.book, written: runs.written, chats: options.chats ?? CHATS, name: NAME, ...listRead(runs, false) }, does);
  };
  const thing = (id: string): Thing => {
    const found = source().things.find((each) => each.id === id);
    if (!found) throw new Error(`no thing ${id} on the list`);
    return found;
  };
  /** The list as a person reads it: what waits on you, what is going and what is done (newest first), by title. */
  const list = () => {
    const things = source().things;
    const titles = (state: Thing["state"]) => things.filter((t) => t.state === state).map((t) => t.title);
    return {
      needs: titles("needs"),
      on: titles("on"),
      watching: titles("watching"),
      done: (taskSections(things).find((section) => section.id === "done")?.things ?? []).map((t) => t.receipt ?? t.title),
    };
  };
  const act = (id: string, which: "stop" | "reply") => {
    const found = source()
      .acts(thing(id))
      .find((each) => each.id === which);
    if (!found) throw new Error(`${id} offers no ${which}`);
    return found;
  };
  /** The frames the app sent of one kind, on every connection. */
  const sent = <T extends ClientFrame["type"]>(type: T) =>
    sockets.flatMap((socket) => socket.sent).filter((frame): frame is Extract<ClientFrame, { type: T }> => frame.type === type);
  /** The connection drops and comes back, your Sylo saying what it still holds. */
  const reconnect = async (...holds: ServerFrame[]) => {
    const before = sockets.length;
    (sockets.at(-1) as FakeSocket).drop(1006);
    store.retryNow();
    await vi.waitFor(() => expect(sockets.length).toBeGreaterThan(before));
    const socket = sockets.at(-1) as FakeSocket;
    socket.accept();
    socket.receive(...sync(...holds));
    return socket;
  };
  return { store, socket: () => sockets.at(-1) as FakeSocket, clock, app, source, thing, list, act, sent, reconnect };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  for (const unlink of unlinks) unlink();
  unlinks = [];
  endLive();
  dropAim();
  vi.useRealTimers();
});

describe("the list, from your Sylo's runs", () => {
  test("a browser run carries its site once it has said one, for its row's letter; a task carries none", async () => {
    const t = await signIn();
    t.socket().receive({ type: "run_start", runId: "b-1", title: "Table at Lume", at: AT, kind: "browser" });
    expect(t.thing("b-1")).toMatchObject({ browser: true });
    expect(t.thing("b-1").site).toBeUndefined();
    t.socket().receive({ type: "run_update", runId: "b-1", state: "running", site: "opentable.com" });
    expect(t.thing("b-1")).toMatchObject({ browser: true, site: "opentable.com" });
    t.socket().receive(start("run-2", "Finding dentists"));
    expect(t.thing("run-2").site).toBeUndefined();
  });

  test("a run starts, says what it is doing, waits on the person, and goes on: each as its own group and words", async () => {
    const t = await signIn();
    expect(t.source().things).toEqual([]);
    expect(t.source().loading).toBe(false);

    t.socket().receive(start("run-1", "Finding dentists"));
    expect(t.list()).toEqual({ needs: [], on: ["Finding dentists"], watching: [], done: [] });
    // a run with no label says nothing it doesn't know: its title, and the chat it is in (and the mark of its kind until it has an emoji)
    expect(t.thing("run-1")).toEqual({
      id: "run-1",
      title: "Finding dentists",
      emoji: "🗂️",
      state: "on",
      chat: { thread: null, name: mainChat(), listed: true },
      steps: [{ id: "run-1-start", label: "Added “Finding dentists”", at: AT, state: "done" }],
      doing: { label: "In progress" },
    });

    t.socket().receive(update("run-1", "running", "Reading reviews"));
    expect(t.thing("run-1").line).toBe("Reading reviews");

    t.socket().receive(update("run-1", "waiting", "Which day works for you?"));
    expect(t.list()).toEqual({ needs: ["Finding dentists"], on: [], watching: [], done: [] });
    expect(t.thing("run-1")).toMatchObject({ state: "needs", line: "Which day works for you?" });

    // waiting with no label: that it waits and where to look, never what for
    t.socket().receive(update("run-1", "waiting"));
    expect(t.thing("run-1").line).toBe(waitingLine());

    t.socket().receive(update("run-1", "running", "Booking Saturday"));
    expect(t.list()).toEqual({ needs: [], on: ["Finding dentists"], watching: [], done: [] });
    expect(t.thing("run-1").line).toBe("Booking Saturday");
  });

  test("a run ends done, failed or stopped: each a receipt in Done with how and when, newest first", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"), start("run-3", "Sorting receipts"));
    t.socket().receive(end("run-1", "done"));
    t.clock.now = AT + 60_000;
    // when it ended is your Sylo's word for it, not when this device heard
    t.socket().receive(end("run-2", "failed", AT + 55_000));
    t.clock.now = AT + 120_000;
    t.socket().receive(end("run-3", "stopped", AT + 120_000));
    expect(t.list()).toEqual({ needs: [], on: [], watching: [], done: ["Stopped: Sorting receipts", "Didn’t finish: Planning Lisbon", "Finding dentists"] });
    expect(t.thing("run-1")).toMatchObject({ state: "done", closedAt: AT });
    expect(t.thing("run-2")).toMatchObject({ state: "failed", closedAt: AT + 55_000 });
    expect(t.thing("run-3")).toMatchObject({ state: "stopped", closedAt: AT + 120_000 });
    // its page says how it ended, in the state's own words, and offers nothing to press but its chat
    expect(stateWords(t.thing("run-2"), AT + 120_000, t.source().words.on)).toMatch(/^Didn’t finish · /);
    expect(t.source().said(t.thing("run-2"))).toBe("It ended without finishing.");
    expect(t.source().said(t.thing("run-1"))).toBeNull();
    for (const id of ["run-1", "run-2", "run-3"]) {
      expect(t.source().acts(t.thing(id))).toEqual([]);
      expect(t.source().openChat(t.thing(id))?.label).toBe("Open chat");
    }
    // and the list says what Done holds
    expect(t.source().words.doneNote).toBe("Finished and stopped, newest first.");
  });

  test("two runs keep the order your Sylo announced them, whichever changes", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"));
    t.socket().receive(update("run-2", "running", "Comparing flights"), update("run-1", "running", "Reading reviews"));
    expect(t.list().on).toEqual(["Finding dentists", "Planning Lisbon"]);
    t.socket().receive(update("run-1", "waiting", "Which day?"));
    expect(t.list()).toEqual({ needs: ["Finding dentists"], on: ["Planning Lisbon"], watching: [], done: [] });
    t.socket().receive(update("run-1", "running"));
    expect(t.list().on).toEqual(["Finding dentists", "Planning Lisbon"]);
  });

  test("a run in a side chat says which, and one whose side chat isn't in the list says so and offers no way there", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Planning Lisbon", "side-1"), start("run-2", "Sorting receipts", "side-9"));
    expect(t.thing("run-1").chat).toEqual({ thread: "side-1", name: "Lisbon weekend", listed: true });
    expect(t.source().openChat(t.thing("run-1"))?.hint).toBe("Shows Lisbon weekend");
    t.source().openChat(t.thing("run-1"))?.run();
    expect(t.app.opened).toEqual(["side-1"]);

    expect(t.thing("run-2").chat).toEqual({ thread: "side-9", name: unlistedChat(), listed: false });
    expect(t.source().openChat(t.thing("run-2"))).toBeNull();
    // it can still be stopped; a reply is written in its own chat, so there is none to offer
    expect(
      t
        .source()
        .acts(t.thing("run-2"))
        .map((each) => each.id),
    ).toEqual(["stop"]);
    // a thing that needs you, in a chat that can't be opened, has no way there on its card either
    t.socket().receive(update("run-2", "waiting"));
    expect(t.source().answer(t.thing("run-2"))).toBeNull();
    t.socket().receive(update("run-1", "waiting"));
    expect(t.source().answer(t.thing("run-1"))?.label).toBe("Open chat");
  });

  test("before the first sync the list is on its way, and with no chat at all it says it can't reach your Sylo", async () => {
    expect(unlinkedSource(NAME, true)).toMatchObject({ things: [], loading: true, unavailable: null });
    expect(unlinkedSource(NAME, false).unavailable).toBe("Can’t reach Sylo right now.");
    const t = await signIn();
    expect(useRuns.getState()).toMatchObject({ linked: true, hasSynced: true, isOffline: false });
    t.socket().receive(start("run-1", "Finding dentists"));
    // offline for good (a retry failed too): what was last heard still shows, under words that say so
    t.socket().drop(1006);
    t.store.retryNow();
    await vi.waitFor(() => expect(t.socket().readyState).toBe(0));
    t.socket().drop(1006);
    expect(useRuns.getState().isOffline).toBe(true);
    expect(t.source().unavailable).toBe("Offline. This is how things last stood.");
    expect(t.list().on).toEqual(["Finding dentists"]);
  });

  test("a dropped connection isn't called offline until a retry has failed too, and a first read is given its time before words take its place", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    // the first drop: a restart's quick reconnect must not flicker (client protocol, rule 25)
    t.socket().drop(1006);
    expect(t.store.getSnapshot().isOpen).toBe(false);
    expect(useRuns.getState().isOffline).toBe(false);
    expect(t.source().unavailable).toBeNull();
    t.store.retryNow();
    await vi.waitFor(() => expect(t.socket().readyState).toBe(0));
    expect(useRuns.getState().isOffline).toBe(false);
    t.socket().drop(1006);
    expect(useRuns.getState().isOffline).toBe(true);

    // the first read: its bones while it is on its way, then words once it has taken too long or the connection is known to be down
    const never = { linked: true, hasSynced: false, isOffline: false, isSealed: false };
    expect(listRead(never, false)).toEqual({ loading: true, unavailable: null });
    expect(listRead(never, true)).toEqual({ loading: false, unavailable: "unread" });
    expect(listRead({ ...never, isOffline: true }, false)).toEqual({ loading: false, unavailable: "unread" });
    expect(listRead({ ...never, linked: false }, false)).toEqual({ loading: true, unavailable: null });
    // after one, the list is never on its way again: offline says so over what was last heard
    expect(listRead({ ...never, hasSynced: true }, true)).toEqual({ loading: false, unavailable: null });
    expect(listRead({ ...never, hasSynced: true, isOffline: true }, false)).toEqual({ loading: false, unavailable: "offline" });
  });
});

describe("a sealed Sylo, not read yet", () => {
  /** The connection comes back to a sealed Sylo without keys: its sync is its presence alone (client protocol, rule 48). */
  const sealed: ServerFrame[] = [
    { type: "welcome", minor: 3, latestSeq: 0, activationKey: "act-1" },
    { type: "presence", state: "sleeping", since: AT },
    { type: "pong" },
  ];
  const comeBackSealed = async (t: Awaited<ReturnType<typeof signIn>>) => {
    t.socket().drop(1006);
    t.store.retryNow();
    await vi.waitFor(() => expect(t.socket().readyState).toBe(0));
    t.socket().accept();
    t.socket().receive(...sealed);
    // the chat's sync is over, it names no run, and it has read nothing
    expect(t.store.getSnapshot()).toMatchObject({ isSynced: true, isSyncHeld: true, runs: [] });
  };

  test("ends nothing: the runs stay as last heard, under words that say why, with nothing to press that could only do nothing", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"), update("run-2", "waiting", "Which hotel?"));
    t.act("run-1", "reply").run();
    await comeBackSealed(t);
    expect(t.list()).toEqual({ needs: ["Planning Lisbon"], on: ["Finding dentists"], watching: [], done: [] });
    expect(t.source().unavailable).toBe("Sylo is sealed, so this can’t be read yet. Anything here is how it last stood.");
    expect(t.source().loading).toBe(false);
    // the chat holds no run to stop or to reply to until it is read again
    expect(t.source().acts(t.thing("run-1"))).toEqual([]);
    // and a stop asked of the link all the same goes nowhere, and is not said to be on its way or to have been held back offline
    stopRun("run-1");
    expect(t.sent("stop")).toEqual([]);
    expect(useRuns.getState().book.going.map((run) => run.stop.kind)).toEqual(["none", "none"]);
    expect(t.source().said(t.thing("run-1"))).toBeNull();
    // and the composer's aim is not said to have ended
    expect(useRunAim.getState()).toEqual({ aim: { runId: "run-1", title: "Finding dentists", thread: null }, ended: null });

    // keys come from another device: the rest of the sync names run-1 still going, and not run-2, which ended meanwhile
    t.clock.now = AT + 60_000;
    t.socket().receive({ type: "hosts", hosts: [] }, { type: "presence", state: "working", since: AT }, start("run-1", "Finding dentists"));
    expect(t.store.getSnapshot().isSyncHeld).toBe(false);
    // one list leaving run-2 out only marks it; the next sync that leaves it out ends it
    expect(t.list().done).toEqual([]);
    await t.reconnect(start("run-1", "Finding dentists"));
    expect(t.source().unavailable).toBeNull();
    expect(t.list()).toEqual({ needs: [], on: ["Finding dentists"], watching: [], done: ["Ended: Planning Lisbon"] });
    expect(t.act("run-1", "stop")).toMatchObject({ label: "Stop" });
  });

  test("a stop left unanswered while nothing can be read says nothing of pressing a Stop that isn't there", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    t.act("run-1", "stop").run();
    await comeBackSealed(t);
    // sealed is not caught up: the stop is still on its way, then unanswered once its grace has run out
    expect(useRuns.getState().book.going[0].stop.kind).toBe("asked");
    t.clock.now = AT + STOP_GRACE_MS + 100;
    vi.advanceTimersByTime(STOP_GRACE_MS + 200);
    expect(useRuns.getState().book.going[0].stop.kind).toBe("unconfirmed");
    expect(t.source().acts(t.thing("run-1"))).toEqual([]);
    expect(t.source().said(t.thing("run-1"))).toBeNull();
    expect(t.sent("stop")).toHaveLength(1);
    // read again with the run still going: Stop is there to press, and nothing was sent meanwhile
    t.socket().receive({ type: "hosts", hosts: [] }, start("run-1", "Finding dentists"));
    expect(t.act("run-1", "stop")).toMatchObject({ label: "Stop" });
    expect(t.sent("stop")).toHaveLength(1);
  });

  test("a run that isn't named once the Sylo is read ended unseen, also when no run is named at all", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    await comeBackSealed(t);
    expect(t.list().on).toEqual(["Finding dentists"]);
    t.socket().receive({ type: "hosts", hosts: [] });
    expect(t.list().on).toEqual(["Finding dentists"]);
    await t.reconnect();
    expect(t.list()).toEqual({ needs: [], on: [], watching: [], done: ["Ended: Finding dentists"] });
  });

  test("a sealed sync dropped before it is read ends nothing either: the next sync that is read settles it", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    await comeBackSealed(t);
    t.socket().drop(1006);
    expect(t.list().on).toEqual(["Finding dentists"]);
    expect(t.list().done).toEqual([]);
    t.store.retryNow();
    await vi.waitFor(() => expect(t.socket().readyState).toBe(0));
    t.socket().accept();
    t.socket().receive(...sync());
    expect(t.list().on).toEqual(["Finding dentists"]);
    await t.reconnect();
    expect(t.list()).toEqual({ needs: [], on: [], watching: [], done: ["Ended: Finding dentists"] });
  });

  test("a first sync that read nothing is not an empty list: it says it can't be read, never that nothing is in the background", async () => {
    const sockets: FakeSocket[] = [];
    const store = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      socket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      random: () => 0.5,
    });
    store.start();
    await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
    unlinks.push(
      attach(store, () => {}, "user-1"),
      linkRuns(store),
    );
    (sockets.at(-1) as FakeSocket).accept();
    (sockets.at(-1) as FakeSocket).receive(...sealed);
    expect(useRuns.getState()).toMatchObject({ hasSynced: true, isSealed: true, book: { going: [], ended: [] } });
    expect(listRead(useRuns.getState(), false)).toEqual({ loading: false, unavailable: "sealed" });
    store.stop();
  });
});

describe("ended browser tasks read back as tasks", () => {
  const read = (runId: string, endedAt: number): PastRun => ({
    runId,
    title: "Summarizing the front page",
    startedAt: AT - 60_000,
    outcome: "done",
    endedAt,
    thread: undefined,
    brief: undefined,
    steps: [],
    summary: undefined,
    debrief: undefined,
    sparks: undefined,
    parent: undefined,
    kind: undefined,
    emoji: undefined,
  });
  const record = () => {
    const listed = new Map<string, string | undefined>();
    const changed = new Set<() => void>();
    const browsers: BrowserRecords = {
      sites: () => listed,
      onChange: (run) => {
        changed.add(run);
        return () => changed.delete(run);
      },
      load: () => Promise.resolve(),
    };
    return {
      browsers,
      list: (id: string, site?: string) => {
        listed.set(id, site);
        for (const run of [...changed]) run();
      },
    };
  };

  test("are browser tasks once your Sylo's record lists them, and are tasks until it does", async () => {
    const records = record();
    await signIn({ browsers: records.browsers });
    // as the journal reads a finished task back: its record cannot say it was a browser
    useRuns.setState({ book: restored(useRuns.getState().book, [read("run-1", AT)]) });
    expect(useRuns.getState().book.ended[0]?.kind).toBeUndefined();
    records.list("run-1");
    expect(useRuns.getState().book.ended[0]?.kind).toBe("browser");
    // one read back after the record came is marked too
    useRuns.setState({ book: restored(useRuns.getState().book, [read("run-2", AT - 1)]) });
    expect(useRuns.getState().book.ended.find((run) => run.runId === "run-2")?.kind).toBeUndefined();
    records.list("run-2");
    expect(useRuns.getState().book.ended.find((run) => run.runId === "run-2")?.kind).toBe("browser");
  });
});

describe("ended runs", () => {
  test("are kept while the app is open and the chat is linked, the newest fifty, and no longer", async () => {
    const t = await signIn();
    for (let i = 0; i < MAX_ENDED + 5; i++) {
      t.clock.now = AT + i * 1000;
      t.socket().receive(start(`run-${i}`, `Run ${i}`), end(`run-${i}`, "done"));
    }
    const done = t.list().done;
    expect(done).toHaveLength(MAX_ENDED);
    expect(done[0]).toBe(`Run ${MAX_ENDED + 4}`);
    expect(done.at(-1)).toBe("Run 5");
    // they stay through a dropped connection and the sync after it, which names only the runs still going
    await t.reconnect();
    expect(t.list().done).toHaveLength(MAX_ENDED);
    // the link's end (a sign-out, another account) empties the book: nothing of one session shows in the next
    for (const unlink of unlinks) unlink();
    unlinks = [];
    expect(useRuns.getState()).toMatchObject({ linked: false, book: { going: [], ended: [] } });
    const again = await signIn();
    expect(again.source().things).toEqual([]);
  });

  test("a run that ended while this device was away is Done as ended, and never given an outcome it didn't hear", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"));
    t.clock.now = AT + 5 * 60_000;
    // the sync after the drop names run-2 only: run-1 ended meanwhile, and nothing says how
    await t.reconnect(start("run-2", "Planning Lisbon"));
    expect(t.list().on).toEqual(["Finding dentists", "Planning Lisbon"]);
    await t.reconnect(start("run-2", "Planning Lisbon"));
    expect(t.list()).toEqual({ needs: [], on: ["Planning Lisbon"], watching: [], done: ["Ended: Finding dentists"] });
    expect(t.thing("run-1")).toMatchObject({ state: "ended", closedAt: AT + 5 * 60_000 });
    expect(t.source().said(t.thing("run-1"))).toBe("It ended while this device wasn’t connected, so it can’t say how.");
    expect(stateWords(t.thing("run-1"), AT + 5 * 60_000)).toMatch(/^Ended · /);
  });

  test("a run one sync leaves out still takes its steps and its end: a card never spins past an end that came", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    const back = await t.reconnect();
    expect(t.list().on).toEqual(["Finding dentists"]);
    t.clock.now = AT + 60_000;
    back.receive(end("run-1", "done", AT + 60_000));
    expect(t.list()).toEqual({ needs: [], on: [], watching: [], done: ["Finding dentists"] });
    expect(t.thing("run-1")).toMatchObject({ state: "done", closedAt: AT + 60_000 });
  });

  test("a run left out waits for the connection without waking the app: its time to be settled may pass offline", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    (await t.reconnect()).drop(1006);
    t.store.stop();
    t.clock.now = AT + 10 * 60_000;
    const timers = vi.spyOn(globalThis, "setTimeout");
    vi.advanceTimersByTime(10 * 60_000);
    expect(timers.mock.calls.length).toBeLessThan(5);
    timers.mockRestore();
    expect(t.list().on).toEqual(["Finding dentists"]);
  });

  test("a run that ended while this device was away is Done with how and when, once the sync says so", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"));
    t.clock.now = AT + 5 * 60_000;
    // the sync after the drop names run-2 going and ends run-1 as your Sylo ended it (client protocol, rule 154)
    await t.reconnect(start("run-2", "Planning Lisbon"), end("run-1", "stopped", AT + 2 * 60_000));
    expect(t.list()).toEqual({ needs: [], on: ["Planning Lisbon"], watching: [], done: ["Stopped: Finding dentists"] });
    expect(t.thing("run-1")).toMatchObject({ state: "stopped", closedAt: AT + 2 * 60_000 });
  });

  test("a run the chat lets go of past the most it follows is never called ended, after a sync too", async () => {
    const t = await signIn();
    const starts = Array.from({ length: 65 }, (_, n) => start(`run-${n}`, `Run ${n}`));
    t.socket().receive(...starts);
    expect(t.list().on).toHaveLength(64);
    expect(t.list().on).not.toContain("Run 0");
    expect(t.list().done).toEqual([]);
    await t.reconnect(...starts.slice(1));
    expect(t.list().done).toEqual([]);
  });

  test("nothing older than this session is ever listed: a sync brings the runs still going and no ended ones", async () => {
    const t = await signIn();
    await t.reconnect(start("run-7", "Planning Lisbon"), update("run-7", "waiting", "Which hotel?"));
    expect(t.list()).toEqual({ needs: ["Planning Lisbon"], on: [], watching: [], done: [] });
  });
});

describe("Stop", () => {
  test("is sent once, says Stopping until your Sylo says it stopped, and takes no second press meanwhile", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"));
    expect(t.act("run-1", "stop")).toMatchObject({ label: "Stop", final: true });
    expect(t.act("run-1", "stop").busy).toBeFalsy();

    t.act("run-1", "stop").run();
    expect(t.sent("stop")).toEqual([{ type: "stop", runId: "run-1" }]);
    expect(t.app.taken).toBe(1);
    // on its way: its own words, busy, and nothing said to have happened
    expect(t.act("run-1", "stop")).toMatchObject({ label: "Stopping…", busy: true });
    expect(t.thing("run-1").state).toBe("on");
    expect(t.source().said(t.thing("run-1"))).toBeNull();
    // the other run's Stop is its own
    expect(t.act("run-2", "stop")).toMatchObject({ label: "Stop" });

    // a second press, a third, and a press through a stale copy of the act: nothing more is sent
    const stale = t.act("run-1", "stop");
    stale.run();
    t.act("run-1", "stop").run();
    expect(t.sent("stop")).toHaveLength(1);
    expect(t.app.taken).toBe(1);
    // and the page drops a press on a busy act before it reaches the source at all
    expect(takesAct(t.act("run-1", "stop"), AT - 10_000, AT)).toBe(false);

    t.clock.now = AT + 2000;
    t.socket().receive(end("run-1", "stopped", AT + 2000));
    expect(t.list()).toEqual({ needs: [], on: ["Planning Lisbon"], watching: [], done: ["Stopped: Finding dentists"] });
    expect(t.thing("run-1")).toMatchObject({ state: "stopped", closedAt: AT + 2000 });
    expect(t.source().said(t.thing("run-1"))).toBeNull();
    expect(t.source().acts(t.thing("run-1"))).toEqual([]);
  });

  test("goes to the run it was pressed on, whichever was announced first, and leaves the others' Stop alone", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"), start("run-3", "Sorting receipts"));
    t.act("run-2", "stop").run();
    expect(t.sent("stop")).toEqual([{ type: "stop", runId: "run-2" }]);
    expect(t.act("run-2", "stop")).toMatchObject({ label: "Stopping…", busy: true });
    expect(t.act("run-1", "stop").busy).toBeFalsy();
    expect(t.act("run-3", "stop").busy).toBeFalsy();
    stopRun("run-3");
    expect(t.sent("stop")).toEqual([
      { type: "stop", runId: "run-2" },
      { type: "stop", runId: "run-3" },
    ]);
    t.socket().receive(end("run-2", "stopped"));
    expect(t.list()).toEqual({ needs: [], on: ["Finding dentists", "Sorting receipts"], watching: [], done: ["Stopped: Planning Lisbon"] });
  });

  test("the link itself sends one stop however it is asked, and none for a run that isn't going", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    stopRun("run-1");
    stopRun("run-1");
    stopRun("run-9");
    expect(t.sent("stop")).toEqual([{ type: "stop", runId: "run-1" }]);
    t.socket().receive(end("run-1", "stopped"));
    stopRun("run-1");
    expect(t.sent("stop")).toHaveLength(1);
  });

  test("Stop says what became of the press: asked, moot for a run that ended, and unknown for one the chat let go of, which sends nothing", async () => {
    const t = await signIn();
    // 65 runs: the chat follows 64, so the oldest is let go while it may still be going
    const first = Array.from({ length: 65 }, (_, i) => start(`many-${i}`, `Run ${i}`));
    t.socket().receive(...first);
    expect(stopRun("many-0")).toBe("unknown");
    expect(t.sent("stop")).toEqual([]);
    expect(stopRun("many-1")).toBe("asked");
    expect(t.sent("stop")).toEqual([{ type: "stop", runId: "many-1" }]);
    t.socket().receive(end("many-2", "done"));
    expect(stopRun("many-2")).toBe("moot");
    expect(t.sent("stop")).toHaveLength(1);
  });

  test("a run that finishes before the stop lands is said to have finished, not stopped", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"));
    t.act("run-1", "stop").run();
    t.act("run-2", "stop").run();
    t.socket().receive(end("run-1", "done"), end("run-2", "failed"));
    expect(t.thing("run-1").state).toBe("done");
    expect(t.source().said(t.thing("run-1"))).toBe("It finished before the stop reached it.");
    expect(t.thing("run-2").state).toBe("failed");
    expect(t.source().said(t.thing("run-2"))).toBe("It ended without finishing, before the stop reached it.");
  });

  test("an end that lands the instant the stop goes out still knows the stop was asked first", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    const socket = t.socket();
    socket.answers = (frame) => {
      if (frame.type === "stop") socket.receive(end("run-1", "done"));
    };
    t.act("run-1", "stop").run();
    expect(t.thing("run-1").state).toBe("done");
    expect(t.source().said(t.thing("run-1"))).toBe("It finished before the stop reached it.");
  });

  test("offline, nothing is sent and the page says so; the press counts again once connected", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    t.socket().drop(1006);
    t.act("run-1", "stop").run();
    expect(t.sent("stop")).toEqual([]);
    expect(t.act("run-1", "stop")).toMatchObject({ label: "Stop" });
    expect(t.act("run-1", "stop").busy).toBeFalsy();
    expect(t.source().said(t.thing("run-1"))).toBe("Not stopped: this device is offline. Try again once it’s connected.");

    t.store.retryNow();
    await vi.waitFor(() => expect(t.socket().readyState).toBe(0));
    t.socket().accept();
    t.socket().receive(...sync(start("run-1", "Finding dentists")));
    // a stop is never sent by itself after a reconnect (client protocol, rule 31): it waits for the person
    expect(t.sent("stop")).toEqual([]);
    t.act("run-1", "stop").run();
    expect(t.sent("stop")).toEqual([{ type: "stop", runId: "run-1" }]);
    expect(t.act("run-1", "stop")).toMatchObject({ label: "Stopping…", busy: true });
  });

  test("a stop your Sylo never answers ends in words: still going after a reconnect, or after the grace, and Stop can be pressed again", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"));
    t.act("run-1", "stop").run();
    // the connection drops with the stop on its way, and the sync after it still lists the run
    await t.reconnect(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"));
    expect(t.act("run-1", "stop")).toMatchObject({ label: "Stop" });
    expect(t.act("run-1", "stop").busy).toBeFalsy();
    expect(t.source().said(t.thing("run-1"))).toBe("Sylo hasn’t confirmed the stop yet. You can press Stop again.");
    expect(t.sent("stop")).toHaveLength(1);
    t.act("run-1", "stop").run();
    expect(t.sent("stop")).toHaveLength(2);

    // connected all along, and nothing heard for the whole grace
    t.act("run-2", "stop").run();
    expect(t.act("run-2", "stop").busy).toBe(true);
    t.clock.now = AT + STOP_GRACE_MS - 1000;
    vi.advanceTimersByTime(STOP_GRACE_MS - 1000);
    expect(t.act("run-2", "stop").busy).toBe(true);
    t.clock.now = AT + STOP_GRACE_MS + 100;
    vi.advanceTimersByTime(1100);
    expect(t.act("run-2", "stop").busy).toBeFalsy();
    expect(t.source().said(t.thing("run-2"))).toBe("Sylo hasn’t confirmed the stop yet. You can press Stop again.");
    // thirty seconds, as the page's words were written for
    expect(STOP_GRACE_MS).toBe(30_000);
    // the stop was sent all the same: when the run then ends by itself, the page still says how the stop came out
    t.socket().receive(end("run-2", "done"));
    expect(t.source().said(t.thing("run-2"))).toBe("It finished before the stop reached it.");
  });

  test("a run that ended away with a stop on its way is never said to have stopped", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    t.act("run-1", "stop").run();
    await t.reconnect();
    await t.reconnect();
    expect(t.thing("run-1").state).toBe("ended");
    expect(t.source().said(t.thing("run-1"))).toBe("It ended while this device wasn’t connected, so it can’t say whether the stop reached it.");
  });

  test("a press counts only once the button has stood still, since it showed and since it last moved", () => {
    const stop = { final: true, busy: false };
    // a page that hasn't shown its acts yet takes no final press
    expect(takesAct(stop, undefined, AT)).toBe(false);
    expect(takesAct(stop, AT, AT + REST_MS - 1)).toBe(false);
    expect(takesAct(stop, AT, AT + REST_MS)).toBe(true);
    // a clock that ran backwards has not rested
    expect(takesAct(stop, AT, AT - 5000)).toBe(false);
    // an act that can be walked back answers at once; one on its way never does
    expect(takesAct({ final: false }, undefined, AT)).toBe(true);
    expect(takesAct({ final: false, busy: true }, AT - 5000, AT)).toBe(false);
    // the buttons read differently once a stop is on its way, so the page rests them again
    const going = [
      { id: "reply" as const, label: "Reply to it" },
      { id: "stop" as const, label: "Stop" },
    ];
    const stopping = [going[0], { id: "stop" as const, label: "Stopping…" }];
    expect(actsKey("run-1", going)).not.toBe(actsKey("run-1", stopping));
    expect(actsKey("run-1", going)).toBe(actsKey("run-1", [...going]));
    // and another run's buttons are other buttons though they read the same: where one page takes another's place (the wide web's
    // pane), its Stop rests before it counts
    expect(actsKey("run-1", going)).not.toBe(actsKey("run-2", going));
  });

  test("what the page says by itself is told to a screen reader as it changes, and nothing it said when it showed", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"));
    /** The page of `id` as it reads now (ThingPage builds the same from its source). */
    const words = (id: string): PageWords => {
      const thing = t.thing(id);
      return {
        id,
        state: thing.state,
        stateWords: stateWords(thing, t.clock.now, t.source().words.on).replace(" · ", ", "),
        busy:
          t
            .source()
            .acts(thing)
            .find((each) => each.busy)?.label ?? null,
        said: t.source().said(thing),
      };
    };
    // first shown: the reader reads the page itself
    const shown = words("run-1");
    expect(pageNews(undefined, shown)).toBeNull();
    expect(pageNews(shown, words("run-1"))).toBeNull();
    // Stop pressed: on its way
    t.act("run-1", "stop").run();
    const asked = words("run-1");
    expect(pageNews(shown, asked)).toBe("Stopping…");
    // your Sylo says it stopped
    t.clock.now = AT + 2000;
    t.socket().receive(end("run-1", "stopped", AT + 2000));
    const stopped = words("run-1");
    expect(pageNews(asked, stopped)).toMatch(/^Stopped, .+\.$/);
    expect(pageNews(stopped, words("run-1"))).toBeNull();

    // offline: the stop that wasn't sent is said, once
    const before = words("run-2");
    t.socket().drop(1006);
    t.act("run-2", "stop").run();
    const unsent = words("run-2");
    expect(pageNews(before, unsent)).toBe("Not stopped: this device is offline. Try again once it’s connected.");
    expect(pageNews(unsent, words("run-2"))).toBeNull();
    // another thing in the page's place is a page first shown, not news
    expect(pageNews(stopped, unsent)).toBeNull();
    // a run that finishes before the stop lands: both its state and what became of the stop
    const done: PageWords = { id: "run-9", state: "done", stateWords: "Done, 9:41 PM", busy: null, said: "It finished before the stop reached it." };
    const going: PageWords = { id: "run-9", state: "on", stateWords: "In progress", busy: "Stopping…", said: null };
    expect(pageNews(going, done)).toBe("Done, 9:41 PM. It finished before the stop reached it.");
  });
});

describe("Reply to it", () => {
  test("opens the run's chat, aims the composer at it, and one send goes to the run: the next is a plain message", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    expect(t.act("run-1", "reply").label).toBe("Reply to it");
    t.act("run-1", "reply").run();
    expect(t.app.opened).toEqual([null]);
    expect(t.app.focused).toBe(1);
    expect(useRunAim.getState()).toEqual({ aim: { runId: "run-1", title: "Finding dentists", thread: null }, ended: null });
    // nothing is sent for the person
    expect(t.sent("steer")).toEqual([]);
    expect(t.sent("send")).toEqual([]);

    sendLive("only near the office");
    expect(t.sent("steer")).toEqual([
      { type: "steer", clientMessageId: "msg-1", runId: "run-1", text: "> About this task: Finding dentists\n\nonly near the office" },
    ]);
    expect(useRunAim.getState().aim).toBeNull();

    sendLive("and thanks");
    expect(t.sent("steer")).toHaveLength(1);
    expect(t.sent("send")).toEqual([{ type: "send", clientMessageId: expect.any(String), text: "and thanks" }]);
  });

  test("a run in a side chat is replied to in that chat, and the message carries it", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon", "side-1"));
    t.act("run-2", "reply").run();
    expect(t.app.opened).toEqual(["side-1"]);
    expect(useRunAim.getState().aim).toEqual({ runId: "run-2", title: "Planning Lisbon", thread: "side-1" });
    sendLive("the earlier flight");
    expect(t.sent("steer")).toEqual([
      { type: "steer", clientMessageId: "msg-1", runId: "run-2", text: "> About this task: Planning Lisbon\n\nthe earlier flight", thread: "side-1" },
    ]);
  });

  test("aiming at another run replaces the aim: the message goes to the one named over the composer", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Sorting receipts"));
    t.act("run-1", "reply").run();
    t.act("run-2", "reply").run();
    expect(useRunAim.getState().aim?.title).toBe("Sorting receipts");
    sendLive("skip the old ones");
    expect(t.sent("steer").map((frame) => frame.runId)).toEqual(["run-2"]);
  });

  test("the aim is dropped when its run ends, with its title kept to say so, and the next send is a plain message", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Sorting receipts"));
    t.act("run-1", "reply").run();
    // another run ending changes nothing
    t.socket().receive(end("run-2", "done"));
    expect(useRunAim.getState().aim?.runId).toBe("run-1");
    t.socket().receive(end("run-1", "done"));
    expect(useRunAim.getState()).toEqual({ aim: null, ended: { title: "Finding dentists" } });
    sendLive("only near the office");
    expect(t.sent("steer")).toEqual([]);
    expect(t.sent("send")).toEqual([{ type: "send", clientMessageId: expect.any(String), text: "only near the office" }]);
    // the word about it goes with that send
    expect(useRunAim.getState()).toEqual({ aim: null, ended: null });
  });

  test("the aim is dropped when a run ends unseen, too", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    t.act("run-1", "reply").run();
    await t.reconnect();
    await t.reconnect();
    expect(useRunAim.getState()).toEqual({ aim: null, ended: { title: "Finding dentists" } });
  });

  test("switching chats drops the aim, and what is then sent is a plain message in the chat on screen", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    t.act("run-1", "reply").run();
    showThread("side-1");
    expect(useRunAim.getState()).toEqual({ aim: null, ended: null });
    sendLive("unrelated");
    expect(t.sent("steer")).toEqual([]);
    expect(t.sent("send")).toEqual([{ type: "send", clientMessageId: expect.any(String), text: "unrelated", thread: "side-1" }]);
    // back in its chat, nothing is aimed until Reply to it is pressed again
    showThread(null);
    sendLive("still plain");
    expect(t.sent("steer")).toEqual([]);
  });

  test("the person can drop the aim, and typing or showing the same chat again leaves it alone", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    t.act("run-1", "reply").run();
    showThread(null);
    t.socket().receive(update("run-1", "running", "Reading reviews"));
    expect(useRunAim.getState().aim?.runId).toBe("run-1");
    dropAim();
    sendLive("plain after all");
    expect(t.sent("steer")).toEqual([]);
    expect(t.sent("send")).toHaveLength(1);
  });

  test("nothing is aimed when the run's chat can't be put on screen, or the run has just ended", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    t.app.canOpen = false;
    t.act("run-1", "reply").run();
    expect(useRunAim.getState().aim).toBeNull();
    expect(t.app.focused).toBe(0);
    // a press through a copy of the act from before the run ended
    t.app.canOpen = true;
    const stale = t.act("run-1", "reply");
    t.socket().receive(end("run-1", "done"));
    stale.run();
    expect(useRunAim.getState().aim).toBeNull();
    expect(t.app.focused).toBe(0);
  });

  test("the chat aims only at a run still going in the chat on screen", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon", "side-1"));
    // the main chat is on screen: a run of a side chat can't be aimed at from here, nor one that doesn't exist
    expect(aimLive("run-2")).toBe(false);
    expect(aimLive("run-9")).toBe(false);
    expect(useRunAim.getState().aim).toBeNull();
    expect(aimLive("run-1")).toBe(true);
    showThread("side-1");
    expect(aimLive("run-1")).toBe(false);
    expect(aimLive("run-2")).toBe(true);
    expect(useRunAim.getState().aim).toEqual({ runId: "run-2", title: "Planning Lisbon", thread: "side-1" });
  });

  test("signing out lets the aim go with the chat", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    t.act("run-1", "reply").run();
    endLive();
    expect(useRunAim.getState()).toEqual({ aim: null, ended: null });
    // between the sign-out and the link's end the runs are still listed: a reply pressed then aims at nothing, and takes no keyboard
    t.act("run-1", "reply").run();
    expect(useRunAim.getState().aim).toBeNull();
    expect(t.app.refused).toBe(1);
    expect(t.app.focused).toBe(1);
  });

  test("the link's end lets the aim go, and so does another chat taking the place of this one", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    t.act("run-1", "reply").run();
    expect(useRunAim.getState().aim?.runId).toBe("run-1");
    // the runs' link ends (the connection's store was let go) while the chat's own link still stands
    (unlinks.pop() as () => void)();
    expect(useRunAim.getState()).toEqual({ aim: null, ended: null });

    unlinks.push(linkRuns(t.store, () => t.clock.now));
    expect(aimLive("run-1")).toBe(true);
    // another chat is attached in this one's place: its runs are not this one's
    const other = new ChatStore({ url: "wss://edge.example.com/connect", token: () => Promise.resolve("t".repeat(40)), socket: () => new FakeSocket() });
    unlinks.push(attach(other, () => {}, "user-2"));
    expect(useRunAim.getState()).toEqual({ aim: null, ended: null });
  });
});

describe("Chat's own stop, while a run is going", () => {
  test("is offered only for a turn: a run alone is a helper, not a turn, and the composer's stop would leave it going", async () => {
    const t = await signIn();
    t.socket().receive({ type: "presence", state: "working", since: AT }, start("run-1", "Finding dentists"));
    const alone = t.store.getSnapshot();
    // the run is a helper: the icon in Chat's header carries it (features/background), and the thread has no line for it
    const thread = threadItems(alone, newMemo(), AT, null);
    expect(thread.activeTurnId).toBeNull();
    expect(thread.items).toEqual([]);
    // but no turn is running, so the composer's slot stays the quiet arrow
    expect(canStopTurn(alone)).toBe(false);
    expect(slotMode(false, canStopTurn(alone), false)).toBe("idle");
    // what that stop sends names no run (client protocol, rule 31: it stops the turn, and runs carry on)
    stopLive();
    expect(t.sent("stop")).toEqual([{ type: "stop" }]);
    expect(t.list().on).toEqual(["Finding dentists"]);

    // a turn beside the run can be stopped from the composer, as before
    t.socket().receive({ type: "presence", state: "thinking", since: AT + 1000 });
    expect(canStopTurn(t.store.getSnapshot())).toBe(true);
    expect(slotMode(false, canStopTurn(t.store.getSnapshot()), false)).toBe("stop");
  });
});

describe("An offered draft", () => {
  test("offered words go after a draft of the person's own, never in its place", () => {
    expect(offeredDraft("", "In the background, plan ")).toBe("In the background, plan ");
    expect(offeredDraft("  ", "In the background, plan ")).toBe("In the background, plan ");
    expect(offeredDraft("Hi there", "In the background, plan ")).toBe("Hi there\nIn the background, plan ");
    // the same words twice are kept once
    expect(offeredDraft("In the background, plan", "In the background, plan ")).toBe("In the background, plan ");
  });
});

const says = (runId: string, text: string, seq: number, at: number): ServerFrame => ({
  type: "message",
  seq,
  at,
  from: "sylo",
  text,
  messageId: `m-${seq}`,
  runId,
});

describe("a run's activity, from what is real of it", () => {
  test("is its start, each change this device heard, what it wrote to you and how it ended, newest first", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"));
    t.clock.now = AT + 60_000;
    t.socket().receive(update("run-1", "running", "Reading reviews"));
    t.clock.now = AT + 120_000;
    t.socket().receive(update("run-1", "waiting", "Which day suits you?"));
    t.socket().receive(says("run-1", "Three clinics have a Saturday slot.", 1, AT + 150_000));
    t.clock.now = AT + 180_000;
    t.socket().receive(update("run-1", "running", "Booking the Saturday one"));
    // what is happening now is the step in progress, never a finished one
    const going = t.thing("run-1");
    expect(going.doing).toEqual({ label: "Booking the Saturday one" });
    expect(going.steps?.map((step) => [step.label, step.at, step.detail])).toEqual([
      ["Sylo posted an update", AT + 150_000, "Three clinics have a Saturday slot."],
      ["Waiting on you", AT + 120_000, "Which day suits you?"],
      ["Reading reviews", AT + 60_000, undefined],
      ["Added “Finding dentists”", AT, undefined],
    ]);
    t.socket().receive(end("run-1", "done", AT + 240_000));
    const done = t.thing("run-1");
    expect(done.doing).toBeUndefined();
    expect(done.steps?.map((step) => step.label)).toEqual([
      "Finished",
      "Booking the Saturday one",
      "Sylo posted an update",
      "Waiting on you",
      "Reading reviews",
      "Added “Finding dentists”",
    ]);
    // the last thing it wrote is its description now it is done
    expect(done.line).toBe("Three clinics have a Saturday slot.");
  });

  test("a run that tells of progress, a brief and steps shows a bar, the brief, and each step in its activity", async () => {
    const t = await signIn();
    t.socket().receive({
      ...start("run-1", "Adding memories from ChatGPT"),
      kind: "import",
      progress: 10,
      brief: "Bringing in 48 facts, then filing them.",
    } as ServerFrame);
    t.socket().receive({ type: "run_step", runId: "run-1", stepId: "kept", state: "done", label: "Brought in 48 facts", at: AT + 5000 });
    t.socket().receive({ type: "run_step", runId: "run-1", stepId: "filing", state: "running", label: "Filing them", at: AT + 8000 });
    t.socket().receive({ type: "run_update", runId: "run-1", state: "running", progress: 60 });
    const going = t.thing("run-1");
    expect(going).toMatchObject({ progress: 60, brief: "Bringing in 48 facts, then filing them.", doing: { label: "Filing them" } });
    expect(going.steps?.map((step) => [step.label, step.state])).toEqual([
      ["Brought in 48 facts", "done"],
      ["Added “Adding memories from ChatGPT”", "done"],
    ]);
    // the label echoing a step is not a second entry; a bar never goes back
    t.socket().receive({ type: "run_update", runId: "run-1", state: "running", label: "Filing them", progress: 40 });
    expect(t.thing("run-1").progress).toBe(60);
    expect(t.thing("run-1").steps?.map((step) => step.label)).toEqual(["Brought in 48 facts", "Added “Adding memories from ChatGPT”"]);

    t.socket().receive({ type: "run_step", runId: "run-1", stepId: "filing", state: "done", label: "Filed: 6 people, 9 topics", at: AT + 12_000 });
    t.socket().receive(end("run-1", "done", AT + 13_000));
    const done = t.thing("run-1");
    expect(done.brief).toBe("Bringing in 48 facts, then filing them.");
    expect(done.progress).toBeUndefined();
    expect(done.steps?.map((step) => [step.label, step.state])).toEqual([
      ["Finished", "done"],
      ["Filed: 6 people, 9 topics", "done"],
      ["Brought in 48 facts", "done"],
      ["Added “Adding memories from ChatGPT”", "done"],
    ]);
    expect(pageParts(done, AT).brief).toBe(true);
    expect(pageParts(t.thing("run-1"), AT).brief).toBe(true);
  });

  // Steps may run side by side. The newest is what the run is doing; one still running before it has not finished, so it is
  // no entry yet, never one marked done.
  test("a run with two steps running shows neither as done: the newer is what it is doing, the older comes in when it finishes", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Planning Lisbon"));
    t.socket().receive({ type: "run_step", runId: "run-1", stepId: "flights", state: "running", label: "Searching flights", at: AT + 1000 });
    t.socket().receive({ type: "run_step", runId: "run-1", stepId: "hotels", state: "running", label: "Searching hotels", at: AT + 2000 });
    const going = t.thing("run-1");
    expect(going.doing).toEqual({ label: "Searching hotels" });
    expect(going.steps?.map((step) => [step.label, step.state])).toEqual([["Added “Planning Lisbon”", "done"]]);
    t.socket().receive({ type: "run_step", runId: "run-1", stepId: "flights", state: "done", label: "Found 4 flights", at: AT + 3000 });
    expect(t.thing("run-1").steps?.map((step) => [step.label, step.state])).toEqual([
      ["Found 4 flights", "done"],
      ["Added “Planning Lisbon”", "done"],
    ]);
  });

  test("a step still running when its run fails ends failed, and a run without any of it shows none", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Sorting receipts"), start("run-2", "Planning Lisbon"));
    t.socket().receive({ type: "run_step", runId: "run-1", stepId: "scan", state: "running", label: "Reading the photos", at: AT + 1000 });
    t.socket().receive(end("run-1", "failed", AT + 2000));
    expect(t.thing("run-1").steps?.map((step) => [step.label, step.state])).toEqual([
      ["Didn’t finish", "failed"],
      ["Reading the photos", "failed"],
      ["Added “Sorting receipts”", "done"],
    ]);
    expect(t.thing("run-2")).not.toHaveProperty("brief");
    expect(t.thing("run-2")).not.toHaveProperty("progress");
    expect(pageParts(t.thing("run-2"), AT).brief).toBe(false);
  });

  test("says how a stopped run and one that ended unseen ended, in its own words", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"), start("run-3", "Sorting receipts"));
    t.socket().receive(end("run-1", "stopped", AT + 1000), end("run-3", "failed", AT + 2000));
    t.socket().receive({ type: "pong" });
    expect(t.thing("run-1").steps?.[0]).toMatchObject({ label: "Stopped", state: "declined" });
    expect(t.thing("run-3").steps?.[0]).toMatchObject({ label: "Didn’t finish", state: "failed" });
  });

  test("keeps another run's messages out", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon"));
    t.socket().receive(says("run-2", "Four flights fit.", 1, AT + 5000));
    expect(t.thing("run-1").steps?.map((step) => step.label)).toEqual(["Added “Finding dentists”"]);
    expect(t.thing("run-2").steps?.map((step) => step.label)).toEqual(["Sylo posted an update", "Added “Planning Lisbon”"]);
  });
});

describe("what a run doesn't have stays out", () => {
  test("a run's thing carries only what is real of it, and its page draws none of the sample's parts but its activity", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon", "side-1"), start("run-3", "Sorting receipts"));
    t.socket().receive(update("run-1", "running", "Reading reviews"), update("run-2", "waiting", "Which hotel?"), end("run-3", "done"));
    const things = t.source().things;
    expect(things).toHaveLength(3);
    for (const thing of things) {
      expect(
        Object.keys(thing).filter((key) => !["id", "title", "emoji", "state", "line", "chat", "closedAt", "receipt", "steps", "doing"].includes(key)),
      ).toEqual([]);
      const parts = pageParts(thing, AT);
      expect({ series: parts.series, next: parts.next, facts: parts.facts, record: parts.record, byline: parts.byline }).toEqual({
        series: false,
        next: false,
        facts: false,
        record: true,
        byline: false,
      });
      expect(parts.chat).toBe(true);
    }
    // no sample words, no sample acts, nothing to take back
    const source = t.source();
    expect(source.undo).toBeNull();
    expect(source.words.footnote(true)).toBeNull();
    expect(source.words.footnote(false)).toBeNull();
    expect(source.words.pageNote).toBeNull();
    expect(things.flatMap((thing) => source.acts(thing).map((each) => each.id))).toEqual(["reply", "stop", "reply", "stop"]);
  });

  test("every word a signed-in person can read here keeps to the app's own voice", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Finding dentists"), start("run-2", "Planning Lisbon", "side-9"), start("run-3", "Sorting receipts"));
    t.socket().receive(update("run-2", "waiting"), end("run-3", "failed"));
    t.act("run-1", "stop").run();
    const source = t.source();
    const words = [
      source.words.on,
      source.words.doneNote,
      source.words.emptyTitle,
      source.words.emptyLede,
      unlinkedSource(NAME, false).unavailable,
      ...(["unread", "offline", "sealed"] as const).map((why) => unavailableWords(why, NAME)),
      ...source.things.flatMap((thing) => [
        thing.line,
        thing.receipt,
        thing.chat?.name,
        source.said(thing),
        ...source.acts(thing).flatMap((each) => [each.label, each.hint]),
      ]),
    ].filter((each): each is string => typeof each === "string");
    expect(words.length).toBeGreaterThan(12);
    for (const each of words) {
      // the copy lint's banned words, and the ones the app never uses for what your Sylo does
      expect(each).not.toMatch(/\b(?:agents?|assistants?|chatbots?|bots?|ais?|machines?|prototype|sample|preview)\b/i);
      expect(each).not.toContain("—");
    }
  });
});

// A connection that comes back replays every task's steps, a message at a time. Each one given to the screens at once drew every reader of the book
// again, and on a phone those draws held the thread for seconds each: the app looked locked after a few minutes away.
describe("how often the screens are given the book", () => {
  const step = (runId: string, stepId: string, label: string, state: "running" | "done" = "done"): ServerFrame => ({
    type: "run_step",
    runId,
    stepId,
    state,
    label,
    at: AT + 1000,
  });
  /** How many times the book the screens read was replaced while `run` ran. */
  const booksDuring = (run: () => void): number => {
    let books = 0;
    const stop = useRuns.subscribe((state, before) => {
      if (state.book !== before.book) books += 1;
    });
    run();
    stop();
    return books;
  };
  /** Frames as the socket hands them over, one message each, with no frame of the screen between them. */
  const hear = (socket: FakeSocket, frames: readonly ServerFrame[]) => {
    for (const frame of frames) socket.onmessage?.({ data: encodeServerFrame(frame) });
  };

  test("many updates of the going tasks within a frame are one book", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Planning Lisbon"), start("run-2", "Finding dentists"));
    const frames = Array.from({ length: 40 }, (_, i) => update(i % 2 === 0 ? "run-1" : "run-2", "running", `Step ${i}`));
    const books = booksDuring(() => {
      hear(t.socket(), frames);
      // nothing reached the screens yet; the frame's end brings the last of it
      expect(t.thing("run-1").doing).not.toEqual({ label: "Step 38" });
      vi.advanceTimersByTime(BOOK_FRAME_MS);
    });
    expect(books).toBe(1);
    expect(t.thing("run-1").doing).toEqual({ label: "Step 38" });
    expect(t.thing("run-2").doing).toEqual({ label: "Step 39" });
  });

  test("a task that starts or ends is on the list at once, with what was heard before it", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Planning Lisbon"));
    hear(t.socket(), [update("run-1", "running", "Searching flights"), start("run-2", "Finding dentists")]);
    expect(t.list().on).toEqual(["Planning Lisbon", "Finding dentists"]);
    expect(t.thing("run-1").doing).toEqual({ label: "Searching flights" });
    hear(t.socket(), [update("run-2", "running", "Calling"), end("run-1", "done")]);
    expect(t.list().on).toEqual(["Finding dentists"]);
    expect(t.thing("run-2").doing).toEqual({ label: "Calling" });
  });

  test("a sync that says what was already held gives the screens no new book", async () => {
    const t = await signIn();
    const held = [start("run-1", "Planning Lisbon"), step("run-1", "flights", "Found 4 flights"), update("run-1", "waiting", "Which flight?")];
    t.socket().receive(...held);
    const before = useRuns.getState().book;
    expect(before.going[0]?.steps?.length).toBeGreaterThan(0);
    let books = 0;
    const stop = useRuns.subscribe((state, was) => {
      if (state.book !== was.book) books += 1;
    });
    // the run and its steps come again as new objects that read the same
    await t.reconnect(...held);
    vi.advanceTimersByTime(BOOK_FRAME_MS);
    stop();
    expect(books).toBe(0);
    expect(useRuns.getState().book).toBe(before);
  });

  test("a press on Stop is answered at once", async () => {
    const t = await signIn();
    t.socket().receive(start("run-1", "Planning Lisbon"));
    const books = booksDuring(() => t.act("run-1", "stop").run?.());
    expect(books).toBeGreaterThan(0);
    expect(useRuns.getState().book.going[0]?.stop.kind).toBe("asked");
  });
});
