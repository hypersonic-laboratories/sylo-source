// A device that signs in to an account with a long history, end to end: src/core's real chat store over a socket that never touches the
// network, the run book and the journal linked to it as a session links them, and the banner's run source watching the book. Nothing
// the account finished before this device listened is news here; what ends while it listens is, once.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { SocketLike } from "../../core/chat/connection";
import { ChatStore } from "../../core/chat/store";
import { attach, endLive } from "../chat/live-chat";
import { LiveJournal } from "../sylo/journal/live";
import { BATCH } from "../things/restore";
import { linkRuns, useRuns } from "../things/run-link";
import { EMPTY_BANNERS } from "./banner-queue";
import { bannerDue, setBannerFacts, useBanner } from "./banner-store";
import { watchRuns } from "./watch-runs";

const HOUR = 3_600_000;
const NOON = Date.UTC(2026, 9, 20, 12, 0, 0);
const DAY = "2026-10-20";
/** How many tasks the account finished before this device existed: more than one batch of Done reads back. */
const HISTORY = BATCH + 15;

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  /** The server's end: the journal and the run records the account holds. */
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
  }
  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

let unlinks: (() => void)[] = [];

beforeEach(() => {
  setBannerFacts({ foreground: true, pathname: "/chat", call: false, holds: [], onboarding: false });
  useBanner.setState({ queue: EMPTY_BANNERS, showing: null, endedAt: 0, backAt: 0 });
});

afterEach(() => {
  for (const unlink of unlinks) unlink();
  unlinks = [];
  endLive();
});

/** A device that has just signed in: connected, caught up, its journal and run book linked, the banner watching. */
async function newDevice() {
  const sockets: FakeSocket[] = [];
  let next = 0;
  // the account's history: a journal of HISTORY finished tasks today, each with its record
  const answer = (socket: FakeSocket, frame: ClientFrame) => {
    if (frame.type === "journal_list") {
      const entries = Array.from({ length: HISTORY }, (_, i) => ({
        id: `j${HISTORY - i}`,
        kind: "task.finished" as const,
        ref: { run: `old-${i}` },
        p: { title: `Old task ${i}` },
        at: NOON - (i + 1) * HOUR,
        day: DAY,
      }));
      socket.receive({ type: "journal_page", opId: frame.opId, days: [{ day: DAY, count: HISTORY, notable: HISTORY, entries }], more: false });
    } else if (frame.type === "run_detail_get") {
      const i = Number(frame.runId.split("-")[1]);
      socket.receive({
        type: "run_detail",
        opId: frame.opId,
        runId: frame.runId,
        title: `Old task ${i}`,
        steps: [],
        outcome: "done",
        startedAt: NOON - (i + 2) * HOUR,
        endedAt: NOON - (i + 1) * HOUR,
      });
    }
  };
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      // the server answers after the app has sent, as a network does
      socket.answers = (frame) => queueMicrotask(() => answer(socket, frame));
      sockets.push(socket);
      return socket;
    },
    newId: () => `msg-${++next}`,
    random: () => 0.5,
    now: () => NOON,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const journal = new LiveJournal({ newId: () => `read-${++next}` });
  journal.link(store);
  unlinks.push(
    watchRuns(),
    attach(store, () => {}, "user-1"),
    () => journal.unlink(store),
    linkRuns(store, () => NOON, journal),
  );
  const connect = (...holds: ServerFrame[]) => {
    const socket = sockets.at(-1) as FakeSocket;
    socket.accept();
    socket.receive(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: NOON },
      { type: "journal", today: DAY, count: HISTORY, notable: HISTORY, newestAt: NOON - HOUR },
      ...holds,
      { type: "pong" },
    );
    return socket;
  };
  return { store, sockets, connect };
}

const readBack = () => vi.waitFor(() => expect(useRuns.getState().book.ended.length).toBeGreaterThanOrEqual(BATCH));
const told = () => [...useBanner.getState().queue.waiting, ...useBanner.getState().queue.away].map((each) => each.id);

describe("a new device on an account with a long history", () => {
  test("reads the finished tasks back into Done and tells none of them", async () => {
    const t = await newDevice();
    // the sync also ends again the runs that ended most recently (rule 154), ones this device never held
    t.connect({ type: "run_end", runId: "old-0", outcome: "done", at: NOON - HOUR });
    await readBack();
    // let every batch land, and past the grace a returning device gives a banner
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(useRuns.getState().book.ended.length).toBeGreaterThanOrEqual(BATCH);
    expect(bannerDue(useBanner.getState())).toBe(false);
    expect(told()).toEqual([]);
    expect(useBanner.getState().queue.seen).toEqual([]);
  });

  test("tells a task that ends while it listens, once, among the history", async () => {
    const t = await newDevice();
    const socket = t.connect();
    await readBack();
    socket.receive({ type: "run_start", runId: "live-1", title: "Booking the dentist", at: NOON });
    socket.receive({ type: "run_end", runId: "live-1", outcome: "done", at: NOON + 60_000 });
    expect(told()).toEqual(["live-1"]);
    // the connection drops and comes back; the sync ends it again, and nothing more is told
    socket.drop(1006);
    t.store.retryNow();
    await vi.waitFor(() => expect(t.sockets.length).toBe(2));
    t.connect({ type: "run_end", runId: "live-1", outcome: "done", at: NOON + 60_000 });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(told()).toEqual(["live-1"]);
    expect(useBanner.getState().queue.seen).toEqual(["live-1"]);
  });
});
