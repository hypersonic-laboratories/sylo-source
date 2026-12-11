import { describe, expect, it } from "vitest";
import { ATTACH_MINOR, cutAttachment } from "./attachments.ts";
import { ADVERTISED_CAPS, CAPS_MINOR } from "./caps.ts";
import { CLIENT_LOG_MINOR } from "./client-log.ts";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import {
  ACTIVITY_MINOR,
  ARTIFACTS_MINOR,
  AUDIT_MINOR,
  AUTONOMY_MINOR,
  BROWSER_TASKS_MINOR,
  type BrowserTasksFrame,
  type CardFrame,
  CHAT_SEARCH_MINOR,
  type ClientFrame,
  COMPANION_CONNECT_MINOR,
  COMPANION_MINOR,
  DIAGNOSTICS_MINOR,
  GREETING_MINOR,
  IMPORT_TASK_MINOR,
  KEEPING_MINOR,
  LABELS_MINOR,
  type ListedHost,
  type ListedNote,
  MAX_AROUND,
  MAX_PERSON_NAME,
  MAX_SEARCH_QUERY,
  MESSAGES_AROUND_MINOR,
  type MessagesPageFrame,
  NOTE_SUBJECTS_MINOR,
  type NoteFrame,
  type NoteSubject,
  ONBOARDING_MINOR,
  PERSON_NAME_MINOR,
  PING_WIRE,
  PROTOCOL_MINOR,
  type SearchPageFrame,
  type ServerFrame,
  SPARKS_MINOR,
  type SparksFrame,
  STICKERS_MINOR,
  type StickersFrame,
  TODO_NAME_MINOR,
  TODOS_MINOR,
  type TodosFrame,
  TURN_NAMES_MINOR,
  UI_BLOCKS_MINOR,
  UNKNOWN_ACCOUNT_MINOR,
} from "./frames.ts";
import { importChunks, noteTextProblem, noteTopicProblem } from "./notes.ts";
import { REMINDERS_MINOR, type RemindersFrame } from "./reminders.ts";
import { BARRIER_WIRE, type ChatEvent, ChatSession, MAX_RUNS, NOTE_OP_GIVE_UP_MS, SESSION_MINOR, type SessionSigner, type Step } from "./session.ts";

/** What a build says in `hello` before its device can answer a sign-in: every capability but `signin_answers`, which follows the device. */
const HELLO_CAPS = ADVERTISED_CAPS.filter((name) => name !== "signin_answers");

const CLIENT_NAME = "test-client/1.0";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);

function session(afterSeq = 0, now: () => number = () => AT): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq,
    client: CLIENT_NAME,
    now,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
  });
}

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  // A replace is written only for a connection that said `delta_replace` (rule 22).
  const steps = frames.map((frame) =>
    chat.received(
      encodeServerFrame(frame, frame.type === "delta" && frame.replace === true ? { minor: CAPS_MINOR, caps: new Set(["delta_replace"]) } : undefined),
    ),
  );
  return {
    frames: steps.flatMap((step) => step.frames),
    events: steps.flatMap((step) => step.events),
    shouldReconnect: steps.some((step) => step.shouldReconnect),
  };
}

function kinds(step: Step): ChatEvent["kind"][] {
  return step.events.map((event) => event.kind);
}

const person = (seq: number, clientMessageId: string, text = `text ${seq}`): ServerFrame => ({
  type: "message",
  seq,
  at: AT + seq,
  from: "person",
  text,
  clientMessageId,
});
const sylo = (seq: number, messageId: string, text = `reply ${seq}`): ServerFrame => ({ type: "message", seq, at: AT + seq, from: "sylo", text, messageId });
const welcome = (latestSeq: number): ServerFrame => ({ type: "welcome", minor: 0, latestSeq });
/** The welcome of a connection of `minor`, which from the minor that says so on names the server's highest minor too (rule 10): its own. */
const welcomeAtMinor = (minor: number): Extract<ServerFrame, { type: "welcome" }> => ({
  type: "welcome",
  minor,
  latestSeq: 0,
  ...(minor >= DIAGNOSTICS_MINOR ? { serverMinor: minor } : {}),
});
const idle: ServerFrame = { type: "presence", state: "idle", since: AT };
const pong: ServerFrame = { type: "pong" };

/** Connects and takes a welcome and an empty sync, returning the frames the client sent after the welcome. */
function open(chat: ChatSession, latestSeq = chat.highestSeq): ClientFrame[] {
  chat.connected();
  const step = feed(chat, welcome(latestSeq), idle, pong);
  return sent(step);
}

describe("connecting", () => {
  it("says hello with the highest seq it holds, then a ping the runtime can't answer alone, as a barrier", () => {
    const step = session(7).connected();
    expect(sent(step)).toEqual([{ type: "hello", minor: SESSION_MINOR, afterSeq: 7, client: CLIENT_NAME, caps: HELLO_CAPS }, { type: "ping" }]);
    expect(step.frames[1]).toBe(BARRIER_WIRE);
    expect(BARRIER_WIRE).not.toBe(PING_WIRE);
  });

  it("shows the replay in order, then presence, and knows the sync is over when the barrier's pong comes back", () => {
    const chat = session();
    chat.connected();
    const step = feed(chat, welcome(2), person(1, "other-1"), sylo(2, "m-1"), idle);
    expect(kinds(step)).toEqual(["welcome", "message", "message", "presence"]);
    expect(chat.isOpen).toBe(true);
    expect(chat.isSyncing).toBe(true);
    expect(chat.highestSeq).toBe(2);
    expect(kinds(feed(chat, pong))).toEqual(["synced"]);
    expect(chat.isSyncing).toBe(false);
  });

  it("says how many earlier messages the replay may leave out, once it may have hit its limit", () => {
    const chat = session();
    chat.connected();
    const step = feed(chat, welcome(300), sylo(101, "m-101"), sylo(103, "m-103"));
    expect(step.events.filter((event) => event.kind === "gap")).toEqual([{ kind: "gap", missing: 100, before: 101 }]);
  });

  it("takes a seq the replay skips for an erasure when the replay can't have hit its limit", () => {
    const chat = session(10);
    chat.connected();
    const step = feed(chat, welcome(210), sylo(15, "m-15"), sylo(210, "m-210"));
    expect(kinds(step)).toEqual(["welcome", "message", "message"]);
  });

  it("starts again from the top when it's ahead of your Sylo's transcript", () => {
    const chat = session(50);
    chat.connected();
    const step = feed(chat, welcome(2), person(1, "other-1"), sylo(2, "m-1"));
    expect(step.events[0]).toEqual({ kind: "welcome", latestSeq: 2, isReset: true });
    expect(kinds(step)).toEqual(["welcome", "message", "message"]);
    expect(chat.highestSeq).toBe(2);
  });

  it("starts over when it can't read the welcome, and stops for good on a newer major version", () => {
    const chat = session();
    chat.connected();
    const unreadable = chat.received('{"v":1,"type":"welcome","minor":"zero","latestSeq":0}');
    expect(unreadable.events).toEqual([{ kind: "unreadable", code: "invalid_frame" }]);
    expect(unreadable.shouldReconnect).toBe(true);
    expect(chat.received('{"v":2,"type":"welcome","minor":0,"latestSeq":0}').events).toEqual([{ kind: "outdated" }]);
    expect(chat.isOutdated).toBe(true);
    const other = session();
    open(other);
    feed(other, { type: "error", code: "unsupported_version", version: "2.0" });
    expect(other.isOutdated).toBe(true);
  });

  it("opens a companion's session at its first welcome on a home channel whose proof proved it (rule 968)", () => {
    const chat = new ChatSession({ afterSeq: 0, newId: () => "msg-1", companion: true });
    chat.connected({ proven: true });
    const step = feed(chat, { type: "welcome", minor: 111, latestSeq: 0, serverMinor: 111, activationKey: "AAAA" });
    expect(step.events.map((event) => event.kind)).toContain("welcome");
    expect(chat.isOpen).toBe(true);
    // the same welcome on a socket that proved nothing is a Sylo that takes no companion
    const plain = new ChatSession({ afterSeq: 0, newId: () => "msg-1", companion: true });
    plain.connected();
    expect(feed(plain, { type: "welcome", minor: 111, latestSeq: 0, serverMinor: 111, activationKey: "AAAA" }).events).toEqual([
      { kind: "companion_refused", code: "unavailable" },
    ]);
  });

  it("stops and asks for an update when a relay says this app can't reach the person's computer (rule 957)", () => {
    const chat = session();
    chat.connected();
    const step = feed(chat, { type: "error", code: "home_update_needed", version: "1.111" });
    expect(step.events).toEqual([{ kind: "outdated" }]);
    expect(chat.isOutdated).toBe(true);
  });
});

describe("the person's messages", () => {
  it("queues messages written before the welcome and sends them after it, in order", () => {
    const chat = session();
    expect(chat.send("first").frames).toEqual([]);
    expect(chat.send("second").frames).toEqual([]);
    chat.connected();
    expect(sent(feed(chat, welcome(0)))).toEqual([
      { type: "send", clientMessageId: "msg-1", text: "first" },
      { type: "send", clientMessageId: "msg-2", text: "second" },
    ]);
  });

  it("never waits on your Sylo: a message goes out at once, mid-reply, and is pending until its ack", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "presence", state: "thinking", since: AT }, { type: "delta", messageId: "m-1", text: "On it" });
    expect(sent(chat.send("and one more thing"))).toEqual([{ type: "send", clientMessageId: "msg-1", text: "and one more thing" }]);
    expect(chat.pending.map(({ text }) => text)).toEqual(["and one more thing"]);
    const step = feed(chat, { type: "ack", clientMessageId: "msg-1", seq: 1, at: AT }, person(1, "msg-1", "and one more thing"));
    expect(kinds(step)).toEqual(["acked", "message"]);
    expect(chat.pending).toEqual([]);
    expect(chat.streams.get("m-1")).toBe("On it");
  });

  it("sends into the side thread it's given, the main thread without one, and resends with the same thread", () => {
    const chat = session();
    open(chat);
    expect(sent(chat.send("in the side chat", { thread: "side-1" }))).toEqual([
      { type: "send", clientMessageId: "msg-1", text: "in the side chat", thread: "side-1" },
    ]);
    expect(sent(chat.send("in the main chat"))).toEqual([{ type: "send", clientMessageId: "msg-2", text: "in the main chat" }]);
    feed(chat, { type: "run_start", runId: "run-1", title: "Finding a dentist", at: AT });
    expect(sent(chat.steer("Saturdays only", "run-1", { thread: "side-1" }))).toEqual([
      { type: "steer", clientMessageId: "msg-3", runId: "run-1", text: "Saturdays only", thread: "side-1" },
    ]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcome(0))).map((frame) => (frame.type === "send" || frame.type === "steer" ? frame.thread : undefined))).toEqual([
      "side-1",
      undefined,
      "side-1",
    ]);
  });

  it("resends what wasn't acknowledged with the same ids after a reconnect", () => {
    const chat = session();
    open(chat);
    chat.send("one");
    chat.send("two");
    feed(chat, { type: "ack", clientMessageId: "msg-1", seq: 1, at: AT }, person(1, "msg-1", "one"));
    expect(kinds(chat.disconnected())).toEqual(["disconnected"]);
    expect(sent(chat.connected())[0]).toEqual({ type: "hello", minor: SESSION_MINOR, afterSeq: 1, client: CLIENT_NAME });
    expect(sent(feed(chat, welcome(1)))).toEqual([{ type: "send", clientMessageId: "msg-2", text: "two" }]);
  });

  describe("what a previous launch kept unsent (restorePending)", () => {
    /** The queue as a client keeps it on the device: JSON, read back by another launch. */
    const keptOf = (chat: ChatSession): unknown[] => JSON.parse(JSON.stringify(chat.pending)) as unknown[];
    /** A later launch: its own ids, so none is mistaken for one the first launch made. */
    const relaunch = (): ChatSession => {
      let next = 0;
      return new ChatSession({ afterSeq: 0, client: CLIENT_NAME, now: () => AT, newId: () => `later-${++next}` });
    };

    // breaks if a restored message goes under a new id (your Sylo would store it twice) or not at all
    it("sends each after the next welcome, once, under the id it was written with", () => {
      const first = session();
      first.send("one");
      first.send("two", { thread: "side-1" });
      const kept = keptOf(first);
      const chat = relaunch();
      chat.restorePending(kept);
      expect(open(chat).filter((frame) => frame.type === "send")).toEqual([
        { type: "send", clientMessageId: "msg-1", text: "one" },
        { type: "send", clientMessageId: "msg-2", text: "two", thread: "side-1" },
      ]);
      expect(chat.pending.map((pending) => pending.thread)).toEqual([undefined, "side-1"]);
    });

    // a double restore (the cache opening twice, two launches killed before the ack) must not double-send: one frame per id, and the same id each
    // launch, which your Sylo stores once (rule 18)
    it("queues a message once however often it is taken back, and the next launch sends the same id again", () => {
      const first = session();
      first.send("only once");
      const kept = keptOf(first);
      const second = relaunch();
      second.restorePending(kept);
      second.restorePending(kept);
      expect(second.pending).toHaveLength(1);
      const sentSecond = open(second).filter((frame) => frame.type === "send");
      // killed again before the ack: the third launch takes back what the second kept
      const third = relaunch();
      third.restorePending(keptOf(second));
      third.restorePending(kept);
      const sentThird = open(third).filter((frame) => frame.type === "send");
      expect(sentSecond).toEqual([{ type: "send", clientMessageId: "msg-1", text: "only once" }]);
      expect(sentThird).toEqual(sentSecond);
    });

    it("puts what it takes back ahead of what was written since while no connection is open, and sends it at once on an open one", () => {
      const first = session();
      first.send("written before the kill");
      const kept = keptOf(first);
      const closed = relaunch();
      closed.send("written since");
      closed.restorePending(kept);
      expect(closed.pending.map((pending) => pending.text)).toEqual(["written before the kill", "written since"]);
      const opened = relaunch();
      open(opened);
      expect(sent(opened.restorePending(kept))).toEqual([{ type: "send", clientMessageId: "msg-1", text: "written before the kill" }]);
    });

    it("takes back a steer and a card's answer, and settles each with its ack as any message", () => {
      const kept = [
        { frame: { type: "steer", clientMessageId: "s-1", runId: "run-1", text: "faster" }, text: "faster" },
        { frame: { type: "card_answer", clientMessageId: "a-1", cardId: "card-1", chosen: ["yes"] }, text: "Yes", thread: "side-2" },
      ];
      const chat = relaunch();
      chat.restorePending(kept);
      expect(open(chat).map((frame) => frame.type)).toEqual(expect.arrayContaining(["steer", "card_answer"]));
      const step = feed(chat, { type: "ack", clientMessageId: "s-1", seq: 1, at: AT }, { type: "ack", clientMessageId: "a-1", seq: 2, at: AT });
      expect(kinds(step)).toEqual(["acked", "acked"]);
      expect(chat.pending).toEqual([]);
    });

    it("leaves anything the codec would refuse, and anything that is not one of the person's messages", () => {
      const chat = relaunch();
      chat.restorePending([
        null,
        "send",
        { frame: { type: "stop" }, text: "stop" },
        { frame: { type: "send", clientMessageId: "", text: "no id" }, text: "no id" },
        { frame: { type: "send", clientMessageId: "c-1", text: "" }, text: "" },
        { frame: { type: "send", clientMessageId: "c-2", text: "words" }, text: 2 },
        { frame: { type: "send", clientMessageId: "c-3", text: "words", extra: "rides along" }, text: "words" },
      ]);
      expect(chat.pending).toEqual([]);
    });

    it("queues a send under the id the client made once, however often it is sent", () => {
      const chat = session();
      chat.send("held", { clientMessageId: "held-1" });
      chat.send("held", { clientMessageId: "held-1" });
      expect(open(chat).filter((frame) => frame.type === "send")).toEqual([{ type: "send", clientMessageId: "held-1", text: "held" }]);
    });
  });

  it("shows a message once when the replay brings it and the resend's ack repeats it", () => {
    const chat = session();
    open(chat);
    chat.send("lost ack");
    chat.disconnected();
    chat.connected();
    const step = feed(chat, welcome(1), person(1, "msg-1", "lost ack"), idle, pong, { type: "ack", clientMessageId: "msg-1", seq: 1, at: AT });
    expect(step.events.filter((event) => event.kind === "message")).toHaveLength(1);
    expect(kinds(step)).not.toContain("acked");
    expect(chat.pending).toEqual([]);
  });

  it("shows a repeated seq once", () => {
    const chat = session();
    open(chat);
    expect(kinds(feed(chat, sylo(1, "m-1"), sylo(1, "m-1"), sylo(2, "m-2")))).toEqual(["message", "message"]);
  });

  it("drops a refused message from the queue and says so, instead of resending it", () => {
    const chat = session();
    open(chat);
    chat.send("refused");
    const step = feed(chat, { type: "error", code: "invalid_frame", version: "1.0", clientMessageId: "msg-1" });
    expect(step.events).toEqual([
      { kind: "refused", code: "invalid_frame", pending: { frame: { type: "send", clientMessageId: "msg-1", text: "refused" }, text: "refused" } },
    ]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcome(0)))).toEqual([]);
  });

  it("says ADVERTISED_CAPS' send_not_kept, and shows a message the server could not keep as not sent, which it doesn't send again (rule 17)", () => {
    expect(ADVERTISED_CAPS).toContain("send_not_kept");
    const chat = session();
    open(chat);
    chat.send("not kept");
    const step = chat.received(
      encodeServerFrame(
        { type: "error", code: "not_kept", version: "1.273", clientMessageId: "msg-1" },
        { minor: CAPS_MINOR, caps: new Set(["send_not_kept"]) },
      ),
    );
    expect(step.events).toEqual([
      { kind: "refused", code: "not_kept", pending: { frame: { type: "send", clientMessageId: "msg-1", text: "not kept" }, text: "not kept" } },
    ]);
    expect(chat.pending).toEqual([]);
  });

  it("reads that the backend holds no such account, for a session and for a message, which it doesn't send again (rule 262)", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(UNKNOWN_ACCOUNT_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(UI_BLOCKS_MINOR);
    const chat = session();
    open(chat);
    chat.send("anyone there?");
    const step = feed(
      chat,
      { type: "error", code: "unknown_account", version: "1.21" },
      { type: "error", code: "unknown_account", version: "1.21", clientMessageId: "msg-1" },
    );
    expect(step.events).toEqual([
      { kind: "refused", code: "unknown_account" },
      {
        kind: "refused",
        code: "unknown_account",
        pending: { frame: { type: "send", clientMessageId: "msg-1", text: "anyone there?" }, text: "anyone there?" },
      },
    ]);
    expect(chat.pending).toEqual([]);
  });

  it("refuses text the protocol can't carry without sending anything", () => {
    const chat = session();
    open(chat);
    expect(chat.send("").events).toEqual([{ kind: "not_sent", problem: "empty" }]);
    expect(chat.send("x".repeat(16_001)).events).toEqual([{ kind: "not_sent", problem: "too_long" }]);
    expect(chat.send("\ud800").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(sent(chat.send("😀".repeat(16_000)))).toHaveLength(1);
    expect(chat.pending).toHaveLength(1);
  });

  it("says typing at most once a second, and only while connected", () => {
    let now = AT;
    const chat = session(0, () => now);
    expect(chat.typing().frames).toEqual([]);
    open(chat);
    expect(sent(chat.typing())).toEqual([{ type: "typing" }]);
    now += 999;
    expect(chat.typing().frames).toEqual([]);
    now += 1;
    expect(sent(chat.typing())).toEqual([{ type: "typing" }]);
  });

  it("says typing at the first key after a send, however recently it said it before", () => {
    let now = AT;
    const chat = session(0, () => now);
    open(chat);
    expect(sent(chat.typing())).toEqual([{ type: "typing" }]);
    now += 300;
    expect(sent(chat.send("Dinner Friday?"))).toHaveLength(1);
    now += 200;
    expect(sent(chat.typing())).toEqual([{ type: "typing" }]);
    now += 999;
    expect(chat.typing().frames).toEqual([]);
  });
});

describe("stop", () => {
  it("stops the turn or one run on an open connection, and is never queued or resent", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "run_start", runId: "run-1", title: "Finding dentists", at: AT });
    expect(sent(chat.stop())).toEqual([{ type: "stop" }]);
    expect(sent(chat.stop("run-1"))).toEqual([{ type: "stop", runId: "run-1" }]);
    expect(chat.stop("run-9").events).toEqual([{ kind: "not_sent", problem: "no_run" }]);
    chat.disconnected();
    const offline = chat.stop();
    expect(offline.frames).toEqual([]);
    expect(offline.events).toEqual([{ kind: "stop_not_sent" }]);
    chat.connected();
    const resent = sent(feed(chat, welcome(0), idle, { type: "run_start", runId: "run-1", title: "Finding dentists", at: AT }, pong));
    expect(resent.filter((frame) => frame.type === "stop")).toEqual([]);
  });
});

describe("not now on a wait (rule 342)", () => {
  const waiting = (runId = "run-1") => ({ type: "run_update" as const, runId, state: "waiting" as const, handover: true as const });

  it("stops the run now on an open connection and keeps the decision, sending it again after each sync that still shows the run waiting", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting());
    expect(sent(chat.declineWait("run-1"))).toEqual([{ type: "stop", runId: "run-1" }]);
    chat.disconnected();
    // offline: nothing is sent, and no notice says the decision was lost, as it is kept
    const offline = chat.declineWait("run-1");
    expect(offline.frames).toEqual([]);
    expect(offline.events.some((event) => event.kind === "stop_not_sent" || event.kind === "not_sent")).toBe(false);
    chat.connected();
    const resent = sent(feed(chat, welcome(0), idle, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting(), pong));
    expect(resent.filter((frame) => frame.type === "stop")).toEqual([{ type: "stop", runId: "run-1" }]);
  });

  it("is settled by a run the sync shows going again or no longer shows, and sends nothing then", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting());
    chat.disconnected();
    chat.declineWait("run-1");
    chat.connected();
    // the run went on meanwhile: the wait that was turned down is over
    const onward = sent(feed(chat, welcome(0), idle, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, pong));
    expect(onward.filter((frame) => frame.type === "stop")).toEqual([]);
    chat.disconnected();
    chat.connected();
    const later = sent(feed(chat, welcome(0), idle, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting(), pong));
    expect(later.filter((frame) => frame.type === "stop")).toEqual([]);
  });

  it("is about the wait it was made on: a run the sync shows held by the person, or on another wait, is not stopped", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting());
    chat.disconnected();
    chat.declineWait("run-1");
    // meanwhile the person took the browser over on another device: the run waits, but on them
    chat.connected();
    const held = sent(
      feed(
        chat,
        welcome(0),
        idle,
        { type: "run_start", runId: "run-1", title: "Signing in", at: AT },
        { type: "run_update", runId: "run-1", state: "waiting", control: "person" },
        pong,
      ),
    );
    expect(held.filter((frame) => frame.type === "stop")).toEqual([]);
    // and the decline is gone, so a later sync that shows a hand-over again does not stop it either
    chat.disconnected();
    chat.connected();
    const later = sent(feed(chat, welcome(0), idle, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting(), pong));
    expect(later.filter((frame) => frame.type === "stop")).toEqual([]);
  });

  it("is settled by a run heard going on between the decline and the sync, even when it waits on the same kind of wait again", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting());
    chat.declineWait("run-1");
    feed(chat, { type: "run_update", runId: "run-1", state: "running" }, waiting());
    chat.disconnected();
    chat.connected();
    const resent = sent(feed(chat, welcome(0), idle, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting(), pong));
    expect(resent.filter((frame) => frame.type === "stop")).toEqual([]);
  });

  it("is kept across a restart of the app: taken back, it is sent after the sync that shows the same wait, and not after one that shows another", () => {
    const first = session();
    open(first);
    feed(first, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting());
    first.disconnected();
    first.declineWait("run-1");
    const kept = first.declinedWaits;
    expect(Object.keys(kept)).toEqual(["run-1"]);
    // the app was killed; the next launch takes it back before its connection opens
    const same = session();
    same.restoreDeclinedWaits(kept);
    same.connected();
    const resent = sent(feed(same, welcome(0), idle, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting(), pong));
    expect(resent.filter((frame) => frame.type === "stop")).toEqual([{ type: "stop", runId: "run-1" }]);
    // a launch whose cache opens after its first sync settles it the same way: the stop goes at once while the run still shows that wait
    const late = session();
    late.connected();
    feed(late, welcome(0), idle, { type: "run_start", runId: "run-1", title: "Signing in", at: AT }, waiting(), pong);
    expect(sent(late.restoreDeclinedWaits(kept)).filter((frame) => frame.type === "stop")).toEqual([{ type: "stop", runId: "run-1" }]);
    const other = session();
    other.restoreDeclinedWaits(kept);
    other.connected();
    const held = sent(
      feed(
        other,
        welcome(0),
        idle,
        { type: "run_start", runId: "run-1", title: "Signing in", at: AT },
        { type: "run_update", runId: "run-1", state: "waiting", control: "person" },
        pong,
      ),
    );
    expect(held.filter((frame) => frame.type === "stop")).toEqual([]);
  });

  it("asks nothing for a run the session does not hold", () => {
    const chat = session();
    open(chat);
    expect(chat.declineWait("run-9").events).toEqual([{ kind: "not_sent", problem: "no_run" }]);
  });
});

describe("your Sylo's replies", () => {
  it("passes each delta on, and gives the committed message with what its deltas built, which it replaces", () => {
    const chat = session();
    open(chat);
    const streamed = feed(chat, { type: "delta", messageId: "m-1", text: "Hello" }, { type: "delta", messageId: "m-1", text: " there" });
    expect(streamed.events).toEqual([
      { kind: "delta", messageId: "m-1", text: "Hello" },
      { kind: "delta", messageId: "m-1", text: " there" },
    ]);
    expect([...chat.streams]).toEqual([["m-1", "Hello there"]]);
    const step = feed(chat, sylo(1, "m-1", "Hello there!"), sylo(2, "m-2", "Never streamed"));
    expect(step.events).toEqual([
      { kind: "message", message: { type: "message", seq: 1, at: AT + 1, from: "sylo", text: "Hello there!", messageId: "m-1" }, streamed: "Hello there" },
      { kind: "message", message: { type: "message", seq: 2, at: AT + 2, from: "sylo", text: "Never streamed", messageId: "m-2" } },
    ]);
    expect(chat.streams.size).toBe(0);
  });

  it("hands on a delta that replaces, and compares the committed message with what the replaced and later deltas built; an empty one forgets the stream", () => {
    const chat = session();
    open(chat);
    const taken = feed(
      chat,
      { type: "delta", messageId: "m-1", text: "Done, I booked it" },
      { type: "delta", messageId: "m-1", text: "Not yet", replace: true },
      { type: "delta", messageId: "m-1", text: ", still checking" },
    );
    expect(taken.events).toEqual([
      { kind: "delta", messageId: "m-1", text: "Done, I booked it" },
      { kind: "delta", messageId: "m-1", text: "Not yet", replace: true },
      { kind: "delta", messageId: "m-1", text: ", still checking" },
    ]);
    expect([...chat.streams]).toEqual([["m-1", "Not yet, still checking"]]);
    expect(feed(chat, { type: "delta", messageId: "m-1", text: "", replace: true }).events).toEqual([
      { kind: "delta", messageId: "m-1", text: "", replace: true },
    ]);
    expect(chat.streams.size).toBe(0);
    feed(chat, { type: "delta", messageId: "m-1", text: "Could not" });
    expect(feed(chat, sylo(1, "m-1", "Could not.")).events).toEqual([
      { kind: "message", message: { type: "message", seq: 1, at: AT + 1, from: "sylo", text: "Could not.", messageId: "m-1" }, streamed: "Could not" },
    ]);
  });

  it("passes each step on as it comes", () => {
    const chat = session();
    open(chat);
    const step = { type: "step", stepId: "step-1", state: "running", kind: "read", label: "Reading example.com", site: "example.com" } as const;
    expect(feed(chat, step).events).toEqual([{ kind: "step", step }]);
  });

  it("says which side thread a streamed reply is in", () => {
    const chat = session();
    open(chat);
    expect(feed(chat, { type: "delta", messageId: "m-1", text: "Two of them", thread: "side-1" }).events).toEqual([
      { kind: "delta", messageId: "m-1", text: "Two of them", thread: "side-1" },
    ]);
  });

  it("drops unfinished streams on a new welcome, whose sync streams again what's still being written", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "delta", messageId: "m-1", text: "Half a th" });
    chat.disconnected();
    expect(chat.streams.size).toBe(0);
    chat.connected();
    feed(chat, { type: "delta", messageId: "m-2", text: "stale" }, welcome(0));
    expect(chat.streams.size).toBe(0);
    feed(chat, idle, { type: "delta", messageId: "m-1", text: "Half a thought" });
    expect([...chat.streams]).toEqual([["m-1", "Half a thought"]]);
  });

  it("reports presence only when the state or its label changes", () => {
    const chat = session();
    open(chat);
    const thinking: ServerFrame = { type: "presence", state: "thinking", since: AT + 5 };
    const labelled: ServerFrame = { type: "presence", state: "working", since: AT + 6, label: "Checking flights" };
    expect(kinds(feed(chat, thinking, { ...thinking, since: AT + 7 }, labelled, labelled))).toEqual(["presence", "presence"]);
    expect(chat.presence?.label).toBe("Checking flights");
  });
});

describe("runs", () => {
  it("follows a run from start to end, and steers the latest run, or sends when none is going", () => {
    const chat = session();
    open(chat);
    const started = feed(
      chat,
      { type: "run_start", runId: "run-1", title: "Finding dentists", at: AT },
      { type: "run_start", runId: "run-2", title: "Booking a table", at: AT },
      { type: "run_update", runId: "run-1", state: "waiting", label: "Needs your pick" },
    );
    expect(kinds(started)).toEqual(["run_start", "run_start", "run_update"]);
    expect(sent(chat.steer("only Saturdays", "run-1"))).toEqual([{ type: "steer", clientMessageId: "msg-1", runId: "run-1", text: "only Saturdays" }]);
    expect(sent(chat.steer("for four"))).toEqual([{ type: "steer", clientMessageId: "msg-2", runId: "run-2", text: "for four" }]);
    const ended = feed(
      chat,
      { type: "run_end", runId: "run-1", outcome: "done", at: AT + 60_000 },
      { type: "run_end", runId: "run-2", outcome: "stopped", at: AT + 61_000 },
    );
    expect(ended.events).toEqual([
      {
        kind: "run_end",
        run: { runId: "run-1", title: "Finding dentists", state: "waiting", label: "Needs your pick", startedAt: AT },
        outcome: "done",
        at: AT + 60_000,
      },
      { kind: "run_end", run: { runId: "run-2", title: "Booking a table", state: "running", startedAt: AT }, outcome: "stopped", at: AT + 61_000 },
    ]);
    const step = chat.steer("anything new?");
    expect(kinds(step)).toEqual(["steered_as_message"]);
    expect(sent(step)).toEqual([{ type: "send", clientMessageId: "msg-3", text: "anything new?" }]);
  });

  it("keeps the side thread a run was started from, through its updates to its end", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "run_start", runId: "run-1", title: "Comparing prices", at: AT, thread: "side-1" });
    expect(chat.runs.get("run-1")).toEqual({ runId: "run-1", title: "Comparing prices", state: "running", thread: "side-1", startedAt: AT });
    feed(chat, { type: "run_update", runId: "run-1", state: "waiting", label: "Needs your pick" });
    expect(chat.runs.get("run-1")?.thread).toBe("side-1");
    expect(feed(chat, { type: "run_end", runId: "run-1", outcome: "done", at: AT }).events).toEqual([
      {
        kind: "run_end",
        run: { runId: "run-1", title: "Comparing prices", state: "waiting", label: "Needs your pick", thread: "side-1", startedAt: AT },
        outcome: "done",
        at: AT,
      },
    ]);
  });

  it("keeps when a run started through its updates, and the time your Sylo gives its end", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "run_start", runId: "run-1", title: "Finding dentists", at: AT - 5000 });
    feed(chat, { type: "run_update", runId: "run-1", state: "waiting" }, { type: "run_update", runId: "run-1", state: "running", label: "Calling" });
    expect(chat.runs.get("run-1")?.startedAt).toBe(AT - 5000);
    const [ended] = feed(chat, { type: "run_end", runId: "run-1", outcome: "failed", at: AT + 9000 }).events;
    expect(ended).toMatchObject({ kind: "run_end", outcome: "failed", at: AT + 9000, run: { startedAt: AT - 5000 } });
  });

  it("tells a run it lets go past the runs it follows, the oldest, so nothing takes it for ended", () => {
    const chat = session();
    open(chat);
    const starts = Array.from({ length: MAX_RUNS }, (_, n): ServerFrame => ({ type: "run_start", runId: `run-${n}`, title: `Run ${n}`, at: AT + n }));
    expect(kinds(feed(chat, ...starts))).toEqual(Array.from({ length: MAX_RUNS }, () => "run_start"));
    const one = feed(chat, { type: "run_start", runId: "run-new", title: "One too many", at: AT + 999 });
    expect(one.events).toEqual([
      { kind: "run_dropped", run: { runId: "run-0", title: "Run 0", state: "running", startedAt: AT } },
      { kind: "run_start", run: { runId: "run-new", title: "One too many", state: "running", startedAt: AT + 999 } },
    ]);
    expect(chat.runs.size).toBe(MAX_RUNS);
    expect(chat.runs.has("run-0")).toBe(false);
    // nothing more is heard of it, its end included
    expect(feed(chat, { type: "run_end", runId: "run-0", outcome: "done", at: AT + 2000 }).events).toEqual([]);
  });

  it("hears in a sync of minor 8 how a run it held ended while it was away, and ignores the end of one it never held", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "run_start", runId: "run-1", title: "Finding dentists", at: AT }, { type: "run_start", runId: "run-2", title: "Booking", at: AT });
    chat.disconnected();
    chat.connected();
    const step = feed(
      chat,
      { type: "welcome", minor: 8, latestSeq: 0 },
      idle,
      { type: "run_start", runId: "run-2", title: "Booking", at: AT },
      { type: "run_end", runId: "run-1", outcome: "stopped", at: AT + 4000 },
      { type: "run_end", runId: "run-9", outcome: "done", at: AT + 5000 },
      pong,
    );
    expect(step.events.filter((event) => event.kind === "run_end")).toEqual([
      { kind: "run_end", run: { runId: "run-1", title: "Finding dentists", state: "running", startedAt: AT }, outcome: "stopped", at: AT + 4000 },
    ]);
    expect([...chat.runs.keys()]).toEqual(["run-2"]);
  });

  it("doesn't announce again what the sync repeats, and forgets runs and cards it no longer names", () => {
    const chat = session();
    open(chat);
    feed(chat, { type: "run_start", runId: "run-1", title: "Gone", at: AT }, { type: "run_start", runId: "run-2", title: "Still going", at: AT }, card());
    chat.disconnected();
    chat.connected();
    const step = feed(chat, welcome(0), idle, { type: "run_start", runId: "run-2", title: "Still going", at: AT }, pong);
    expect(kinds(step)).toEqual(["welcome", "synced"]);
    expect([...chat.runs.keys()]).toEqual(["run-2"]);
    expect(chat.cards.size).toBe(0);
  });
});

function card(changes: Partial<CardFrame> = {}): CardFrame {
  return {
    type: "card",
    cardId: "card-1",
    kind: "choice",
    state: "open",
    title: "Which day suits you?",
    options: [
      { id: "tue", label: "Tuesday" },
      { id: "sat", label: "Saturday" },
      { id: "sun", label: "Sunday" },
    ],
    multiple: false,
    ...changes,
  };
}

describe("cards", () => {
  it("answers the latest open card with the options' ids, as a message that waits for its ack", () => {
    const chat = session();
    open(chat);
    expect(kinds(feed(chat, card(), card()))).toEqual(["card"]);
    const step = chat.answerCard(undefined, ["sat"]);
    expect(sent(step)).toEqual([{ type: "card_answer", clientMessageId: "msg-1", cardId: "card-1", chosen: ["sat"] }]);
    expect(chat.pending.map(({ text }) => text)).toEqual(["Saturday"]);
    expect(kinds(feed(chat, card({ state: "answered", chosen: ["sat"] })))).toEqual(["card"]);
    expect(chat.cards.size).toBe(0);
    expect(chat.answerCard(undefined, ["tue"]).events).toEqual([{ kind: "not_sent", problem: "no_card" }]);
  });

  it("refuses choices the card can't take before anything is sent", () => {
    const chat = session();
    open(chat);
    feed(chat, card(), card({ cardId: "card-2", multiple: true }));
    expect(chat.answerCard("card-1", ["mon"]).events).toEqual([{ kind: "not_sent", problem: "bad_choice" }]);
    expect(chat.answerCard("card-1", ["tue", "sat"]).events).toEqual([{ kind: "not_sent", problem: "bad_choice" }]);
    expect(chat.answerCard(undefined, ["tue", "tue"]).events).toEqual([{ kind: "not_sent", problem: "bad_choice" }]);
    expect(chat.answerCard(undefined, []).events).toEqual([{ kind: "not_sent", problem: "bad_choice" }]);
    expect(sent(chat.answerCard(undefined, ["tue", "sun"]))).toEqual([
      { type: "card_answer", clientMessageId: "msg-1", cardId: "card-2", chosen: ["tue", "sun"] },
    ]);
  });
});

describe("approval cards", () => {
  const approvalCard = (state: "open" | "approved" | "declined" | "expired" | "closed", outcome?: "done"): ServerFrame => ({
    type: "card",
    cardId: "card-9",
    kind: "approval",
    state,
    action: "oWF2AQ",
    expires: AT + 60_000,
    ...(outcome === undefined ? {} : { outcome }),
  });
  const minor3 = (latestSeq = 0): ServerFrame => ({ type: "welcome", minor: 3, latestSeq });

  it("keeps the open ones apart from choice cards, and tells each change once", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor3(), idle, pong);
    expect(feed(chat, approvalCard("open"), approvalCard("open")).events).toEqual([{ kind: "approval", card: approvalCard("open") }]);
    expect([...chat.approvals.keys()]).toEqual(["card-9"]);
    expect(chat.cards.size).toBe(0);
    expect(feed(chat, approvalCard("approved"), approvalCard("approved", "done")).events).toEqual([
      { kind: "approval", card: approvalCard("approved") },
      { kind: "approval", card: approvalCard("approved", "done") },
    ]);
    expect(chat.approvals.size).toBe(0);
  });

  it("sends an approval or a decline at once and keeps it until the card shows what became of it", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor3(), idle, approvalCard("open"), pong);
    expect(sent(chat.approve("card-9", "c2lnbmVk"))).toEqual([{ type: "approve", cardId: "card-9", approval: "c2lnbmVk" }]);
    expect(chat.answering).toEqual(new Map([["card-9", "approve"]]));
    feed(chat, approvalCard("approved"));
    expect(chat.answering.size).toBe(0);
  });

  it("drops an answer your Sylo refused, saying why, and the card stays open for another", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor3(), idle, approvalCard("open"), pong);
    chat.approve("card-9", "c2lnbmVk");
    expect(feed(chat, { type: "approval_refused", cardId: "card-9", code: "expired" }).events).toEqual([
      { kind: "approval_refused", cardId: "card-9", code: "expired" },
    ]);
    expect(chat.answering.size).toBe(0);
    expect(sent(chat.decline("card-9"))).toEqual([{ type: "decline", cardId: "card-9" }]);
  });

  it("sends an answer again after a sync that still shows the card open, and forgets one the sync no longer shows", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor3(), idle, approvalCard("open"), pong);
    chat.approve("card-9", "c2lnbmVk");
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor3(), idle, approvalCard("open"), pong))).toEqual([{ type: "approve", cardId: "card-9", approval: "c2lnbmVk" }]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor3(), idle, pong))).toEqual([]);
    expect(chat.approvals.size).toBe(0);
    expect(chat.answering.size).toBe(0);
  });

  it("answers only an open card it knows, with an approval the frame can carry", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor3(), idle, pong);
    expect(chat.approve("card-9", "c2lnbmVk").events).toEqual([{ kind: "not_sent", problem: "no_card" }]);
    feed(chat, approvalCard("open"));
    expect(chat.approve("card-9", "not base64url!").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(chat.answering.size).toBe(0);
  });

  /** The open card again, under the same id, with other members: what a server in the wrong hands would send to swap an action. */
  const swapped = (changes: Partial<{ action: string; expires: number; thread: string; runId: string }>): ServerFrame =>
    ({ ...approvalCard("open"), ...changes }) as ServerFrame;
  const withCard = (): ChatSession => {
    const chat = session();
    chat.connected();
    feed(chat, minor3(), idle, approvalCard("open"), pong);
    return chat;
  };

  it("holds an open card as it opened: another action under its id is never kept, and no approval goes out under that card again", () => {
    const chat = withCard();
    expect(feed(chat, swapped({ action: "b3RoZXI" })).events).toEqual([{ kind: "approval_changed", cardId: "card-9" }]);
    expect(chat.approvals.get("card-9")).toEqual(approvalCard("open"));
    expect([...chat.changedApprovals]).toEqual(["card-9"]);
    const refused = chat.approve("card-9", "c2lnbmVk");
    expect(refused.events).toEqual([{ kind: "not_sent", problem: "card_changed" }]);
    expect(refused.frames).toEqual([]);
    expect(chat.answering.size).toBe(0);
    // The first action coming back doesn't mend it, and says nothing new: the card stays one no device signs under.
    expect(feed(chat, approvalCard("open"), swapped({ action: "b3RoZXI" })).events).toEqual([]);
    expect(chat.approve("card-9", "c2lnbmVk").frames).toEqual([]);
    expect([...chat.changedApprovals]).toEqual(["card-9"]);
  });

  it.each([
    ["time limit", { expires: AT + 120_000 }],
    ["thread", { thread: "side-1" }],
    ["run", { runId: "run-1" }],
  ])("takes the same action with another %s for a change too", (_member, changes) => {
    const chat = withCard();
    expect(feed(chat, swapped(changes)).events).toEqual([{ kind: "approval_changed", cardId: "card-9" }]);
    expect(chat.approvals.get("card-9")).toEqual(approvalCard("open"));
    expect(chat.approve("card-9", "c2lnbmVk").events).toEqual([{ kind: "not_sent", problem: "card_changed" }]);
  });

  it("still declines a card that changed, and keeps the decline until the card shows what became of it", () => {
    const chat = withCard();
    feed(chat, swapped({ action: "b3RoZXI" }));
    expect(sent(chat.decline("card-9"))).toEqual([{ type: "decline", cardId: "card-9" }]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor3(), idle, swapped({ action: "b3RoZXI" }), pong))).toEqual([{ type: "decline", cardId: "card-9" }]);
    expect(feed(chat, { ...swapped({ action: "b3RoZXI" }), state: "declined" } as ServerFrame).events).toHaveLength(1);
    expect(chat.approvals.size + chat.changedApprovals.size + chat.answering.size).toBe(0);
  });

  it("takes back an approval on its way when its card changes, and never sends it again", () => {
    const chat = withCard();
    chat.approve("card-9", "c2lnbmVk");
    feed(chat, swapped({ action: "b3RoZXI" }));
    expect(chat.answering.size).toBe(0);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor3(), idle, swapped({ action: "b3RoZXI" }), pong))).toEqual([]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor3(), idle, approvalCard("open"), pong))).toEqual([]);
    expect([...chat.changedApprovals]).toEqual(["card-9"]);
  });

  it("takes a change that a sync brings after a reconnect as one that came live, with an approval signed meanwhile", () => {
    const chat = withCard();
    chat.disconnected();
    // Signed while away, for the card as it was shown: it waits for the sync, which shows another action under the id.
    chat.approve("card-9", "c2lnbmVk");
    chat.connected();
    const step = feed(chat, minor3(), idle, swapped({ action: "b3RoZXI" }), pong);
    expect(kinds(step)).toContain("approval_changed");
    expect(sent(step)).toEqual([]);
    expect(chat.approvals.get("card-9")).toEqual(approvalCard("open"));
    expect([...chat.changedApprovals]).toEqual(["card-9"]);
  });

  it("lets a card that changed go when it settles or a sync no longer shows it, and reads a card that opens after as a new one", () => {
    const settled = withCard();
    feed(settled, swapped({ action: "b3RoZXI" }), { ...swapped({ action: "b3RoZXI" }), state: "closed" } as ServerFrame);
    expect(settled.approvals.size + settled.changedApprovals.size).toBe(0);
    // Another action under a new id is an ordinary card; so is one under an id no card is open for.
    const other = { ...swapped({ action: "b3RoZXI" }), cardId: "card-10" } as ServerFrame;
    expect(feed(settled, other, swapped({ action: "b3RoZXI" })).events).toEqual([
      { kind: "approval", card: other },
      { kind: "approval", card: swapped({ action: "b3RoZXI" }) },
    ]);
    expect(settled.changedApprovals.size).toBe(0);
    expect(sent(settled.approve("card-9", "c2lnbmVk"))).toEqual([{ type: "approve", cardId: "card-9", approval: "c2lnbmVk" }]);

    const dropped = withCard();
    feed(dropped, swapped({ action: "b3RoZXI" }));
    dropped.disconnected();
    dropped.connected();
    feed(dropped, minor3(), idle, pong);
    expect(dropped.approvals.size + dropped.changedApprovals.size).toBe(0);
  });

  it("leaves every other card as it was when one changes", () => {
    const chat = withCard();
    const other = { ...approvalCard("open"), cardId: "card-10" } as ServerFrame;
    feed(chat, other, swapped({ action: "b3RoZXI" }));
    expect([...chat.changedApprovals]).toEqual(["card-9"]);
    expect(sent(chat.approve("card-10", "c2lnbmVk"))).toEqual([{ type: "approve", cardId: "card-10", approval: "c2lnbmVk" }]);
  });

  it("lets the oldest card go to hold a sixty-fifth, and its answer and its mark with it: neither reaches a later card of its id", () => {
    const others = Array.from({ length: 64 }, (_, n) => ({ ...approvalCard("open"), cardId: `other-${n}` }) as ServerFrame);
    const again = swapped({ action: "b3RoZXI" });
    // A yes on its way for the card as it was shown, when sixty-four more cards open.
    const answered = withCard();
    answered.approve("card-9", "c2lnbmVk");
    feed(answered, ...others);
    expect(answered.approvals.size).toBe(64);
    expect(answered.approvals.has("card-9")).toBe(false);
    expect(answered.answering.size).toBe(0);
    // Another action under the id is a new card: no yes is on its way for it, and the earlier approval never goes out under it.
    expect(feed(answered, again).events).toEqual([{ kind: "approval", card: again }]);
    expect(answered.answering.size).toBe(0);
    answered.disconnected();
    answered.connected();
    expect(sent(feed(answered, minor3(), idle, again, pong))).toEqual([]);

    // A card that changed, then let go: the id starts afresh, as after a sync that no longer shows it.
    const marked = withCard();
    feed(marked, again, ...others);
    expect(marked.changedApprovals.size).toBe(0);
    expect(feed(marked, again).events).toEqual([{ kind: "approval", card: again }]);
    expect(marked.changedApprovals.size).toBe(0);
    expect(sent(marked.approve("card-9", "c2lnbmVk"))).toEqual([{ type: "approve", cardId: "card-9", approval: "c2lnbmVk" }]);
  });
});

describe("routines", () => {
  const routineId = "morningBriefOnWeekdays";
  const rootId = "r".repeat(43);
  const renewalId = "n".repeat(43);
  const routineCard = (state: "open" | "signed" | "declined" | "expired" | "closed"): ServerFrame => ({
    type: "card",
    cardId: "card-7",
    kind: "routine",
    state,
    schedule: { tz: "Europe/Lisbon", at: [420], days: [1, 2, 3, 4, 5] },
    scopes: ["connectors", "core"],
    expires: AT + 60_000,
  });
  const listed = (state: "active" | "paused" | "stopping", intent = rootId): ServerFrame => ({
    type: "routines",
    routines: [
      {
        routine: routineId,
        title: "Morning brief",
        schedule: { tz: "Europe/Lisbon", at: [420] },
        scopes: [{ scope: "core", epoch: 1 }],
        root: rootId,
        intent,
        exp: AT + 400 * 86_400_000,
        state,
        ...(state === "active" ? { next: AT + 3_600_000 } : {}),
      },
    ],
  });
  const minor4 = (latestSeq = 0): ServerFrame => ({ type: "welcome", minor: 4, latestSeq });
  const minor3 = (latestSeq = 0): ServerFrame => ({ type: "welcome", minor: 3, latestSeq });

  it("offers the newest minor, and on a connection of minor 4 keeps open routine cards apart from the others and tells each change once", () => {
    const chat = session();
    expect(sent(chat.connected())[0]).toMatchObject({ type: "hello", minor: SESSION_MINOR });
    feed(chat, minor4(), idle, pong);
    expect(feed(chat, routineCard("open"), routineCard("open")).events).toEqual([{ kind: "routine_card", card: routineCard("open") }]);
    expect([...chat.routineCards.keys()]).toEqual(["card-7"]);
    expect(chat.cards.size + chat.approvals.size).toBe(0);
    expect(feed(chat, routineCard("signed")).events).toEqual([{ kind: "routine_card", card: routineCard("signed") }]);
    expect(chat.routineCards.size).toBe(0);
  });

  it("sends a routine intent or a decline at once and keeps it until the card shows what became of it", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor4(), idle, routineCard("open"), pong);
    expect(chat.takesRoutines).toBe(true);
    expect(sent(chat.signRoutine("card-7", "aW50ZW50"))).toEqual([{ type: "routine_intent", intent: "aW50ZW50", cardId: "card-7" }]);
    expect(chat.routineAnswering).toEqual(new Map([["card-7", "sign"]]));
    feed(chat, routineCard("signed"));
    expect(chat.routineAnswering.size).toBe(0);
  });

  it("drops an intent your Sylo refused, saying why, and the card stays open for a decline", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor4(), idle, routineCard("open"), pong);
    chat.signRoutine("card-7", "aW50ZW50");
    expect(feed(chat, { type: "routine_refused", cardId: "card-7", code: "wrong_routine" }).events).toEqual([
      { kind: "routine_refused", cardId: "card-7", code: "wrong_routine" },
    ]);
    expect(chat.routineAnswering.size).toBe(0);
    expect(sent(chat.declineRoutine("card-7"))).toEqual([{ type: "decline", cardId: "card-7" }]);
  });

  it("sends an answer again after a sync that still shows the card open, and forgets one the sync no longer shows", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor4(), idle, routineCard("open"), pong);
    chat.signRoutine("card-7", "aW50ZW50");
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor4(), idle, routineCard("open"), pong))).toEqual([{ type: "routine_intent", intent: "aW50ZW50", cardId: "card-7" }]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor4(), idle, pong))).toEqual([]);
    expect(chat.routineCards.size + chat.routineAnswering.size).toBe(0);
  });

  it("answers only an open routine card it knows, with an intent the frame can carry", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor4(), idle, pong);
    expect(chat.signRoutine("card-7", "aW50ZW50").events).toEqual([{ kind: "not_sent", problem: "no_card" }]);
    expect(chat.declineRoutine("card-7").events).toEqual([{ kind: "not_sent", problem: "no_card" }]);
    feed(chat, routineCard("open"));
    expect(chat.signRoutine("card-7", "not base64url!").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });

  it.each([
    ["scopes", { scopes: ["connectors", "conversation", "core"] }],
    ["schedule", { schedule: { tz: "Europe/Lisbon", at: [420, 1080] } }],
    ["routine", { routine: routineId }],
    ["time limit", { expires: AT + 120_000 }],
  ])("holds an open routine card as it opened: one that comes again with another %s is never kept, and takes no intent", (_member, changes) => {
    const chat = session();
    chat.connected();
    feed(chat, minor4(), idle, routineCard("open"), pong);
    const swapped = { ...routineCard("open"), ...changes } as ServerFrame;
    expect(feed(chat, swapped).events).toEqual([{ kind: "routine_card_changed", cardId: "card-7" }]);
    expect(chat.routineCards.get("card-7")).toEqual(routineCard("open"));
    expect([...chat.changedRoutineCards]).toEqual(["card-7"]);
    const refused = chat.signRoutine("card-7", "aW50ZW50");
    expect(refused.events).toEqual([{ kind: "not_sent", problem: "card_changed" }]);
    expect(refused.frames).toEqual([]);
    expect(feed(chat, routineCard("open"), swapped).events).toEqual([]);
    expect(sent(chat.declineRoutine("card-7"))).toEqual([{ type: "decline", cardId: "card-7" }]);
  });

  it("takes back an intent on its way when its card changes, in a sync too, and lets the card go when it settles", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor4(), idle, routineCard("open"), pong);
    chat.signRoutine("card-7", "aW50ZW50");
    chat.disconnected();
    chat.connected();
    const swapped = { ...routineCard("open"), scopes: ["connectors", "conversation", "core"] } as ServerFrame;
    const step = feed(chat, minor4(), idle, swapped, pong);
    expect(kinds(step)).toContain("routine_card_changed");
    expect(sent(step)).toEqual([]);
    expect(chat.routineAnswering.size).toBe(0);
    feed(chat, { ...swapped, state: "expired" } as ServerFrame);
    expect(chat.routineCards.size + chat.changedRoutineCards.size).toBe(0);
    // A card that opens under the id after is a new one, read as it comes.
    expect(feed(chat, swapped).events).toEqual([{ kind: "routine_card", card: swapped }]);
    expect(sent(chat.signRoutine("card-7", "aW50ZW50"))).toEqual([{ type: "routine_intent", intent: "aW50ZW50", cardId: "card-7" }]);
  });

  it("lets the oldest routine card go to hold a sixty-fifth, and its answer and its mark with it", () => {
    const others = Array.from({ length: 64 }, (_, n) => ({ ...routineCard("open"), cardId: `other-${n}` }) as ServerFrame);
    const again = { ...routineCard("open"), scopes: ["connectors", "conversation", "core"] } as ServerFrame;
    const answered = session();
    answered.connected();
    feed(answered, minor4(), idle, routineCard("open"), pong);
    answered.signRoutine("card-7", "aW50ZW50");
    feed(answered, ...others);
    expect(answered.routineCards.size).toBe(64);
    expect(answered.routineCards.has("card-7")).toBe(false);
    expect(answered.routineAnswering.size).toBe(0);
    // A card reading more under the id is a new card: the intent signed for the first never goes out under it.
    expect(feed(answered, again).events).toEqual([{ kind: "routine_card", card: again }]);
    answered.disconnected();
    answered.connected();
    expect(sent(feed(answered, minor4(), idle, again, pong))).toEqual([]);

    const marked = session();
    marked.connected();
    feed(marked, minor4(), idle, routineCard("open"), pong, again, ...others);
    expect(marked.changedRoutineCards.size).toBe(0);
    expect(feed(marked, again).events).toEqual([{ kind: "routine_card", card: again }]);
    expect(marked.changedRoutineCards.size).toBe(0);
  });

  it("takes the list whole each time, telling only a change", () => {
    const chat = session();
    chat.connected();
    expect(feed(chat, minor4(), idle, listed("active"), pong).events.filter((event) => event.kind === "routines")).toEqual([
      { kind: "routines", routines: listed("active") },
    ]);
    expect(chat.routines).toEqual(listed("active"));
    expect(feed(chat, listed("active")).events).toEqual([]);
    expect(feed(chat, { type: "routines", routines: [] }).events).toEqual([{ kind: "routines", routines: { type: "routines", routines: [] } }]);
  });

  it("keeps a pause until the list shows it, sending it again after each sync, and holds it for a Sylo that takes routines", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor4(), idle, listed("active"), pong);
    expect(sent(chat.pauseRoutine(routineId, true))).toEqual([{ type: "routine_pause", routine: routineId, paused: true }]);
    chat.disconnected();
    expect(sent(chat.pauseRoutine(routineId, true))).toEqual([]);
    chat.connected();
    expect(sent(feed(chat, minor3(), idle, pong))).toEqual([]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor4(), idle, listed("active"), pong))).toEqual([{ type: "routine_pause", routine: routineId, paused: true }]);
    feed(chat, listed("paused"));
    expect(chat.pausing.size).toBe(0);
    expect(chat.pauseRoutine("short", true).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });

  it("keeps a renewal until the list names it as the routine's intent, or your Sylo refuses it", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor4(), idle, listed("active"), pong);
    expect(sent(chat.renewRoutine(routineId, "cmVuZXdhbA", renewalId))).toEqual([{ type: "routine_intent", intent: "cmVuZXdhbA" }]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor4(), idle, listed("active"), pong))).toEqual([{ type: "routine_intent", intent: "cmVuZXdhbA" }]);
    feed(chat, listed("active", renewalId));
    expect(chat.renewing.size).toBe(0);
    chat.renewRoutine(routineId, "cmVuZXdhbA", renewalId);
    expect(feed(chat, { type: "routine_refused", routine: routineId, code: "wrong_parent" }).events).toEqual([
      { kind: "routine_refused", routine: routineId, code: "wrong_parent" },
    ]);
    expect(chat.renewing.size).toBe(0);
  });
});

describe("running a routine now", () => {
  const Routine = "AAECAwQFBgcICQoLDA0ODw";
  const minor = (value: number): ServerFrame => ({ type: "welcome", minor: value, latestSeq: 0 });

  it("asks once on a connection of minor 6 and tells the answer to the request it names, dropping one it never asked", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor(6), idle, pong);
    expect(sent(chat.runRoutine(Routine, "run-1"))).toEqual([{ type: "routine_run", requestId: "run-1", routine: Routine }]);
    expect(feed(chat, { type: "routine_run_result", requestId: "run-9", outcome: "started" }).events).toEqual([]);
    expect(feed(chat, { type: "routine_run_result", requestId: "run-1", outcome: "refused", code: "running" }).events).toEqual([
      { kind: "routine_run", requestId: "run-1", outcome: "refused", code: "running" },
    ]);
    expect(feed(chat, { type: "routine_run_result", requestId: "run-1", outcome: "started" }).events).toEqual([]);
  });

  it("says offline at once without a connection that takes it, and for a request whose connection closed before the answer", () => {
    const chat = session();
    expect(chat.runRoutine(Routine, "run-1").events).toEqual([{ kind: "routine_run", requestId: "run-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, minor(5), idle, pong);
    expect(sent(chat.runRoutine(Routine, "run-2"))).toEqual([]);
    chat.disconnected();
    chat.connected();
    feed(chat, minor(6), idle, pong);
    chat.runRoutine(Routine, "run-3");
    expect(chat.disconnected().events).toContainEqual({ kind: "routine_run", requestId: "run-3", outcome: "offline" });
    chat.connected();
    // Never sent again by itself: the person asks again.
    expect(sent(feed(chat, minor(6), idle, pong))).toEqual([]);
    expect(chat.runRoutine("not a routine", "run-4").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });
});

describe("changing a routine from this device", () => {
  const Routine = "AAECAwQFBgcICQoLDA0ODw";
  const Root = "a".repeat(43);
  const minor = (value: number): ServerFrame => ({ type: "welcome", minor: value, latestSeq: 0, serverMinor: value });

  it("asks once on a connection of minor 145, with only what changed, and tells the answer to the op it names, dropping one it never asked", () => {
    const chat = session();
    chat.connected();
    feed(chat, minor(145), idle, pong);
    expect(sent(chat.setRoutine("set-1", Routine, { replaces: Root, instructions: "Plan my day.", intent: "aW50ZW50" }))).toEqual([
      { type: "routine_set", opId: "set-1", routine: Routine, replaces: Root, instructions: "Plan my day.", intent: "aW50ZW50" },
    ]);
    expect(feed(chat, { type: "routine_set_result", opId: "set-9", outcome: "done" }).events).toEqual([]);
    expect(feed(chat, { type: "routine_set_result", opId: "set-1", outcome: "refused", code: "locked" }).events).toEqual([
      { kind: "routine_set", opId: "set-1", outcome: "refused", code: "locked" },
    ]);
    expect(feed(chat, { type: "routine_set_result", opId: "set-1", outcome: "done" }).events).toEqual([]);
  });

  it("says offline at once on a connection below 145 or none, and for an op whose connection closed before the answer", () => {
    const chat = session();
    expect(chat.setRoutine("set-1", Routine, { replaces: Root, intent: "aW50ZW50" }).events).toEqual([
      { kind: "routine_set", opId: "set-1", outcome: "offline" },
    ]);
    chat.connected();
    feed(chat, minor(143), idle, pong);
    expect(sent(chat.setRoutine("set-2", Routine, { replaces: Root, intent: "aW50ZW50" }))).toEqual([]);
    chat.disconnected();
    chat.connected();
    feed(chat, minor(145), idle, pong);
    chat.setRoutine("set-3", Routine, { replaces: Root, title: "Plan", intent: "aW50ZW50" });
    expect(chat.disconnected().events).toContainEqual({ kind: "routine_set", opId: "set-3", outcome: "offline" });
    chat.connected();
    expect(sent(feed(chat, minor(145), idle, pong))).toEqual([]);
    expect(chat.setRoutine("set-4", "not a routine", { replaces: Root, intent: "aW50ZW50" }).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });
});

describe("your Sylo's record", () => {
  const welcomeOf = (minor: number, serverMinor?: number): ServerFrame => ({
    type: "welcome",
    minor,
    latestSeq: 0,
    ...(serverMinor === undefined ? {} : { serverMinor }),
  });
  const answer = (requestId: string): ServerFrame => ({
    type: "diagnostics",
    requestId,
    serverMinor: 10,
    model: true,
    keys: "awake",
    approvals: 1,
    routineCards: 0,
    routines: 2,
    entries: [{ n: 7, at: AT, event: "command.ran", fields: { name: "test send", outcome: "card", card: "approval", duration_ms: 12 } }],
    more: true,
  });

  it("knows the highest minor its Sylo speaks: said from minor 10, and otherwise the connection's", () => {
    const chat = session();
    expect(chat.serverMinor).toBeUndefined();
    chat.connected();
    feed(chat, welcomeOf(10, 12), idle, pong);
    expect(chat.serverMinor).toBe(12);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeOf(7), idle, pong);
    expect(chat.serverMinor).toBe(7);
    expect(chat.takesDiagnostics).toBe(false);
  });

  it("asks once on a connection of minor 10, page by page, and tells the answer to the request it names, dropping one it never asked", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeOf(10, 10), idle, pong);
    expect(chat.takesDiagnostics).toBe(true);
    expect(sent(chat.askDiagnostics("diag-1"))).toEqual([{ type: "diagnostics_list", requestId: "diag-1" }]);
    expect(feed(chat, answer("diag-9")).events).toEqual([]);
    const answered = answer("diag-1");
    expect(feed(chat, answered).events).toEqual([{ kind: "diagnostics", requestId: "diag-1", outcome: "answered", diagnostics: answered }]);
    expect(feed(chat, answered).events).toEqual([]);
    expect(sent(chat.askDiagnostics("diag-2", 7))).toEqual([{ type: "diagnostics_list", requestId: "diag-2", before: 7 }]);
  });

  it("says offline without an open connection or when it closes before the answer, and unsupported on an older Sylo's", () => {
    const chat = session();
    expect(chat.askDiagnostics("diag-1").events).toEqual([{ kind: "diagnostics", requestId: "diag-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, welcomeOf(9), idle, pong);
    const older = chat.askDiagnostics("diag-2");
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "diagnostics", requestId: "diag-2", outcome: "unsupported" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeOf(10, 10), idle, pong);
    chat.askDiagnostics("diag-3");
    expect(chat.disconnected().events).toContainEqual({ kind: "diagnostics", requestId: "diag-3", outcome: "offline" });
    chat.connected();
    // Never sent again by itself: the screen asks again.
    expect(sent(feed(chat, welcomeOf(10, 10), idle, pong))).toEqual([]);
    expect(chat.askDiagnostics("not an id!").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(chat.askDiagnostics("diag-4", 0).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });
});

describe("the messages around one", () => {
  const page = (requestId: string): MessagesPageFrame => ({
    type: "messages_page",
    requestId,
    messages: [
      { seq: 40, at: AT, from: "person", text: "Remember the dentist", clientMessageId: "c-40" },
      { seq: 41, at: AT + 1, from: "sylo", text: "Noted.", messageId: "m-41" },
    ],
    found: true,
    moreBefore: true,
    moreAfter: false,
  });
  const refusal = (requestId: string, code: string): MessagesPageFrame => ({
    type: "messages_page",
    requestId,
    messages: [],
    found: false,
    moreBefore: false,
    moreAfter: false,
    code,
  });
  const ask = { seq: 41, thread: "side-1", before: 1, after: 0 };

  it("asks once on a connection of minor 30, for a thread or the main one, and tells the page to the request it names, dropping one it never asked", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(MESSAGES_AROUND_MINOR), idle, pong);
    expect(chat.takesMessagesAround).toBe(true);
    expect(sent(chat.askMessagesAround("around-1", ask))).toEqual([
      { type: "messages_around", requestId: "around-1", seq: 41, thread: "side-1", before: 1, after: 0 },
    ]);
    expect(sent(chat.askMessagesAround("around-2", { seq: 5, before: 20, after: 20 }))).toEqual([
      { type: "messages_around", requestId: "around-2", seq: 5, before: 20, after: 20 },
    ]);
    expect(feed(chat, page("around-9")).events).toEqual([]);
    const answered = page("around-1");
    expect(feed(chat, answered).events).toEqual([{ kind: "messages_around", requestId: "around-1", outcome: "answered", page: answered }]);
    expect(feed(chat, answered).events).toEqual([]);
    expect(feed(chat, refusal("around-2", "gone")).events).toEqual([{ kind: "messages_around", requestId: "around-2", outcome: "refused", code: "gone" }]);
  });

  it("says offline without an open connection or when it closes before the answer, and unsupported on an older Sylo's", () => {
    const chat = session();
    expect(chat.askMessagesAround("around-1", ask).events).toEqual([{ kind: "messages_around", requestId: "around-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, welcomeAtMinor(MESSAGES_AROUND_MINOR - 1), idle, pong);
    expect(chat.takesMessagesAround).toBe(false);
    const older = chat.askMessagesAround("around-2", ask);
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "messages_around", requestId: "around-2", outcome: "unsupported" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(MESSAGES_AROUND_MINOR), idle, pong);
    chat.askMessagesAround("around-3", ask);
    expect(chat.disconnected().events).toContainEqual({ kind: "messages_around", requestId: "around-3", outcome: "offline" });
    chat.connected();
    // Never sent again by itself: the screen asks again, and a page for the request that was given up is dropped.
    expect(sent(feed(chat, welcomeAtMinor(MESSAGES_AROUND_MINOR), idle, pong))).toEqual([]);
    expect(feed(chat, page("around-3")).events).toEqual([]);
  });

  it("sends nothing for a malformed request", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(MESSAGES_AROUND_MINOR), idle, pong);
    const malformed = [
      chat.askMessagesAround("not an id!", ask),
      chat.askMessagesAround("around-1", { ...ask, seq: 0 }),
      chat.askMessagesAround("around-1", { ...ask, before: MAX_AROUND + 1 }),
      chat.askMessagesAround("around-1", { ...ask, after: -1 }),
      chat.askMessagesAround("around-1", { ...ask, before: 1.5 }),
      chat.askMessagesAround("around-1", { ...ask, thread: "no good!" }),
    ];
    for (const step of malformed) {
      expect(step.events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
      expect(sent(step)).toEqual([]);
    }
  });

  it("does not take a page's messages for the sync: nothing it holds moves", () => {
    const chat = session(3);
    chat.connected();
    feed(chat, { ...welcomeAtMinor(MESSAGES_AROUND_MINOR), latestSeq: 3 }, idle, pong);
    chat.askMessagesAround("around-1", ask);
    const answered = feed(chat, page("around-1"));
    expect(answered.events.map((event) => event.kind)).toEqual(["messages_around"]);
    expect(chat.highestSeq).toBe(3);
  });
});

describe("searching the conversation", () => {
  const page = (requestId: string, next?: number): SearchPageFrame => ({
    type: "search_page",
    requestId,
    hits: [
      { seq: 41, at: AT + 1, from: "sylo", excerpt: "Tuesday at 9, the dentist", marks: [[17, 25]] },
      { seq: 12, at: AT, from: "person", thread: "side-1", excerpt: "Remember the dentist", marks: [[13, 20]] },
    ],
    ...(next === undefined ? {} : { next }),
  });
  const refusal = (requestId: string, code: string): SearchPageFrame => ({ type: "search_page", requestId, hits: [], code });

  it("asks once on a connection of minor 41, from the newest or below where a page stopped, and tells the page to the request it names", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(CHAT_SEARCH_MINOR), idle, pong);
    expect(chat.takesSearch).toBe(true);
    expect(sent(chat.askSearch("search-1", "dentist"))).toEqual([{ type: "messages_search", requestId: "search-1", query: "dentist" }]);
    expect(sent(chat.askSearch("search-2", "dentist", 12))).toEqual([{ type: "messages_search", requestId: "search-2", query: "dentist", before: 12 }]);
    expect(feed(chat, page("search-9")).events).toEqual([]);
    const answered = page("search-1", 12);
    expect(feed(chat, answered).events).toEqual([{ kind: "search", requestId: "search-1", outcome: "answered", page: answered }]);
    expect(feed(chat, answered).events).toEqual([]);
    expect(feed(chat, refusal("search-2", "no_keys")).events).toEqual([{ kind: "search", requestId: "search-2", outcome: "refused", code: "no_keys" }]);
  });

  it("sends nothing to a Sylo of minor 40 or below, says offline without an open connection or when it closes, and never asks again by itself", () => {
    const chat = session();
    expect(chat.askSearch("search-1", "dentist").events).toEqual([{ kind: "search", requestId: "search-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, welcomeAtMinor(CHAT_SEARCH_MINOR - 1), idle, pong);
    expect(chat.takesSearch).toBe(false);
    const older = chat.askSearch("search-2", "dentist");
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "search", requestId: "search-2", outcome: "unsupported" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(CHAT_SEARCH_MINOR), idle, pong);
    chat.askSearch("search-3", "dentist");
    expect(chat.disconnected().events).toContainEqual({ kind: "search", requestId: "search-3", outcome: "offline" });
    chat.connected();
    expect(sent(feed(chat, welcomeAtMinor(CHAT_SEARCH_MINOR), idle, pong))).toEqual([]);
    expect(feed(chat, page("search-3")).events).toEqual([]);
  });

  it("sends nothing for a malformed request: an id, a query empty, white space alone, past 200 code points or broken, a cursor below 1", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(CHAT_SEARCH_MINOR), idle, pong);
    const malformed = [
      chat.askSearch("not an id!", "dentist"),
      chat.askSearch("search-1", ""),
      chat.askSearch("search-1", " \n\t"),
      chat.askSearch("search-1", "a".repeat(MAX_SEARCH_QUERY + 1)),
      chat.askSearch("search-1", "\uD83E"),
      chat.askSearch("search-1", "dentist", 0),
      chat.askSearch("search-1", "dentist", 1.5),
    ];
    for (const step of malformed) {
      expect(step.events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
      expect(sent(step)).toEqual([]);
    }
    // 200 code points of the widest characters are a query.
    expect(sent(chat.askSearch("search-2", "\u{1F994}".repeat(MAX_SEARCH_QUERY)))).toHaveLength(1);
  });
});

describe("the person's Sparks", () => {
  const answer = (requestId: string): SparksFrame => ({
    type: "sparks",
    requestId,
    plan: "free",
    used: 5_200_000,
    limit: 250_000_000,
    renews: AT + 604_800_000,
  });

  it("asks once on a connection of minor 44, and tells the answer to the request it names, dropping one it never asked or has had", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(SPARKS_MINOR), idle, pong);
    expect(chat.takesSparks).toBe(true);
    expect(sent(chat.askSparks("sparks-1"))).toEqual([{ type: "sparks_get", requestId: "sparks-1" }]);
    expect(feed(chat, answer("sparks-9")).events).toEqual([]);
    const answered = answer("sparks-1");
    expect(feed(chat, answered).events).toEqual([{ kind: "sparks", requestId: "sparks-1", outcome: "answered", sparks: answered }]);
    expect(feed(chat, answered).events).toEqual([]);
  });

  it("sends nothing to a Sylo of minor 43 or below, says offline without an open connection or when it closes, and sends nothing for a bad id", () => {
    const chat = session();
    expect(chat.askSparks("sparks-1").events).toEqual([{ kind: "sparks", requestId: "sparks-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, welcomeAtMinor(SPARKS_MINOR - 1), idle, pong);
    expect(chat.takesSparks).toBe(false);
    const older = chat.askSparks("sparks-2");
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "sparks", requestId: "sparks-2", outcome: "unsupported" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(SPARKS_MINOR), idle, pong);
    expect(chat.askSparks("not an id!").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    chat.askSparks("sparks-3");
    expect(chat.disconnected().events).toContainEqual({ kind: "sparks", requestId: "sparks-3", outcome: "offline" });
    chat.connected();
    expect(sent(feed(chat, welcomeAtMinor(SPARKS_MINOR), idle, pong))).toEqual([]);
    expect(feed(chat, answer("sparks-3")).events).toEqual([]);
  });
});

describe("the person's ended browser tasks", () => {
  const answer = (opId: string): BrowserTasksFrame => ({
    type: "browser_tasks",
    opId,
    tasks: [
      {
        runId: "run-1",
        title: "Top story on Hacker News",
        startedAt: AT,
        endedAt: AT + 60_000,
        outcome: "done",
        sites: ["news.ycombinator.com", "github.com"],
      },
    ],
  });

  it("asks once on a connection of minor 49, and tells the answer to the read it names, dropping one it never sent or has had", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(BROWSER_TASKS_MINOR), idle, pong);
    expect(chat.takesBrowserTasks).toBe(true);
    expect(sent(chat.readBrowserTasks("bt-1"))).toEqual([{ type: "browser_tasks_get", opId: "bt-1" }]);
    expect(feed(chat, answer("bt-9")).events).toEqual([]);
    const answered = answer("bt-1");
    expect(feed(chat, answered).events).toEqual([{ kind: "browser_tasks", opId: "bt-1", tasks: answered.tasks }]);
    expect(feed(chat, answered).events).toEqual([]);
  });

  it("tells a refusal as a journal result, sends nothing to a Sylo of minor 48 or below, and says offline when the connection closes", () => {
    const chat = session();
    expect(chat.readBrowserTasks("bt-1").events).toEqual([{ kind: "journal_result", opId: "bt-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, welcomeAtMinor(BROWSER_TASKS_MINOR - 1), idle, pong);
    expect(chat.takesBrowserTasks).toBe(false);
    const older = chat.readBrowserTasks("bt-2");
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "journal_result", opId: "bt-2", outcome: "unsupported" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(BROWSER_TASKS_MINOR), idle, pong);
    chat.readBrowserTasks("bt-3");
    expect(feed(chat, { type: "journal_result", opId: "bt-3", code: "no_keys" }).events).toEqual([
      { kind: "journal_result", opId: "bt-3", outcome: "refused", code: "no_keys" },
    ]);
    chat.readBrowserTasks("bt-4");
    expect(chat.disconnected().events).toContainEqual({ kind: "journal_result", opId: "bt-4", outcome: "offline" });
  });
});

describe("the audit trail's events from a device", () => {
  const event = { at: AT, actor: "person", action: "vault.add", kind: "login", item: "lg_1", outcome: "done" } as const;

  it("sends one as an audit_event on a connection that carries it, and sends nothing before it is open, below minor 58 or from a companion", () => {
    const chat = session();
    expect(sent(chat.sendAudit(event))).toEqual([]);
    chat.connected();
    feed(chat, welcomeAtMinor(AUDIT_MINOR - 1), idle, pong);
    expect(sent(chat.sendAudit(event))).toEqual([]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(AUDIT_MINOR), idle, pong);
    expect(sent(chat.sendAudit(event))).toEqual([{ type: "audit_event", event }]);
    expect(sent(chat.sendAudit({ ...event, action: "nope" } as never))).toEqual([]);
  });
});

describe("the devices' own diagnostic log", () => {
  const app = { platform: "android", version: "4.0.3", model: "Pixel 7" } as const;
  const entry = { at: AT, level: "warn", event: "frame.slow", fields: { ms: 412 } } as const;

  it("sends a device's entries on a connection of minor 81, a companion's too, and nothing before it is open, below it or out of shape", () => {
    const chat = session();
    expect(sent(chat.sendClientLog(app, [entry]))).toEqual([]);
    chat.connected();
    feed(chat, welcomeAtMinor(CLIENT_LOG_MINOR - 1), idle, pong);
    expect(chat.takesClientLog).toBe(false);
    expect(sent(chat.sendClientLog(app, [entry]))).toEqual([]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(CLIENT_LOG_MINOR), idle, pong);
    expect(chat.takesClientLog).toBe(true);
    expect(sent(chat.sendClientLog(app, [entry]))).toEqual([{ type: "client_log", app, entries: [entry] }]);
    expect(sent(chat.sendClientLog(app, []))).toEqual([]);
    expect(
      sent(
        chat.sendClientLog(
          app,
          Array.from({ length: 26 }, () => entry),
        ),
      ),
    ).toEqual([]);
    expect(sent(chat.sendClientLog(app, [{ ...entry, fields: { text: "words of the person's" } }]))).toEqual([]);
  });

  it("reads a page on a connection of minor 81, tells it to the read it names, and says unsupported below it", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(CLIENT_LOG_MINOR - 1), idle, pong);
    expect(chat.readClientLog("log-0").events).toEqual([{ kind: "journal_result", opId: "log-0", outcome: "unsupported" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(CLIENT_LOG_MINOR), idle, pong);
    expect(sent(chat.readClientLog("log-1"))).toEqual([{ type: "client_log_list", opId: "log-1" }]);
    expect(sent(chat.readClientLog("log-2", { before: 9, since: AT - 1000, limit: 5 }))).toEqual([
      { type: "client_log_list", opId: "log-2", before: 9, since: AT - 1000, limit: 5 },
    ]);
    const answered: Extract<ServerFrame, { type: "client_log_page" }> = {
      type: "client_log_page",
      opId: "log-1",
      entries: [{ ...entry, fields: { ...entry.fields }, seq: 9, device: "dev-1", app }],
      more: false,
    };
    expect(feed(chat, { ...answered, opId: "log-9" }).events).toEqual([]);
    expect(feed(chat, answered).events).toEqual([{ kind: "client_log_page", opId: "log-1", entries: answered.entries, more: false }]);
    expect(feed(chat, answered).events).toEqual([]);
  });
});

describe("the person's own activity log", () => {
  const page = (opId: string): Extract<ServerFrame, { type: "activity_page" }> => ({
    type: "activity_page",
    opId,
    events: [
      { seq: 9, event: { at: AT, actor: "sylo", action: "sylo.edit", kind: "note", item: "12", outcome: "done" } },
      { seq: 8, event: { at: AT - 1000, actor: "person", action: "vault.add", kind: "login", site: "example.com", outcome: "done" } },
    ],
    more: true,
  });

  it("asks on a connection of minor 59, and tells the page to the read it names, dropping one it never sent or has had", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(ACTIVITY_MINOR), idle, pong);
    expect(chat.takesActivity).toBe(true);
    expect(sent(chat.readActivity("act-1"))).toEqual([{ type: "activity_list", opId: "act-1" }]);
    expect(sent(chat.readActivity("act-2", 8, 20))).toEqual([{ type: "activity_list", opId: "act-2", before: 8, limit: 20 }]);
    expect(feed(chat, page("act-9")).events).toEqual([]);
    const answered = page("act-1");
    expect(feed(chat, answered).events).toEqual([{ kind: "activity_page", opId: "act-1", events: answered.events, more: true }]);
    expect(feed(chat, answered).events).toEqual([]);
  });

  it("says offline without a connection, unsupported on minor 58 or below, a refusal as a journal result, and offline when the connection closes", () => {
    const chat = session();
    expect(chat.readActivity("act-1").events).toEqual([{ kind: "journal_result", opId: "act-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, welcomeAtMinor(ACTIVITY_MINOR - 1), idle, pong);
    expect(chat.takesActivity).toBe(false);
    const older = chat.readActivity("act-2");
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "journal_result", opId: "act-2", outcome: "unsupported" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(ACTIVITY_MINOR), idle, pong);
    chat.readActivity("act-3");
    expect(feed(chat, { type: "journal_result", opId: "act-3", code: "no_keys" }).events).toEqual([
      { kind: "journal_result", opId: "act-3", outcome: "refused", code: "no_keys" },
    ]);
    chat.readActivity("act-4");
    expect(chat.disconnected().events).toContainEqual({ kind: "journal_result", opId: "act-4", outcome: "offline" });
  });
});

describe("the greeting", () => {
  const result = (opId: string, outcome: "started" | "refused", code?: string): ServerFrame => ({
    type: "greeting_result",
    opId,
    outcome,
    ...(code === undefined ? {} : { code }),
  });

  it("asks once on a connection of minor 16, and tells the answer to the op it names, dropping one it never sent", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(GREETING_MINOR), idle, pong);
    expect(chat.takesGreeting).toBe(true);
    expect(sent(chat.greet("greet-1"))).toEqual([{ type: "greet", opId: "greet-1" }]);
    expect(feed(chat, result("greet-9", "started")).events).toEqual([]);
    expect(feed(chat, result("greet-1", "refused", "greeted")).events).toEqual([{ kind: "greeting", opId: "greet-1", outcome: "refused", code: "greeted" }]);
    expect(feed(chat, result("greet-1", "started")).events).toEqual([]);
    expect(sent(chat.greet("greet-2"))).toEqual([{ type: "greet", opId: "greet-2" }]);
    expect(feed(chat, result("greet-2", "started")).events).toEqual([{ kind: "greeting", opId: "greet-2", outcome: "started" }]);
  });

  it("says offline without an open connection or when it closes before the answer, and unsupported on an older Sylo's, and never sends again", () => {
    const chat = session();
    expect(chat.greet("greet-1").events).toEqual([{ kind: "greeting", opId: "greet-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, welcomeAtMinor(GREETING_MINOR - 1), idle, pong);
    expect(chat.takesGreeting).toBe(false);
    const older = chat.greet("greet-2");
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "greeting", opId: "greet-2", outcome: "unsupported" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(GREETING_MINOR), idle, pong);
    chat.greet("greet-3");
    expect(chat.disconnected().events).toContainEqual({ kind: "greeting", opId: "greet-3", outcome: "offline" });
    chat.connected();
    expect(sent(feed(chat, welcomeAtMinor(GREETING_MINOR), idle, pong))).toEqual([]);
    expect(chat.greet("not an id!").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });
});

describe("the guided start", () => {
  const result = (opId: string, outcome: "done" | "refused", code?: string): ServerFrame => ({
    type: "onboarding_result",
    opId,
    outcome,
    ...(code === undefined ? {} : { code }),
  });
  const marker = (email: "open" | "asked" | "checked" | "skipped", step: "open" | "asked" | "skipped"): ServerFrame => ({
    type: "onboarding",
    email,
    import: step,
  });

  it("holds the marker as the Sylo last said it, only on a connection of minor 24, and lets it go when the connection closes", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(ONBOARDING_MINOR), idle, pong);
    expect(chat.takesOnboarding).toBe(true);
    expect(chat.onboarding).toBeUndefined();
    expect(feed(chat, marker("asked", "open")).events).toEqual([{ kind: "onboarding" }]);
    expect(chat.onboarding).toEqual({ type: "onboarding", email: "asked", import: "open" });
    feed(chat, marker("checked", "asked"));
    expect(chat.onboarding).toMatchObject({ email: "checked", import: "asked" });
    expect(chat.disconnected().events).toContainEqual({ kind: "onboarding" });
    expect(chat.onboarding).toBeUndefined();
  });

  it("sends an import as a task only on a connection of minor 25, and as a plain import below it", () => {
    const newer = session();
    newer.connected();
    feed(newer, welcomeAtMinor(IMPORT_TASK_MINOR), idle, pong);
    expect(newer.takesImportTasks).toBe(true);
    expect(sent(newer.importNotes("op-1", "b-1", "chatgpt", ["one", "two"], { task: { total: 5 } }))).toEqual([
      { type: "notes_import", opId: "op-1", batch: "b-1", from: "chatgpt", lines: ["one", "two"], task: true, total: 5 },
    ]);
    // A total below the lines, or a batch that makes no run id, is not sent.
    expect(newer.importNotes("op-2", "b-1", "chatgpt", ["one", "two"], { task: { total: 1 } }).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(newer.importNotes("op-3", "b".repeat(58), "chatgpt", ["one"], { task: { total: 1 } }).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);

    const older = session();
    older.connected();
    feed(older, welcomeAtMinor(ONBOARDING_MINOR), idle, pong);
    expect(older.takesImportTasks).toBe(false);
    expect(sent(older.importNotes("op-1", "b-1", "chatgpt", ["one", "two"], { task: { total: 5 } }))).toEqual([
      { type: "notes_import", opId: "op-1", batch: "b-1", from: "chatgpt", lines: ["one", "two"] },
    ]);
  });

  it("skips a step once, tells the answer to the op it names, and drops one it never sent", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(ONBOARDING_MINOR), idle, pong);
    expect(sent(chat.skipOnboarding("onb-1", "email"))).toEqual([{ type: "onboarding_answer", opId: "onb-1", step: "email", answer: "skip" }]);
    expect(feed(chat, result("onb-9", "done")).events).toEqual([]);
    expect(feed(chat, result("onb-1", "refused", "settled")).events).toEqual([
      { kind: "onboarding_answer", opId: "onb-1", outcome: "refused", code: "settled" },
    ]);
    expect(feed(chat, result("onb-1", "done")).events).toEqual([]);
    expect(sent(chat.skipOnboarding("onb-2", "import"))).toEqual([{ type: "onboarding_answer", opId: "onb-2", step: "import", answer: "skip" }]);
    expect(feed(chat, result("onb-2", "done")).events).toEqual([{ kind: "onboarding_answer", opId: "onb-2", outcome: "done" }]);
  });

  it("says offline without an open connection or when it closes before the answer, and unsupported on an older Sylo's, and never sends again", () => {
    const chat = session();
    expect(chat.skipOnboarding("onb-1", "email").events).toEqual([{ kind: "onboarding_answer", opId: "onb-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, welcomeAtMinor(ONBOARDING_MINOR - 1), idle, pong);
    expect(chat.takesOnboarding).toBe(false);
    const older = chat.skipOnboarding("onb-2", "email");
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "onboarding_answer", opId: "onb-2", outcome: "unsupported" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(ONBOARDING_MINOR), idle, pong);
    chat.skipOnboarding("onb-3", "import");
    expect(chat.disconnected().events).toContainEqual({ kind: "onboarding_answer", opId: "onb-3", outcome: "offline" });
    chat.connected();
    expect(sent(feed(chat, welcomeAtMinor(ONBOARDING_MINOR), idle, pong))).toEqual([]);
    expect(chat.skipOnboarding("not an id!", "email").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });
});

describe("keepalive", () => {
  it("pings with the exact keepalive only on an open connection after the sync, one at a time", () => {
    const chat = session();
    expect(chat.keepalive().frames).toEqual([]);
    chat.connected();
    feed(chat, welcome(0), idle);
    expect(chat.keepalive().frames).toEqual([]);
    feed(chat, pong);
    expect(chat.keepalive().frames).toEqual([PING_WIRE]);
    expect(chat.keepalive().frames).toEqual([]);
    expect(kinds(feed(chat, pong))).toEqual([]);
    expect(chat.keepalive().frames).toEqual([PING_WIRE]);
  });

  it("asks your Sylo itself with a barrier behind the keepalive, and asks nothing more until both are answered", () => {
    const chat = session();
    expect(chat.probe().frames).toEqual([]);
    chat.connected();
    feed(chat, welcome(0), idle, pong);
    expect(chat.probe().frames).toEqual([PING_WIRE, BARRIER_WIRE]);
    expect(chat.keepalive().frames).toEqual([]);
    expect(chat.probe().frames).toEqual([]);
    feed(chat, pong);
    expect(chat.keepalive().frames).toEqual([]);
    expect(kinds(feed(chat, pong))).toEqual([]);
    expect(chat.keepalive().frames).toEqual([PING_WIRE]);
    expect(chat.probe().frames).toEqual([]);
  });
});

// A sealed Sylo's sessions: the client signs one whenever its Sylo greets it with an activation key, asks for one, or went to sleep.

function sentFrames(step: Step): ClientFrame[] {
  return step.frames.flatMap((wire) => {
    const decoded = decodeClientFrame(wire);
    return decoded.ok ? [decoded.frame] : [];
  });
}

function feedFrames(chat: ChatSession, ...frames: ServerFrame[]): ClientFrame[] {
  return frames.flatMap((frame) => sentFrames(chat.received(encodeServerFrame(frame))));
}

/** A signer that signs for any key, naming it, so the tests see which key each session was for. */
const signer: SessionSigner = { session: (activationKey) => ({ type: "session", intent: activationKey, sealedKeys: "AA" }) };

function presenceOf(state: "idle" | "sleeping"): ServerFrame {
  return { type: "presence", state, since: AT };
}

describe("the client's sessions", () => {
  it("sends a session as soon as a sealed Sylo's welcome names its key, before the messages it resends", () => {
    let next = 0;
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => `msg-${++next}` });
    chat.send("Sent while away");
    chat.connected();
    const frames = feedFrames(chat, { type: "welcome", minor: 0, latestSeq: 0, activationKey: "key-1" });
    // The session, a barrier whose pong ends the sync its keys bring, then the message.
    expect(frames.map((frame) => frame.type)).toEqual(["session", "ping", "send"]);
    expect(frames[0]).toMatchObject({ intent: "key-1" });
  });

  it("counts the sync done only once the pong after its session comes, as the rest of the sync comes with the keys", () => {
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    feedFrames(chat, { type: "welcome", minor: 0, latestSeq: 1, activationKey: "key-1" }, presenceOf("sleeping"), { type: "pong" });
    expect(chat.isSyncing).toBe(true);
    const synced = chat.received(encodeServerFrame({ type: "message", seq: 1, at: AT, from: "person", text: "Before", clientMessageId: "old-1" }));
    expect(synced.events.map((event) => event.kind)).toEqual(["message"]);
    expect(chat.received(encodeServerFrame({ type: "pong" })).events.map((event) => event.kind)).toEqual(["synced"]);
  });

  it("signs again when asked, for the key the request names", () => {
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    feedFrames(chat, { type: "welcome", minor: 0, latestSeq: 0, activationKey: "key-1" }, { type: "pong" }, { type: "pong" });
    expect(feedFrames(chat, { type: "rekey", activationKey: "key-2" })).toEqual([{ type: "session", intent: "key-2", sealedKeys: "AA" }]);
  });

  it("signs before the next message once its Sylo went to sleep while connected, and not before then", () => {
    let next = 0;
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => `msg-${++next}` });
    chat.connected();
    feedFrames(chat, { type: "welcome", minor: 0, latestSeq: 0, activationKey: "key-1" }, presenceOf("sleeping"), { type: "pong" }, presenceOf("idle"), {
      type: "pong",
    });
    expect(sentFrames(chat.send("Awake")).map((frame) => frame.type)).toEqual(["send"]);
    feedFrames(chat, presenceOf("sleeping"));
    expect(sentFrames(chat.send("Back again")).map((frame) => frame.type)).toEqual(["session", "send"]);
    expect(sentFrames(chat.send("And more")).map((frame) => frame.type)).toEqual(["send"]);
  });

  it("sends a message your Sylo left unanswered for want of keys again, under its id, after each session a rekey asks for", () => {
    let next = 0;
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => `msg-${++next}` });
    chat.connected();
    feedFrames(chat, { type: "welcome", minor: 0, latestSeq: 0, activationKey: "key-1" }, { type: "pong" }, { type: "pong" }, presenceOf("idle"));
    expect(sentFrames(chat.send("A reply, which a Sylo without keys can't check")).map((frame) => frame.type)).toEqual(["send"]);
    const rekeyed = feedFrames(chat, { type: "rekey", activationKey: "key-2" });
    expect(rekeyed.map((frame) => frame.type)).toEqual(["session", "send"]);
    expect(rekeyed[1]).toMatchObject({ clientMessageId: "msg-1" });
    expect(feedFrames(chat, { type: "rekey", activationKey: "key-3" }).map((frame) => frame.type)).toEqual(["session", "send"]);
    feedFrames(chat, { type: "ack", clientMessageId: "msg-1", seq: 1, at: AT });
    expect(feedFrames(chat, { type: "rekey", activationKey: "key-4" }).map((frame) => frame.type)).toEqual(["session"]);
  });

  it("sends a message again when its Sylo wakes, unless a session of this device's went ahead of it on this connection", () => {
    let next = 0;
    // No device key: keys come only from another device's session, which this connection hears of as a wake.
    const unsigned = new ChatSession({ afterSeq: 0, newId: () => `msg-${++next}` });
    unsigned.connected();
    feedFrames(unsigned, { type: "welcome", minor: 0, latestSeq: 0, activationKey: "key-1" }, presenceOf("sleeping"), { type: "pong" });
    expect(sentFrames(unsigned.send("Sent while it sleeps")).map((frame) => frame.type)).toEqual(["send"]);
    expect(feedFrames(unsigned, presenceOf("idle")).map((frame) => frame.type)).toEqual(["send"]);
    // This device's session went ahead of what its welcome resent: your Sylo reads those with the keys it brought, and a wake sends nothing twice.
    const signed = new ChatSession({ afterSeq: 0, signer, newId: () => `msg-${++next}` });
    signed.send("Sent while away");
    signed.connected();
    expect(feedFrames(signed, { type: "welcome", minor: 0, latestSeq: 0, activationKey: "key-1" }).map((frame) => frame.type)).toEqual([
      "session",
      "ping",
      "send",
    ]);
    expect(feedFrames(signed, presenceOf("sleeping"), { type: "pong" }, presenceOf("idle"))).toEqual([]);
  });

  it("signs nothing for a plaintext Sylo, or without a device", () => {
    const withDevice = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    withDevice.connected();
    expect(feedFrames(withDevice, { type: "welcome", minor: 0, latestSeq: 0 })).toEqual([]);
    const without = new ChatSession({ afterSeq: 0, newId: () => "msg-1" });
    without.connected();
    expect(feedFrames(without, { type: "welcome", minor: 0, latestSeq: 0, activationKey: "key-1" }, { type: "rekey", activationKey: "key-1" })).toEqual([]);
  });
});

describe("your Sylo's name", () => {
  const profile = (name: string): ServerFrame => ({ type: "profile", name, character: "hedgehog", at: AT });

  it("sends the name and character the person sets, and refuses a name your Sylo can't take", () => {
    const chat = session();
    open(chat);
    expect(sent(chat.setProfile("Pip", "hedgehog"))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog" }]);
    for (const [name, problem] of [
      ["", "empty"],
      [" Pip", "malformed"],
      ["Pip\u0007", "malformed"],
      ["x".repeat(25), "too_long"],
    ] as const) {
      expect(chat.setProfile(name, "hedgehog").events).toEqual([{ kind: "not_sent", problem }]);
    }
  });

  it("tells what your Sylo says it's called, once for each change", () => {
    const chat = session();
    open(chat);
    expect(kinds(feed(chat, profile("Pip"), profile("Pip"), profile("Wren")))).toEqual(["profile", "profile"]);
    expect(chat.profile).toMatchObject({ name: "Wren" });
  });

  it("sends the person's choice again after a sync that doesn't show it, and stops once your Sylo does", () => {
    const chat = session();
    chat.setProfile("Pip", "hedgehog");
    chat.connected();
    expect(sent(feed(chat, welcome(0), idle, pong))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog" }]);
    feed(chat, profile("Pip"));
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcome(0), idle, profile("Pip"), pong))).toEqual([]);
  });
});

describe("a guest's connection and the profile", () => {
  /** The welcome of a connection the edge marked as a guest's: it names `guest_view`, which no other connection's welcome does. */
  const welcomeOf = (guest: boolean): ServerFrame => ({
    type: "welcome",
    minor: SESSION_MINOR,
    latestSeq: 0,
    serverMinor: SESSION_MINOR,
    caps: ADVERTISED_CAPS.filter((cap) => guest || cap !== "guest_view"),
  });
  const held: ServerFrame = { type: "profile", name: "Pip", character: "hedgehog", personName: "Mira", at: AT };

  it("never sends a name, a look or what to call the person from a guest's page: the account is someone else's", () => {
    const chat = session();
    // typed before the connection said whose page this is (a new guest's first connection), then again once it is open
    chat.setProfile("Pip", "hedgehog", "Dana");
    chat.connected();
    expect(sent(feed(chat, welcomeOf(true), idle, held, pong))).toEqual([]);
    expect(sent(chat.setProfile("Wren", "fox", "Dana"))).toEqual([]);
    expect(sent(chat.setWords([]))).toEqual([]);
    expect(sent(chat.setPersonality("Dry."))).toEqual([]);
    // the same login's next connection is a guest's too: what waited is still not sent
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcomeOf(true), idle, held, pong))).toEqual([]);
    expect(chat.profile).toMatchObject({ name: "Pip", personName: "Mira" });
  });

  it("still sends them from the person's own connection, which is never told guest_view", () => {
    const chat = session();
    chat.setProfile("Pip", "hedgehog", "Dana");
    chat.connected();
    expect(sent(feed(chat, welcomeOf(false), idle, held, pong))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog", personName: "Dana" }]);
  });
});

describe("what the person would like to be called", () => {
  const held = (personName?: string): ServerFrame => ({
    type: "profile",
    name: "Pip",
    character: "hedgehog",
    ...(personName === undefined ? {} : { personName }),
    at: AT,
  });
  /** Connects at `minor` and takes an empty sync, returning the frames the client sent after the welcome. */
  const openAt = (chat: ChatSession, minor: number, ...sync: ServerFrame[]): ClientFrame[] => {
    chat.connected();
    return sent(feed(chat, welcomeAtMinor(minor), idle, ...sync, pong));
  };

  it("sends it with the name and character, takes it away with null, and leaves it out when not given", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(PERSON_NAME_MINOR);
    const chat = session();
    openAt(chat, PERSON_NAME_MINOR);
    expect(sent(chat.setProfile("Pip", "hedgehog", "Hamed"))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog", personName: "Hamed" }]);
    expect(sent(chat.setProfile("Pip", "hedgehog", null))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog", personName: null }]);
    expect(sent(chat.setProfile("Wren", "fox"))).toEqual([{ type: "profile", name: "Wren", character: "fox" }]);
  });

  it("refuses a name it can't carry: empty, padded, a control character, or past 40 code points", () => {
    const chat = session();
    openAt(chat, PERSON_NAME_MINOR);
    for (const [name, problem] of [
      ["", "empty"],
      ["Hamed ", "malformed"],
      ["Ha\u0007med", "malformed"],
      ["\u{1F994}".repeat(MAX_PERSON_NAME + 1), "too_long"],
    ] as const) {
      expect(chat.setProfile("Pip", "hedgehog", name).events).toEqual([{ kind: "not_sent", problem }]);
    }
    expect(sent(chat.setProfile("Pip", "hedgehog", "\u{1F994}".repeat(MAX_PERSON_NAME)))).toHaveLength(1);
  });

  it("sends it again after a sync that doesn't show it, and stops once your Sylo does, a name taken away included", () => {
    const chat = session();
    chat.setProfile("Pip", "hedgehog", "Hamed");
    expect(openAt(chat, PERSON_NAME_MINOR, held())).toEqual([{ type: "profile", name: "Pip", character: "hedgehog", personName: "Hamed" }]);
    feed(chat, held("Hamed"));
    chat.disconnected();
    expect(openAt(chat, PERSON_NAME_MINOR, held("Hamed"))).toEqual([]);
    chat.setProfile("Pip", "hedgehog", null);
    chat.disconnected();
    expect(openAt(chat, PERSON_NAME_MINOR, held("Hamed"))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog", personName: null }]);
    feed(chat, held());
    chat.disconnected();
    expect(openAt(chat, PERSON_NAME_MINOR, held())).toEqual([]);
  });

  it("tells when only what your Sylo calls the person changed", () => {
    const chat = session();
    openAt(chat, PERSON_NAME_MINOR);
    expect(kinds(feed(chat, held(), held("Hamed"), held("Hamed"), held()))).toEqual(["profile", "profile", "profile"]);
    expect(chat.profile?.personName).toBeUndefined();
  });

  it("carries the name and character alone to an older Sylo, and asks nothing more of it", () => {
    const chat = session();
    chat.setProfile("Pip", "hedgehog", "Hamed");
    expect(openAt(chat, PERSON_NAME_MINOR - 1)).toEqual([{ type: "profile", name: "Pip", character: "hedgehog" }]);
    expect(sent(chat.setProfile("Pip", "hedgehog", null))).toEqual([{ type: "profile", name: "Pip", character: "hedgehog" }]);
    feed(chat, held());
    chat.disconnected();
    expect(openAt(chat, PERSON_NAME_MINOR - 1, held())).toEqual([]);
  });
});

describe("erasing a side thread", () => {
  const erased = (seq: number, thread: string): ServerFrame => ({ type: "thread_erased", seq, at: AT + seq, thread });

  it("asks at once on an open connection, and tells when the erasure comes, taking its seq", () => {
    const chat = session();
    open(chat, 4);
    expect(sent(chat.eraseThread("side-1"))).toEqual([{ type: "erase_thread", thread: "side-1" }]);
    expect(chat.erasing).toEqual(["side-1"]);
    const step = feed(chat, erased(5, "side-1"));
    expect(step.events).toEqual([{ kind: "erased", thread: "side-1", seq: 5 }]);
    expect(chat.erasing).toEqual([]);
    expect(chat.highestSeq).toBe(5);
  });

  it("asks again after each welcome until the erasure comes, after the messages it resends", () => {
    const chat = session();
    chat.send("Before the erasure", { thread: "side-1" });
    chat.eraseThread("side-1");
    chat.connected();
    expect(sent(feed(chat, welcome(0)))).toEqual([
      { type: "send", clientMessageId: "msg-1", text: "Before the erasure", thread: "side-1" },
      { type: "erase_thread", thread: "side-1" },
    ]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcome(0))).map((frame) => frame.type)).toEqual(["send", "erase_thread"]);
    feed(chat, erased(2, "side-1"));
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcome(2))).map((frame) => frame.type)).toEqual(["send"]);
  });

  it("passes on an erasure another device asked for, and one the replay brings, without taking a lower seq", () => {
    const chat = session();
    chat.connected();
    const step = feed(chat, welcome(9), sylo(3, "m-3"), erased(7, "side-2"), sylo(9, "m-9"), erased(4, "side-3"));
    expect(kinds(step)).toEqual(["welcome", "message", "erased", "message", "erased"]);
    expect(chat.highestSeq).toBe(9);
  });

  it("names only a side thread, by its id", () => {
    const chat = session();
    open(chat);
    expect(chat.eraseThread("not an id").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(chat.erasing).toEqual([]);
  });
});

describe("the history your Sylo keeps apart", () => {
  const history = (state: "lagging" | "current", since: number): ServerFrame => ({ type: "history", state, since });

  it("tells the client when its Sylo's history lags and when it caught up, and forgets it at each welcome", () => {
    const chat = session();
    open(chat);
    expect(chat.historyLagging).toBe(false);
    expect(feed(chat, history("lagging", AT)).events).toEqual([{ kind: "history", lagging: true, since: AT }]);
    expect(chat.historyLagging).toBe(true);
    expect(feed(chat, history("current", AT + 60_000)).events).toEqual([{ kind: "history", lagging: false, since: AT + 60_000 }]);
    expect(chat.historyLagging).toBe(false);
    feed(chat, history("lagging", AT + 90_000));
    chat.disconnected();
    chat.connected();
    // A sync that says nothing of it means the history is current.
    expect(kinds(feed(chat, welcome(0)))).toEqual(["welcome"]);
    expect(chat.historyLagging).toBe(false);
    expect(kinds(feed(chat, idle, history("lagging", AT + 90_000), pong))).toEqual(["history", "synced"]);
    expect(chat.historyLagging).toBe(true);
  });
});

describe("reactions", () => {
  const kept = (seq: number, emoji?: string): ServerFrame => ({ type: "reaction", seq, at: AT + seq, ...(emoji === undefined ? {} : { emoji }) });

  it("sends the person's reaction at once and holds it until your Sylo shows the same back, passing every reaction it keeps on", () => {
    const chat = session();
    open(chat, 2);
    expect(sent(chat.react(2, "👍"))).toEqual([{ type: "reaction", seq: 2, emoji: "👍" }]);
    expect([...chat.reacting]).toEqual([[2, "👍"]]);
    // Another device's reaction on the same message passes on, and this device's stays until its own comes back.
    expect(feed(chat, kept(2, "❤️")).events).toEqual([{ kind: "reaction", reaction: kept(2, "❤️") }]);
    expect([...chat.reacting]).toEqual([[2, "👍"]]);
    expect(feed(chat, kept(2, "👍")).events).toEqual([{ kind: "reaction", reaction: kept(2, "👍") }]);
    expect(chat.reacting.size).toBe(0);
    expect(sent(chat.react(2, undefined))).toEqual([{ type: "reaction", seq: 2 }]);
    expect([...chat.reacting]).toEqual([[2, undefined]]);
    feed(chat, kept(2));
    expect(chat.reacting.size).toBe(0);
  });

  it("sends a reaction again after a sync that doesn't show it, and not after one that does", () => {
    const chat = session();
    chat.react(1, "🎉");
    chat.connected();
    expect(sent(feed(chat, welcome(1)))).toEqual([]);
    expect(sent(feed(chat, idle, pong))).toEqual([{ type: "reaction", seq: 1, emoji: "🎉" }]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcome(1), kept(1, "🎉"), idle, pong))).toEqual([]);
    expect(chat.reacting.size).toBe(0);
  });

  it("drops a reaction whose message is gone: its thread erased after it, or the transcript reset", () => {
    const chat = session();
    open(chat, 4);
    chat.react(2, "👍", { thread: "side-1" });
    chat.react(3, "👍", { thread: "side-2" });
    chat.react(4, "👍");
    feed(chat, { type: "thread_erased", seq: 5, at: AT, thread: "side-1" });
    expect([...chat.reacting.keys()]).toEqual([3, 4]);
    chat.react(6, "👍", { thread: "side-1" });
    feed(chat, { type: "thread_erased", seq: 5, at: AT, thread: "side-1" });
    expect([...chat.reacting.keys()]).toEqual([3, 4, 6]);
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcome(2), idle, pong))).toEqual([]);
    expect(chat.reacting.size).toBe(0);
  });

  it("signs a session before a reaction once your Sylo went to sleep while connected", () => {
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    feedFrames(chat, { type: "welcome", minor: 0, latestSeq: 1, activationKey: "key-1" }, pong, pong, presenceOf("idle"), presenceOf("sleeping"));
    expect(sentFrames(chat.react(1, "👍")).map((frame) => frame.type)).toEqual(["session", "reaction"]);
  });

  it("refuses a reaction the protocol can't carry without keeping or sending anything", () => {
    const chat = session();
    open(chat, 2);
    for (const [seq, emoji, problem] of [
      [0, "👍", "malformed"],
      [1.5, "👍", "malformed"],
      [1, "", "empty"],
      [1, "👍 ", "malformed"],
      [1, "👍\u0007", "malformed"],
      [1, "\ud83d", "malformed"],
      [1, "🎉".repeat(17), "too_long"],
    ] as const) {
      const step = chat.react(seq, emoji);
      expect(step.events).toEqual([{ kind: "not_sent", problem }]);
      expect(step.frames).toEqual([]);
    }
    expect(chat.reacting.size).toBe(0);
    // Joined by zero-width joiners: one emoji of 10 code points.
    expect(sent(chat.react(1, ["👩🏻", "❤️", "💋", "👨🏼"].join("\u200d")))).toHaveLength(1);
  });

  it("never takes a reaction's seq for the transcript's", () => {
    const chat = session(3);
    open(chat);
    feed(chat, kept(9, "👍"));
    chat.react(8, "👍");
    expect(chat.highestSeq).toBe(3);
  });

  describe("your Sylo's own", () => {
    const sylos = (seq: number, emoji?: string): ServerFrame => ({
      type: "reaction",
      seq,
      at: AT + seq,
      ...(emoji === undefined ? {} : { emoji }),
      from: "sylo",
    });

    it("is told as your Sylo's, apart from the person's on the same message", () => {
      const chat = session();
      open(chat, 2);
      expect(feed(chat, kept(1, "👍"), sylos(1, "❤️"), sylos(1)).events).toEqual([
        { kind: "reaction", reaction: { type: "reaction", seq: 1, at: AT + 1, emoji: "👍" } },
        { kind: "sylo_reaction", reaction: { type: "reaction", seq: 1, at: AT + 1, emoji: "❤️", from: "sylo" } },
        { kind: "sylo_reaction", reaction: { type: "reaction", seq: 1, at: AT + 1, from: "sylo" } },
      ]);
    });

    it("never settles a reaction this device set, the same emoji or the same taking back", () => {
      const chat = session();
      open(chat, 2);
      chat.react(2, "👍");
      expect(kinds(feed(chat, sylos(2, "👍")))).toEqual(["sylo_reaction"]);
      expect([...chat.reacting]).toEqual([[2, "👍"]]);
      chat.react(1, undefined);
      feed(chat, sylos(1));
      expect([...chat.reacting]).toEqual([
        [2, "👍"],
        [1, undefined],
      ]);
      feed(chat, kept(2, "👍"), kept(1));
      expect(chat.reacting.size).toBe(0);
    });

    it("leaves the person's reaction to be sent again after a sync that shows only your Sylo's on that message", () => {
      const chat = session();
      chat.react(1, "🎉");
      chat.connected();
      expect(sent(feed(chat, { type: "welcome", minor: 5, latestSeq: 1 }, sylos(1, "🎉"), idle, pong))).toEqual([{ type: "reaction", seq: 1, emoji: "🎉" }]);
      expect([...chat.reacting]).toEqual([[1, "🎉"]]);
    });

    it("takes no seq of the transcript's, and the person's reaction is still sent with no word of whose it is", () => {
      const chat = session(3);
      open(chat);
      feed(chat, sylos(9, "👍"));
      expect(chat.highestSeq).toBe(3);
      expect(chat.react(2, "👍").frames).toEqual(['{"v":1,"type":"reaction","seq":2,"emoji":"👍"}']);
    });
  });
});

describe("device hosts", () => {
  const studio: ListedHost = { hostId: "mac-1", platform: "macos", state: "ready", since: AT, linkedAt: AT - 60_000, label: "Studio Mac" };
  const asleep: ListedHost = { hostId: "mac-1", platform: "macos", state: "offline", since: AT + 1000, linkedAt: AT - 60_000 };
  const hosts = (...listed: ListedHost[]): ServerFrame => ({ type: "hosts", hosts: listed });
  const welcomeAt = (minor: number): ServerFrame => ({ type: "welcome", minor, latestSeq: 0 });

  function openAt(chat: ChatSession, minor: number, ...sync: ServerFrame[]): Step {
    chat.connected();
    return feed(chat, welcomeAt(minor), idle, ...sync, pong);
  }

  it("keeps the hosts your Sylo lists in the sync and with each change, and says so only when the list changed", () => {
    const chat = session();
    expect(kinds(openAt(chat, 1, hosts(studio)))).toEqual(["welcome", "presence", "hosts", "synced"]);
    expect(chat.hosts).toEqual([studio]);
    expect(kinds(feed(chat, hosts(studio)))).toEqual([]);
    expect(feed(chat, hosts(asleep)).events).toEqual([{ kind: "hosts", hosts: [asleep] }]);
    expect(feed(chat, hosts()).events).toEqual([{ kind: "hosts", hosts: [] }]);
    expect(chat.hosts).toEqual([]);
  });

  it("keeps the list through a reconnect until the sync lists the hosts again, and drops it for a Sylo that takes none", () => {
    const chat = session();
    openAt(chat, 1, hosts(studio));
    chat.disconnected();
    chat.connected();
    expect(kinds(feed(chat, welcomeAt(1)))).toEqual(["welcome"]);
    expect(chat.hosts).toEqual([studio]);
    chat.disconnected();
    chat.connected();
    expect(feed(chat, welcomeAt(0)).events.slice(1)).toEqual([{ kind: "hosts", hosts: [] }]);
    expect(chat.hosts).toEqual([]);
  });

  it("pauses or unlinks a host at once on a connection that takes hosts", () => {
    const chat = session();
    openAt(chat, 1, hosts(studio));
    expect(sent(chat.pauseHost("mac-1"))).toEqual([{ type: "pause_host", hostId: "mac-1" }]);
    expect(sent(chat.forgetHost("mac-1"))).toEqual([{ type: "forget_host", hostId: "mac-1" }]);
  });

  it("never sends pause_host or forget_host on minor 0, while closed, or late after a reconnect", () => {
    const chat = session();
    openAt(chat, 0);
    expect(chat.pauseHost("mac-1")).toEqual({ frames: [], events: [{ kind: "host_not_sent", action: "pause" }], shouldReconnect: false });
    expect(chat.forgetHost("mac-1")).toEqual({ frames: [], events: [{ kind: "host_not_sent", action: "forget" }], shouldReconnect: false });
    chat.disconnected();
    expect(chat.pauseHost("mac-1").frames).toEqual([]);
    const resent = sent(openAt(chat, 1, hosts(studio)));
    expect(resent.filter((frame) => frame.type === "pause_host" || frame.type === "forget_host")).toEqual([]);
    expect(chat.pauseHost("not an id").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });
});

describe("side threads' titles, pins and archives", () => {
  const kept = (thread: string, members: { title?: string; pinned?: boolean; archived?: boolean } = {}): ServerFrame => ({
    type: "thread",
    thread,
    at: AT,
    pinned: false,
    archived: false,
    ...members,
  });

  function openAt(chat: ChatSession, minor: number, ...sync: ServerFrame[]): Step {
    chat.connected();
    return feed(chat, { type: "welcome", minor, latestSeq: 0 }, idle, ...sync, pong);
  }

  it("sends the person's change at once and holds what your Sylo hasn't shown back, passing every thread it keeps on", () => {
    const chat = session();
    openAt(chat, 2);
    expect(chat.keepsThreads).toBe(true);
    expect(sent(chat.setThread("side-1", { title: "Lisbon weekend", pinned: true }))).toEqual([
      { type: "thread_set", thread: "side-1", title: "Lisbon weekend", pinned: true },
    ]);
    // Another device's title passes on; the pin it shows is settled, and this device's title stays to be sent again.
    expect(feed(chat, kept("side-1", { title: "Porto", pinned: true })).events).toEqual([
      { kind: "thread", thread: kept("side-1", { title: "Porto", pinned: true }) },
    ]);
    expect([...chat.threadChanges]).toEqual([["side-1", { title: "Lisbon weekend" }]]);
    feed(chat, kept("side-1", { title: "Lisbon weekend", pinned: true }));
    expect(chat.threadChanges.size).toBe(0);
  });

  it("merges what it holds for a thread, the latest change last, and sends it again after each sync that doesn't show it", () => {
    const chat = session();
    chat.setThread("side-1", { pinned: true });
    chat.setThread("side-1", { title: "Dentist", pinned: false });
    chat.setThread("side-2", { archived: true });
    chat.setThread("side-1", { archived: true });
    expect(sent(openAt(chat, 2))).toEqual([
      { type: "thread_set", thread: "side-2", archived: true },
      { type: "thread_set", thread: "side-1", title: "Dentist", pinned: false, archived: true },
    ]);
    chat.disconnected();
    expect(sent(openAt(chat, 2, kept("side-2", { archived: true })))).toEqual([
      { type: "thread_set", thread: "side-1", title: "Dentist", pinned: false, archived: true },
    ]);
    expect([...chat.threadChanges.keys()]).toEqual(["side-1"]);
  });

  it("keeps a change on the device while its Sylo doesn't keep threads, and sends it once one that does has synced", () => {
    const chat = session();
    openAt(chat, 1);
    expect(chat.keepsThreads).toBe(false);
    expect(chat.setThread("side-1", { pinned: true })).toEqual({ frames: [], events: [], shouldReconnect: false });
    chat.disconnected();
    expect(sent(openAt(chat, 1))).toEqual([]);
    chat.disconnected();
    expect(sent(openAt(chat, 2))).toEqual([{ type: "thread_set", thread: "side-1", pinned: true }]);
  });

  it("drops what it holds for a thread once the thread is erased", () => {
    const chat = session();
    open(chat, 4);
    chat.setThread("side-1", { title: "Lisbon weekend" });
    chat.setThread("side-2", { pinned: true });
    feed(chat, { type: "thread_erased", seq: 5, at: AT, thread: "side-1" });
    expect([...chat.threadChanges.keys()]).toEqual(["side-2"]);
  });

  it("signs a session before a change once your Sylo went to sleep while connected", () => {
    const chat = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    chat.connected();
    feedFrames(chat, { type: "welcome", minor: 2, latestSeq: 1, activationKey: "key-1" }, pong, pong, presenceOf("idle"), presenceOf("sleeping"));
    expect(sentFrames(chat.setThread("side-1", { archived: true })).map((frame) => frame.type)).toEqual(["session", "thread_set"]);
  });

  it("knows a sealed Sylo without keys hasn't said what it keeps, until the rest of its sync comes", () => {
    const keyless = new ChatSession({ afterSeq: 0, newId: () => "msg-1" });
    keyless.connected();
    feed(keyless, { type: "welcome", minor: 2, latestSeq: 0, activationKey: "key-1" }, presenceOf("sleeping"), pong);
    expect(keyless.isSyncing).toBe(false);
    expect(keyless.isSyncHeld).toBe(true);
    // Another device's session brings the keys, and the rest of the sync with them: `hosts` comes after the threads.
    feed(keyless, kept("side-1", { title: "Trip" }), presenceOf("idle"));
    expect(keyless.isSyncHeld).toBe(true);
    feed(keyless, { type: "hosts", hosts: [] });
    expect(keyless.isSyncHeld).toBe(false);
    // The next connection waits again.
    keyless.disconnected();
    keyless.connected();
    feed(keyless, { type: "welcome", minor: 2, latestSeq: 0, activationKey: "key-2" }, presenceOf("sleeping"), pong);
    expect(keyless.isSyncHeld).toBe(true);
    // A sealed Sylo that holds keys says it all in the sync, and one that keeps nothing sealed has nothing to wait for.
    const keyed = new ChatSession({ afterSeq: 0, signer, newId: () => "msg-1" });
    keyed.connected();
    feed(keyed, { type: "welcome", minor: 2, latestSeq: 0, activationKey: "key-1" }, kept("side-1"), idle, { type: "hosts", hosts: [] }, pong, pong);
    expect(keyed.isSyncing).toBe(false);
    expect(keyed.isSyncHeld).toBe(false);
    const plain = session();
    openAt(plain, 2);
    expect(plain.isSyncHeld).toBe(false);
  });

  it("refuses a change the protocol can't carry without keeping or sending anything", () => {
    const chat = session();
    openAt(chat, 2);
    for (const [thread, change, problem] of [
      ["not an id", { pinned: true }, "malformed"],
      ["side-1", {}, "malformed"],
      ["side-1", { title: "" }, "empty"],
      ["side-1", { title: "   " }, "empty"],
      ["side-1", { title: " Lisbon" }, "malformed"],
      ["side-1", { title: "Lisbon\nweekend" }, "malformed"],
      ["side-1", { title: "Lisbon \ud83d" }, "malformed"],
      ["side-1", { title: "x".repeat(81), pinned: true }, "too_long"],
    ] as const) {
      const step = chat.setThread(thread, change);
      expect(step.events).toEqual([{ kind: "not_sent", problem }]);
      expect(step.frames).toEqual([]);
    }
    expect(chat.threadChanges.size).toBe(0);
    // Counted in code points: 80 of them outside the BMP are a title.
    expect(sent(chat.setThread("side-1", { title: "🏝".repeat(80) }))).toHaveLength(1);
  });
});

describe("connected accounts", () => {
  /** Signs sessions, and sub-intents for `connectors` only, naming the activation and scope so the tests see what each was for. */
  const accounts: SessionSigner = {
    session: (activationKey) => ({ type: "session", intent: activationKey, sealedKeys: "AA" }),
    subIntent: (activationKey, scope) => (scope === "connectors" ? { type: "session", intent: `${activationKey}-sub`, sealedKeys: "BB" } : undefined),
  };
  const sealedWelcome = (minor: number): ServerFrame => ({ type: "welcome", minor, latestSeq: 0, activationKey: "key-1" });

  function openAt(chat: ChatSession, minor: number): void {
    chat.connected();
    feed(chat, sealedWelcome(minor), idle, pong);
  }

  /** A connection of a later minor, whose welcome also names the server's highest (rule 10). */
  function openAtHigh(chat: ChatSession, minor: number): void {
    chat.connected();
    feed(chat, { ...sealedWelcome(minor), serverMinor: minor } as ServerFrame, idle, pong);
  }

  it("sends a sub-intent naming connectors, then connect_account, on a connection that takes accounts", () => {
    const chat = new ChatSession({ afterSeq: 0, signer: accounts, newId: () => "msg-1" });
    openAt(chat, 3);
    expect(chat.takesAccounts).toBe(true);
    expect(sent(chat.connectAccount("connect-1", "gmail", "draft", "web"))).toEqual([
      { type: "session", intent: "key-1-sub", sealedKeys: "BB" },
      { type: "connect_account", connectId: "connect-1", provider: "gmail", level: "draft", return: "web" },
    ]);
    expect(sent(chat.disconnectAccount("remove-1", "conn-1"))).toEqual([
      { type: "session", intent: "key-1-sub", sealedKeys: "BB" },
      { type: "disconnect_account", connectId: "remove-1", connection: "conn-1" },
    ]);
  });

  describe("a browser's companion (rules 1038 to 1041)", () => {
    const browser = (minor: number): ChatSession => {
      const chat = new ChatSession({ afterSeq: 0, newId: () => "msg-1", companion: true });
      chat.connected({ proven: true });
      feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: minor, activationKey: "AAAA" }, idle, pong);
      return chat;
    };

    it("sends connect_account alone, for the web, since it holds no keys to sign a sub-intent with", () => {
      const chat = browser(COMPANION_CONNECT_MINOR);
      expect(chat.takesCompanionConnect).toBe(true);
      expect(sent(chat.connectAccount("connect-1", "gmail", "draft", "web"))).toEqual([
        { type: "connect_account", connectId: "connect-1", provider: "gmail", level: "draft", return: "web" },
      ]);
      // a phone's return is never a browser's
      expect(chat.connectAccount("connect-2", "gmail", "draft", "native")).toEqual({
        frames: [],
        events: [{ kind: "account_not_sent", connectId: "connect-2" }],
        shouldReconnect: false,
      });
    });

    it("sends neither a connect below that minor nor a disconnect at any minor: a full device's word", () => {
      const older = browser(COMPANION_CONNECT_MINOR - 1);
      expect(older.takesCompanionConnect).toBe(false);
      expect(older.connectAccount("connect-1", "gmail", "read", "web").events).toEqual([
        { kind: "refused", code: "device_required" },
        { kind: "account_not_sent", connectId: "connect-1" },
      ]);
      const chat = browser(COMPANION_CONNECT_MINOR);
      const removal = chat.disconnectAccount("remove-1", "conn-1");
      expect(removal.frames).toEqual([]);
      expect(removal.events).toEqual([
        { kind: "refused", code: "device_required" },
        { kind: "account_not_sent", connectId: "remove-1" },
      ]);
    });

    it("stops a connection it started with connect_cancel (rule 1042), at minor 226 or more only", () => {
      const chat = browser(COMPANION_CONNECT_MINOR);
      expect(sent(chat.cancelConnect("connect-1"))).toEqual([{ type: "connect_cancel", connectId: "connect-1" }]);
      expect(chat.cancelConnect("not a valid id!").frames).toEqual([]);
      expect(browser(COMPANION_CONNECT_MINOR - 1).cancelConnect("connect-1").frames).toEqual([]);
      // a full device's connection of that minor says it too
      const device = new ChatSession({ afterSeq: 0, signer: accounts, newId: () => "msg-1" });
      openAtHigh(device, COMPANION_CONNECT_MINOR);
      expect(sent(device.cancelConnect("connect-1"))).toEqual([{ type: "connect_cancel", connectId: "connect-1" }]);
    });

    it("holds the accounts the server told it and passes each list on", () => {
      const chat = browser(COMPANION_CONNECT_MINOR);
      expect(chat.heldConnections).toBeUndefined();
      const held: ServerFrame = {
        type: "connections_held",
        listed: true,
        connections: [{ id: "conn-1", connector: "gmail", backend: "composio", lapsed: false }],
      };
      expect(feed(chat, held).events).toEqual([{ kind: "connections_held", held }]);
      expect(chat.heldConnections).toEqual(held);
    });
  });

  it("never sends one on minor 2, while closed, without a device to sign, or late after a reconnect", () => {
    const chat = new ChatSession({ afterSeq: 0, signer: accounts, newId: () => "msg-1" });
    openAt(chat, 2);
    expect(chat.connectAccount("connect-1", "gmail", "read", "native")).toEqual({
      frames: [],
      events: [{ kind: "account_not_sent", connectId: "connect-1" }],
      shouldReconnect: false,
    });
    chat.disconnected();
    expect(chat.disconnectAccount("remove-1", "conn-1").frames).toEqual([]);
    chat.connected();
    const resent = sent(feed(chat, sealedWelcome(3), idle, pong));
    expect(resent.filter((frame) => frame.type === "connect_account" || frame.type === "disconnect_account")).toEqual([]);
    const unsigned = session();
    openAt(unsigned, 3);
    expect(unsigned.connectAccount("connect-2", "gmail", "read", "web").events).toEqual([{ kind: "account_not_sent", connectId: "connect-2" }]);
  });

  it("answers an open request for a scope its device signs, once on each connection, and passes every request on", () => {
    const chat = new ChatSession({ afterSeq: 0, signer: accounts, newId: () => "msg-1" });
    openAt(chat, 3);
    const asking: ServerFrame = { type: "intent_request", requestId: "r-1", state: "open", scope: "connectors", reason: "use" };
    const step = feed(chat, asking);
    expect(sent(step)).toEqual([{ type: "session", intent: "key-1-sub", sealedKeys: "BB" }]);
    expect(step.events).toEqual([{ kind: "intent_request", request: asking }]);
    expect(feed(chat, asking).frames).toEqual([]);
    const files: ServerFrame = { type: "intent_request", requestId: "r-2", state: "open", scope: "files", reason: "use" };
    expect(feed(chat, files).frames).toEqual([]);
    expect(feed(chat, { ...asking, state: "closed" }).frames).toEqual([]);
    chat.disconnected();
    openAt(chat, 3);
    expect(sent(feed(chat, asking))).toEqual([{ type: "session", intent: "key-1-sub", sealedKeys: "BB" }]);
    expect(sent(chat.declineIntent("r-2"))).toEqual([{ type: "intent_decline", requestId: "r-2" }]);
  });

  describe("the making of a login your Sylo asks the person to confirm (`vault_make`)", () => {
    /** A signer that, like the app's, signs `logins` only for a sub-intent the person has just confirmed. */
    const confirmedOnly: SessionSigner = {
      session: (activationKey) => ({ type: "session", intent: activationKey, sealedKeys: "AA" }),
      subIntent: (activationKey, scope, confirmed) =>
        scope === "logins" && confirmed === true ? { type: "session", intent: `${activationKey}-logins`, sealedKeys: "CC" } : undefined,
    };
    const speech = { minor: CAPS_MINOR, caps: new Set(["vault_make"]) };
    const make: ServerFrame = {
      type: "vault_request",
      requestId: "vault-request-01",
      state: "open",
      ask: { what: "login", op: "make", site: "example.com" },
      expires: AT + 86_400_000,
    };
    const opened = (signing: SessionSigner) => {
      const chat = new ChatSession({ afterSeq: 0, signer: signing, newId: () => "msg-1" });
      openAtHigh(chat, CAPS_MINOR);
      chat.received(encodeServerFrame(make, speech));
      return chat;
    };

    it("signs no `logins` for an `intent_request` of it, with no lease and no confirmation", () => {
      const chat = opened(confirmedOnly);
      const asking: ServerFrame = { type: "intent_request", requestId: "r-1", state: "open", scope: "logins", reason: "use" };
      expect(feed(chat, asking).frames).toEqual([]);
    });

    it("sends the `logins` sub-intent, then the answer `done`, in that order, once the person confirmed", () => {
      const chat = opened(confirmedOnly);
      expect(sent(chat.grantVaultMake("vault-request-01"))).toEqual([
        { type: "session", intent: "key-1-logins", sealedKeys: "CC" },
        { type: "vault_answer", requestId: "vault-request-01", outcome: "done" },
      ]);
    });

    it("answers `unable` when no sub-intent can be signed, and sends nothing for a request that is not an open make", () => {
      const chat = opened({ session: confirmedOnly.session });
      expect(sent(chat.grantVaultMake("vault-request-01"))).toEqual([{ type: "vault_answer", requestId: "vault-request-01", outcome: "unable" }]);
      const other = opened(confirmedOnly);
      feed(other, {
        type: "vault_request",
        requestId: "vault-request-02",
        state: "open",
        ask: { what: "autonomy", level: "proactive" },
        expires: AT + 300_000,
      });
      expect(other.grantVaultMake("vault-request-02").frames).toEqual([]);
      expect(other.grantVaultMake("nobody").frames).toEqual([]);
    });
  });

  it("sends a change of permissions after a sub-intent, a raise carrying its action and approval and nothing else", () => {
    const chat = new ChatSession({ afterSeq: 0, signer: accounts, newId: () => "msg-1" });
    openAtHigh(chat, 79);
    expect(chat.takesPermissions).toBe(true);
    expect(sent(chat.changePermissions("perm-1", "conn-1", ["read"], 2))).toEqual([
      { type: "session", intent: "key-1-sub", sealedKeys: "BB" },
      { type: "connector_permissions", requestId: "perm-1", connection: "conn-1", allow: ["read"], from: 2 },
    ]);
    // A device's whole signing result (`ok` and all) is what a caller has in hand: only the two members the frame has go on the wire.
    const signing = { ok: true, action: "YWN0aW9u", approval: "YXBwcm92YWw" };
    expect(sent(chat.changePermissions("perm-2", "conn-1", ["read", "draft", "act"], 2, signing))).toEqual([
      { type: "session", intent: "key-1-sub", sealedKeys: "BB" },
      {
        type: "connector_permissions",
        requestId: "perm-2",
        connection: "conn-1",
        allow: ["read", "draft", "act"],
        from: 2,
        action: "YWN0aW9u",
        approval: "YXBwcm92YWw",
      },
    ]);
  });

  it("never sends a change of permissions below minor 79 or without a device to sign a sub-intent", () => {
    const old = new ChatSession({ afterSeq: 0, signer: accounts, newId: () => "msg-1" });
    openAtHigh(old, 78);
    expect(old.takesPermissions).toBe(false);
    expect(old.changePermissions("perm-1", "conn-1", ["read"], 0)).toEqual({
      frames: [],
      events: [{ kind: "permissions_not_sent", requestId: "perm-1" }],
      shouldReconnect: false,
    });
    const unsigned = session();
    openAtHigh(unsigned, 79);
    expect(unsigned.changePermissions("perm-2", "conn-1", ["read"], 0).events).toContainEqual({ kind: "permissions_not_sent", requestId: "perm-2" });
  });

  it("passes consent pages and results on as events", () => {
    const chat = new ChatSession({ afterSeq: 0, signer: accounts, newId: () => "msg-1" });
    openAt(chat, 3);
    const consent: ServerFrame = { type: "account_consent", connectId: "connect-1", url: "https://accounts.example.com/auth?x=1", expires: AT };
    const result: ServerFrame = { type: "account_result", connectId: "connect-1", outcome: "connected", connection: "conn-1", level: "read" };
    expect(feed(chat, consent, result).events).toEqual([
      { kind: "account_consent", consent },
      { kind: "account_result", result },
    ]);
  });
});

describe("the person's notes", () => {
  const minor = (value: number, activationKey?: string): ServerFrame => ({
    type: "welcome",
    minor: value,
    latestSeq: 0,
    ...(activationKey === undefined ? {} : { activationKey }),
  });
  const note = (id: number, version = 1, more: Partial<ListedNote> = {}): ListedNote => ({
    note: id,
    version,
    at: AT + id,
    by: "sylo",
    text: `note ${id}`,
    ...more,
  });
  const notes = (changed: number, more: { readonly store?: string; readonly count?: number; readonly after?: number } = {}): ServerFrame => ({
    type: "notes",
    store: more.store ?? "store-a",
    count: more.count ?? 3,
    changed,
    ...(more.after === undefined ? {} : { after: more.after }),
  });
  const page = (requestId: string, paged: readonly number[], more: boolean, store = "store-a"): ServerFrame => ({
    type: "notes_page",
    requestId,
    notes: paged.map((id) => note(id)),
    more,
    store,
  });
  const refusedPage = (requestId: string, code: string): ServerFrame => ({ type: "notes_page", requestId, notes: [], more: false, code });
  const change = (kept: ListedNote, cause: "device" | "turn" = "device"): NoteFrame => ({ type: "note", ...kept, cause });
  const done = (opId: string, named: readonly number[]): ServerFrame => ({ type: "note_result", opId, outcome: "done", notes: [...named] });
  const refused = (opId: string, code: string): ServerFrame => ({ type: "note_result", opId, outcome: "refused", code });
  const ids = (chat: ChatSession): number[] => chat.notes.notes.map((held) => held.note);

  /** A session on a connection of minor 7 whose sync named the store, with nothing listed yet. */
  function ready(chat: ChatSession = session(), changed = 100): ChatSession {
    chat.connected();
    feed(chat, minor(7), idle, notes(changed), pong);
    return chat;
  }

  /** The same, with a first page of notes 3 and 2 held and older ones left. */
  function listed(chat: ChatSession = session()): ChatSession {
    ready(chat);
    chat.listNotes();
    feed(chat, page("msg-1", [3, 2], true));
    return chat;
  }

  it("lists nothing until a screen asks, then asks for the newest page and holds it", () => {
    const chat = ready();
    expect(chat.notes).toMatchObject({ status: "idle", notes: [], count: 3 });
    const asked = chat.listNotes();
    expect(sent(asked)).toEqual([{ type: "notes_list", requestId: "msg-1" }]);
    expect(kinds(asked)).toEqual(["notes"]);
    expect(chat.notes.status).toBe("loading");
    expect(kinds(feed(chat, page("msg-1", [3, 2], true)))).toEqual(["notes"]);
    expect(chat.notes).toMatchObject({ status: "ready", notes: [note(3), note(2)], more: true, loadingMore: false, count: 3 });
  });

  it("says where the list stands: offline, on an older Sylo unavailable, and never that none are kept", () => {
    const chat = session();
    expect(chat.listNotes().frames).toEqual([]);
    expect(chat.notes.status).toBe("offline");
    chat.connected();
    expect(sent(feed(chat, minor(6), idle, pong))).toEqual([]);
    expect(chat.notes).toMatchObject({ status: "unavailable", notes: [], count: undefined });
    expect(chat.takesNotes).toBe(false);
    chat.disconnected();
    chat.connected();
    // On a Sylo that takes notes, the list a screen wants is asked for once its sync names the store.
    expect(sent(feed(chat, minor(7), idle))).toEqual([]);
    expect(chat.notes.status).toBe("loading");
    expect(sent(feed(chat, notes(100)))).toEqual([{ type: "notes_list", requestId: "msg-1" }]);
  });

  it("pages in older notes below the lowest id it holds, naming the store, one page at a time", () => {
    const chat = listed();
    const asked = chat.moreNotes();
    expect(sent(asked)).toEqual([{ type: "notes_list", requestId: "msg-2", before: 2, store: "store-a" }]);
    expect(chat.notes.loadingMore).toBe(true);
    expect(chat.moreNotes().frames).toEqual([]);
    feed(chat, page("msg-2", [1], false));
    expect(chat.notes).toMatchObject({ notes: [note(3), note(2), note(1)], more: false, loadingMore: false });
    expect(chat.moreNotes().frames).toEqual([]);
  });

  it("drops a page that answers a list it no longer waits for, and one asked below an id that is no longer its lowest", () => {
    const chat = listed();
    expect(feed(chat, page("msg-9", [9], false)).events).toEqual([]);
    chat.moreNotes();
    // The note it asked below is removed before the page comes.
    feed(chat, { type: "note", note: 2, version: 2, gone: AT, cause: "device" }, notes(200, { after: 100 }));
    feed(chat, page("msg-2", [1], false));
    expect(ids(chat)).toEqual([3]);
    expect(chat.notes.more).toBe(true);
    expect(sent(chat.moreNotes())).toEqual([{ type: "notes_list", requestId: "msg-3", before: 3, store: "store-a" }]);
  });

  it("applies each change in order, tells it as a note, and holds its list current through the notes that follow", () => {
    const chat = listed();
    const added = change(note(4), "turn");
    const step = feed(chat, added, notes(200, { after: 100, count: 4 }));
    expect(step.events).toEqual([{ kind: "note", note: added, store: "store-a" }, { kind: "notes" }, { kind: "notes" }]);
    expect(step.frames).toEqual([]);
    feed(chat, change(note(3, 2, { text: "corrected" })), notes(300, { after: 200, count: 4 }));
    feed(chat, { type: "note", note: 2, version: 2, gone: AT, cause: "device" }, notes(400, { after: 300, count: 3 }));
    expect(chat.notes).toMatchObject({ status: "ready", notes: [note(4), note(3, 2, { text: "corrected" })], count: 3 });
    // A version it has read past changes nothing, though the frame is still told.
    expect(kinds(feed(chat, change(note(3))))).toEqual(["note"]);
  });

  it("holds each note with every member its frame or its page gave it, and nothing of what made the change", () => {
    const chat = listed();
    const whole: ListedNote = {
      note: 4,
      version: 2,
      at: AT,
      by: "import",
      text: "Allergic to penicillin",
      changed: AT + 5,
      topic: "Health",
      from: "paste",
      batch: "import-1",
      seq: 12,
    };
    // A note it didn't hold, then the same note corrected: each time the whole of it is what a screen reads.
    feed(chat, { type: "note", ...whole, version: 1, cause: "run", runId: "run-1", thread: "side-1" });
    feed(chat, { type: "note", ...whole, cause: "turn", thread: "side-1", was: { text: "Allergic to something", topic: "Before" } });
    expect(chat.notes.notes[0]).toEqual(whole);
    // A page gives the same members, and a faulty one that repeats a note at or above the id it was asked below adds nothing twice.
    chat.moreNotes();
    feed(chat, {
      type: "notes_page",
      requestId: "msg-2",
      notes: [
        { ...whole, note: 2 },
        { ...whole, note: 1 },
      ],
      more: false,
      store: "store-a",
    });
    expect(chat.notes.notes).toEqual([whole, note(3), note(2), { ...whole, note: 1 }]);
  });

  it("holds the words before a change nowhere: they pass through the note event alone", () => {
    const chat = listed();
    const forgotten: NoteFrame = { type: "note", note: 3, version: 2, gone: AT, cause: "turn", was: { text: "the words before", topic: "Home" } };
    const step = feed(chat, forgotten);
    expect(step.events[0]).toEqual({ kind: "note", note: forgotten, store: "store-a" });
    expect(JSON.stringify(chat.notes)).not.toContain("the words before");
    expect(JSON.stringify([...chat.notes.ops])).not.toContain("the words before");
  });

  it("lists again when notes says it missed a change, once, and shows what it held until the page comes", () => {
    const chat = listed();
    const stale = feed(chat, notes(300, { after: 200 }));
    expect(sent(stale)).toEqual([{ type: "notes_list", requestId: "msg-2" }]);
    expect(chat.notes).toMatchObject({ status: "stale", notes: [note(3), note(2)] });
    // More changes while that list is on its way ask for no other: the page will hold them.
    expect(feed(chat, notes(400, { after: 300 })).frames).toEqual([]);
    feed(chat, page("msg-2", [6, 5], true));
    expect(chat.notes).toMatchObject({ status: "ready", notes: [note(6), note(5)] });
  });

  it("after a reconnect lists again only when the sync's notes says the list is stale", () => {
    const chat = listed();
    chat.disconnected();
    expect(chat.notes.status).toBe("offline");
    chat.connected();
    expect(sent(feed(chat, minor(7), idle))).toEqual([]);
    expect(chat.notes.status).toBe("stale");
    expect(sent(feed(chat, notes(100), pong))).toEqual([]);
    expect(chat.notes).toMatchObject({ status: "ready", notes: [note(3), note(2)] });
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor(7), idle, notes(500), pong))).toEqual([{ type: "notes_list", requestId: "msg-2" }]);
  });

  it("drops every note of another store, and the ops that name one, and lists again", () => {
    const chat = listed();
    chat.editNote("op-edit", "store-a", 3, 1, { text: "corrected" });
    chat.removeNotes("op-remove", "store-a", { batch: "import-1" });
    chat.addNote("op-add", "A new note");
    const step = feed(chat, notes(7, { store: "store-b", count: 1 }));
    expect(step.events.filter((event) => event.kind === "note_result")).toEqual([
      { kind: "note_result", opId: "op-edit", outcome: "refused", code: "stale" },
      { kind: "note_result", opId: "op-remove", outcome: "refused", code: "stale" },
    ]);
    expect(sent(step)).toEqual([{ type: "notes_list", requestId: "msg-2" }]);
    expect(chat.notes).toMatchObject({ status: "loading", notes: [], more: false, count: 1 });
    expect([...chat.notes.ops.keys()]).toEqual(["op-add"]);
    // A change of the new store read before its first page is held nowhere: no note of one store sits among another's.
    feed(chat, change(note(1)));
    expect(ids(chat)).toEqual([]);
    feed(chat, page("msg-2", [1], false, "store-b"));
    expect(sent(chat.editNote("op-edit-2", "store-b", 1, 1, { topic: "Home" }))).toEqual([
      { type: "note_edit", opId: "op-edit-2", store: "store-b", note: 1, version: 1, topic: "Home" },
    ]);
  });

  it("never sends an op that names a note under a marker it no longer holds, whatever a screen or a way back still showed", () => {
    const chat = listed();
    // What a screen read and kept: the list's marker with the note it shows, and a removal of your Sylo's with the words before.
    const shown = chat.notes;
    expect(shown.store).toBe("store-a");
    const forgotten: NoteFrame = { type: "note", note: 3, version: 2, gone: AT, cause: "turn", was: { text: "note 3" } };
    const [told] = feed(chat, forgotten, notes(200, { after: 100, count: 2 })).events;
    expect(told).toEqual({ kind: "note", note: forgotten, store: "store-a" });
    // Your Sylo's storage starts again, or a history is read back: ids 2 and 3 now name other notes, one of them just removed.
    feed(chat, notes(0, { store: "store-b", count: 5 }));
    expect(chat.notes).toMatchObject({ store: "store-b", notes: [] });
    // The screen hasn't drawn again yet, and the way back is still offered: each names the marker it was read under, and none is sent.
    const acted = [
      chat.restoreNote("op-1", "store-a", 3, { text: "note 3" }),
      chat.editNote("op-2", "store-a", 2, 1, { text: "meant for the old note 2" }),
      chat.removeNotes("op-3", "store-a", { notes: [{ note: 2, version: 1 }] }),
      chat.removeNotes("op-4", "store-a", { through: 3 }),
      chat.removeNotes("op-5", "store-a", { batch: "import-1" }),
    ];
    expect(acted.flatMap((step) => step.frames)).toEqual([]);
    expect(acted.flatMap((step) => step.events)).toEqual(
      ["op-1", "op-2", "op-3", "op-4", "op-5"].map((opId) => ({ kind: "note_result", opId, outcome: "refused", code: "stale" })),
    );
    expect(chat.notes.ops.size).toBe(0);
    // Under the marker held now, the same ops go, naming it.
    expect(sent(chat.restoreNote("op-6", "store-b", 3, { text: "of the new store" }))).toEqual([
      { type: "note_restore", opId: "op-6", store: "store-b", note: 3, text: "of the new store" },
    ]);
    // A note kept or an import brought in names no note: neither is held to a marker.
    expect(sent(chat.addNote("op-7", "kept"))).toHaveLength(1);
    expect(sent(chat.importNotes("op-8", "import-2", "paste", ["a line"]))).toHaveLength(1);
  });

  it("takes a page of another store in place of all it held, and never pages on under the old one", () => {
    const chat = listed();
    chat.moreNotes();
    chat.listNotes();
    feed(chat, page("msg-3", [9], true, "store-b"));
    expect(chat.notes).toMatchObject({ notes: [note(9)], more: true, loadingMore: false });
    // The page asked for under the old store is dropped when it comes.
    feed(chat, page("msg-2", [1], false));
    expect(ids(chat)).toEqual([9]);
    expect(sent(chat.moreNotes())).toEqual([{ type: "notes_list", requestId: "msg-4", before: 9, store: "store-b" }]);
  });

  it("drops a next page that comes under another store's marker than the one its notes are held under", () => {
    const chat = listed();
    chat.moreNotes();
    feed(chat, page("msg-2", [1], false, "store-b"));
    expect(chat.notes).toMatchObject({ notes: [note(3), note(2)], more: true, loadingMore: false });
  });

  it("sends each op at once with its opId, names the store for one that names a note, and tells its result once", () => {
    const chat = listed();
    expect(sent(chat.addNote("op-1", "The spare key is with Ana", "Home"))).toEqual([
      { type: "note_add", opId: "op-1", text: "The spare key is with Ana", topic: "Home" },
    ]);
    expect(sent(chat.editNote("op-2", "store-a", 3, 1, { text: "corrected", topic: "" }))).toEqual([
      { type: "note_edit", opId: "op-2", store: "store-a", note: 3, version: 1, text: "corrected", topic: "" },
    ]);
    const seen = [
      { note: 3, version: 1 },
      { note: 2, version: 4 },
    ];
    expect(sent(chat.removeNotes("op-3", "store-a", { notes: seen }))).toEqual([{ type: "notes_remove", opId: "op-3", store: "store-a", notes: seen }]);
    expect(sent(chat.removeNotes("op-4", "store-a", { through: 3 }))).toEqual([{ type: "notes_remove", opId: "op-4", store: "store-a", through: 3 }]);
    expect(sent(chat.restoreNote("op-5", "store-a", 2, { text: "note 2" }))).toEqual([
      { type: "note_restore", opId: "op-5", store: "store-a", note: 2, text: "note 2" },
    ]);
    expect(sent(chat.importNotes("op-6", "import-1", "paste", ["one", "two"]))).toEqual([
      { type: "notes_import", opId: "op-6", batch: "import-1", from: "paste", lines: ["one", "two"] },
    ]);
    expect([...chat.notes.ops.keys()]).toEqual(["op-1", "op-2", "op-3", "op-4", "op-5", "op-6"]);
    expect(chat.notes.ops.get("op-1")).toEqual({
      frame: { type: "note_add", opId: "op-1", text: "The spare key is with Ana", topic: "Home" },
      waiting: "result",
    });
    expect(feed(chat, done("op-1", [4])).events).toEqual([{ kind: "note_result", opId: "op-1", outcome: "done", notes: [4] }, { kind: "notes" }]);
    expect(feed(chat, refused("op-2", "changed")).events).toEqual([
      { kind: "note_result", opId: "op-2", outcome: "refused", code: "changed" },
      { kind: "notes" },
    ]);
    expect(feed(chat, { type: "note_result", opId: "op-4", outcome: "done", count: 2 }).events[0]).toEqual({
      kind: "note_result",
      opId: "op-4",
      outcome: "done",
      count: 2,
    });
    expect(feed(chat, { type: "note_result", opId: "op-6", outcome: "done", notes: [5], same: 1, leftOut: 0 }).events[0]).toEqual({
      kind: "note_result",
      opId: "op-6",
      outcome: "done",
      notes: [5],
      same: 1,
      leftOut: 0,
    });
    // An answer to an op it doesn't keep, or to one already answered, is dropped.
    expect(feed(chat, done("op-1", [4]), done("op-9", [9])).events).toEqual([]);
    expect([...chat.notes.ops.keys()]).toEqual(["op-3", "op-5"]);
  });

  it("keeps an op until its result and sends it again after each welcome: after the session and the messages, in the order made", () => {
    let next = 0;
    const chat = new ChatSession({ afterSeq: 0, signer, now: () => AT, newId: () => `msg-${++next}` });
    chat.connected();
    feed(chat, minor(7, "key-1"), idle, notes(100), pong, pong);
    chat.addNote("op-1", "first");
    chat.editNote("op-2", "store-a", 3, 1, { text: "second" });
    chat.send("a message");
    chat.disconnected();
    expect([...chat.notes.ops.keys()]).toEqual(["op-1", "op-2"]);
    chat.connected();
    expect(sent(feed(chat, minor(7, "key-1"))).map((frame) => ("opId" in frame ? frame.opId : frame.type))).toEqual([
      "session",
      "ping",
      "send",
      "op-1",
      "op-2",
    ]);
    feed(chat, done("op-1", [4]));
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, minor(7, "key-1"))).map((frame) => ("opId" in frame ? frame.opId : frame.type))).toEqual(["session", "ping", "send", "op-2"]);
  });

  it("gives an op up as unknown 12 hours after it was first sent, and never sends it again", () => {
    let now = AT;
    const chat = ready(session(0, () => now));
    chat.addNote("op-1", "kept");
    chat.disconnected();
    now += NOTE_OP_GIVE_UP_MS - 1;
    chat.connected();
    expect(sent(feed(chat, minor(7)))).toEqual([{ type: "note_add", opId: "op-1", text: "kept" }]);
    chat.disconnected();
    now += 1;
    chat.connected();
    const step = feed(chat, minor(7));
    expect(sent(step)).toEqual([]);
    expect(step.events).toContainEqual({ kind: "note_result", opId: "op-1", outcome: "unknown" });
    expect(chat.notes.ops.size).toBe(0);
  });

  it("neither sends nor keeps an op without a connection that takes notes, or one naming a note under a marker it doesn't hold", () => {
    const chat = session();
    expect(chat.addNote("op-1", "kept").events).toEqual([{ kind: "note_result", opId: "op-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, minor(6), idle, pong);
    const offline = chat.addNote("op-2", "kept");
    expect(offline.frames).toEqual([]);
    expect(offline.events).toEqual([{ kind: "note_result", opId: "op-2", outcome: "offline" }]);
    chat.disconnected();
    chat.connected();
    feed(chat, minor(7), idle, pong);
    // No marker is held yet, so whatever marker the caller kept a note under isn't this connection's: the op goes nowhere.
    const unheld = chat.removeNotes("op-3", "store-a", { notes: [{ note: 1, version: 1 }] });
    expect(unheld.frames).toEqual([]);
    expect(unheld.events).toEqual([{ kind: "note_result", opId: "op-3", outcome: "refused", code: "stale" }]);
    expect(sent(chat.addNote("op-4", "kept"))).toEqual([{ type: "note_add", opId: "op-4", text: "kept" }]);
    expect([...chat.notes.ops.keys()]).toEqual(["op-4"]);
    chat.disconnected();
    chat.connected();
    // Nothing waits but the op already sent.
    expect(sent(feed(chat, minor(7)))).toEqual([{ type: "note_add", opId: "op-4", text: "kept" }]);
  });

  it("gives up the ops it kept as unknown on an older Sylo, drops the notes it held, and holds none of them on a later one until listed", () => {
    const chat = listed();
    chat.addNote("op-1", "kept");
    chat.disconnected();
    chat.connected();
    const step = feed(chat, minor(6), idle, pong);
    expect(sent(step)).toEqual([]);
    expect(step.events).toContainEqual({ kind: "note_result", opId: "op-1", outcome: "unknown" });
    expect(chat.notes).toMatchObject({ status: "unavailable", notes: [], count: undefined });
    expect(chat.notes.ops.size).toBe(0);
  });

  it("refuses words it can't send, without sending or keeping them", () => {
    const chat = listed();
    const [lineSeparator, paragraphSeparator] = ["\u2028", "\u2029"];
    const cases: Step[] = [
      chat.addNote("op-1", "   "),
      chat.addNote("op-1", "a".repeat(2001)),
      chat.addNote("op-1", "fine", "two\nlines"),
      chat.addNote("op-1", "fine", " padded"),
      chat.addNote("op-1", "fine", `two${lineSeparator}lines`),
      chat.editNote("op-1", "store-a", 3, 1, { topic: `two${paragraphSeparator}lines` }),
      chat.restoreNote("op-1", "store-a", 2, { text: "fine", topic: "two\rlines" }),
      chat.addNote("op 1", "fine"),
      chat.editNote("op-1", "store-a", 3, 1, {}),
      chat.editNote("op-1", "store-a", 0, 1, { text: "fine" }),
      chat.removeNotes("op-1", "store-a", { notes: [] }),
      chat.removeNotes("op-1", "store-a", { notes: Array.from({ length: 101 }, (_, index) => ({ note: index + 1, version: 1 })) }),
      chat.removeNotes("op-1", "store-a", {
        notes: [
          { note: 2, version: 1 },
          { note: 2, version: 2 },
        ],
      }),
      chat.removeNotes("op-1", "store-a", { notes: [{ note: 2, version: 0 }] }),
      chat.restoreNote("op-1", "store-a", 2, { text: "" }),
      chat.importNotes("op-1", "import-1", "Paste", ["fine"]),
      chat.importNotes("op-1", "import-1", "paste", ["fine", " "]),
      chat.importNotes(
        "op-1",
        "import-1",
        "paste",
        Array.from({ length: 9 }, () => "a".repeat(2000)),
      ),
    ];
    expect(cases.map((step) => [step.frames.length, kinds(step)])).toEqual(cases.map(() => [0, ["not_sent"]]));
    expect(cases.map((step) => (step.events[0]?.kind === "not_sent" ? step.events[0].problem : undefined)).slice(0, 4)).toEqual([
      "empty",
      "too_long",
      "malformed",
      "malformed",
    ]);
    expect(chat.notes.ops.size).toBe(0);
    // An opId in use names one op: a second under it is refused here, as your Sylo would ignore it.
    chat.addNote("op-1", "first");
    expect(chat.addNote("op-1", "second").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });

  it("keeps an op answered no_keys, sends it again once after the session it signs, and again when your Sylo wakes", () => {
    let next = 0;
    const chat = new ChatSession({ afterSeq: 0, signer, now: () => AT, newId: () => `msg-${++next}` });
    chat.connected();
    feed(chat, minor(7, "key-1"), presenceOf("idle"), notes(100), pong, pong);
    chat.addNote("op-1", "kept");
    expect(feed(chat, refused("op-1", "no_keys")).events).toEqual([{ kind: "notes" }]);
    expect(chat.notes.ops.get("op-1")?.waiting).toBe("keys");
    expect(sent(feed(chat, { type: "rekey", activationKey: "key-1" })).map((frame) => frame.type)).toEqual(["session", "note_add"]);
    expect(chat.notes.ops.get("op-1")?.waiting).toBe("result");
    // Refused again: a second session of this device's doesn't send it a third time, so a session your Sylo won't take starts no loop.
    feed(chat, refused("op-1", "no_keys"));
    expect(sent(feed(chat, { type: "rekey", activationKey: "key-1" })).map((frame) => frame.type)).toEqual(["session"]);
    expect(sent(feed(chat, presenceOf("sleeping")))).toEqual([]);
    expect(sent(feed(chat, presenceOf("idle")))).toEqual([{ type: "note_add", opId: "op-1", text: "kept" }]);
    feed(chat, done("op-1", [4]));
    expect(sent(feed(chat, presenceOf("sleeping"), presenceOf("idle")))).toEqual([]);
  });

  it("signs a session before an op once your Sylo went to sleep while connected", () => {
    let next = 0;
    const chat = new ChatSession({ afterSeq: 0, signer, now: () => AT, newId: () => `msg-${++next}` });
    chat.connected();
    feed(chat, minor(7, "key-1"), presenceOf("idle"), notes(100), pong, pong, presenceOf("sleeping"));
    expect(sent(chat.addNote("op-1", "kept")).map((frame) => frame.type)).toEqual(["session", "note_add"]);
  });

  it("says locked while a sealed Sylo holds no keys, and lists once it wakes", () => {
    const chat = session();
    chat.listNotes();
    chat.connected();
    // No device of this client's signs: the sync is presence alone.
    feed(chat, minor(7, "key-1"), presenceOf("sleeping"), pong);
    expect(chat.notes.status).toBe("locked");
    // Another device brought keys: the rest of the sync comes, with notes, and the list is asked for.
    const woke = feed(chat, presenceOf("idle"), { type: "hosts", hosts: [] }, notes(100));
    expect(sent(woke)).toEqual([{ type: "notes_list", requestId: "msg-1" }]);
    feed(chat, page("msg-1", [3], false));
    expect(chat.notes.status).toBe("ready");
    // Later it sleeps again, and a list asked then is refused: it is asked again when your Sylo wakes.
    feed(chat, presenceOf("sleeping"));
    expect(sent(chat.listNotes())).toEqual([{ type: "notes_list", requestId: "msg-2" }]);
    feed(chat, refusedPage("msg-2", "no_keys"));
    expect(chat.notes).toMatchObject({ status: "locked", notes: [note(3)] });
    expect(sent(feed(chat, presenceOf("idle")))).toEqual([{ type: "notes_list", requestId: "msg-3" }]);
  });

  it("says busy when your Sylo refuses the list for now, and asks again only when the screen does", () => {
    const chat = ready();
    chat.listNotes();
    feed(chat, refusedPage("msg-1", "busy"));
    expect(chat.notes.status).toBe("busy");
    expect(feed(chat, notes(200, { after: 100 })).frames).toEqual([]);
    const again = session();
    ready(again);
    again.listNotes();
    feed(again, refusedPage("msg-1", "busy"));
    expect(sent(again.listNotes())).toEqual([{ type: "notes_list", requestId: "msg-2" }]);
    expect(again.notes.status).toBe("loading");
  });

  it("lists again when your Sylo answers stale: the newest page says which store it holds", () => {
    const chat = listed();
    chat.editNote("op-1", "store-a", 3, 1, { text: "corrected" });
    const step = feed(chat, refused("op-1", "stale"));
    expect(step.events[0]).toEqual({ kind: "note_result", opId: "op-1", outcome: "refused", code: "stale" });
    expect(sent(step)).toEqual([{ type: "notes_list", requestId: "msg-2" }]);
    chat.moreNotes();
    const other = listed();
    other.moreNotes();
    expect(sent(feed(other, refusedPage("msg-2", "stale")))).toEqual([{ type: "notes_list", requestId: "msg-3" }]);
  });

  it("lets the notes go when no screen shows them, keeping the ops on their way", () => {
    const chat = listed();
    chat.addNote("op-1", "kept");
    chat.forgetNotes();
    expect(chat.notes).toMatchObject({ status: "idle", notes: [], more: false });
    expect([...chat.notes.ops.keys()]).toEqual(["op-1"]);
    // Changes are still told, for whatever shows them beside the conversation, and held nowhere.
    expect(kinds(feed(chat, change(note(9)), notes(200, { after: 100 })))).toEqual(["note", "notes"]);
    expect(ids(chat)).toEqual([]);
    expect(sent(chat.listNotes())).toEqual([{ type: "notes_list", requestId: "msg-2" }]);
  });

  it("says why words can't be a note or a topic, and cuts an import into the chunks an op takes", () => {
    expect([noteTextProblem("fine"), noteTextProblem(" \n "), noteTextProblem("\u{1F994}".repeat(2000)), noteTextProblem("a".repeat(2001))]).toEqual([
      undefined,
      "empty",
      undefined,
      "too_long",
    ]);
    expect(noteTextProblem("\ud800")).toBe("malformed");
    // A topic is one line: no line break of any kind.
    expect(["\n", "\r", "\u000b", "\u000c", "\u0085", "\u2028", "\u2029"].map((char) => noteTopicProblem(`Food${char}Drink`))).toEqual(
      Array.from({ length: 7 }, () => "malformed"),
    );
    expect([noteTopicProblem("Home"), noteTopicProblem(""), noteTopicProblem("a".repeat(49)), noteTopicProblem("a\tb"), noteTopicProblem("a ")]).toEqual([
      undefined,
      "empty",
      "too_long",
      "malformed",
      "malformed",
    ]);
    expect(importChunks([])).toEqual([]);
    expect(importChunks(Array.from({ length: 120 }, (_, index) => `line ${index}`)).map((chunk) => chunk.length)).toEqual([50, 50, 20]);
    const long = Array.from({ length: 20 }, () => "\u{1F994}".repeat(2000));
    expect(importChunks(long).map((chunk) => chunk.length)).toEqual([8, 8, 4]);
    expect(importChunks(["a".repeat(2000), "b".repeat(14_000), "c"]).map((chunk) => chunk.length)).toEqual([2, 1]);
  });
});

describe("what Sylo keeps", () => {
  const minor = (value: number, activationKey?: string): ServerFrame => ({
    type: "welcome",
    minor: value,
    latestSeq: 0,
    ...(activationKey === undefined ? {} : { activationKey }),
  });
  const off = { remember: false, say: true, leaveOut: ["health"] };
  const kept = (version: number, setting = off): ServerFrame => ({ type: "keeping", version, ...setting, at: AT + version });
  const never: ServerFrame = { type: "keeping", version: 0, remember: true, say: true, leaveOut: [] };
  const done = (opId: string): ServerFrame => ({ type: "keeping_result", opId, outcome: "done" });
  const refused = (opId: string, code: string): ServerFrame => ({ type: "keeping_result", opId, outcome: "refused", code });
  const typesOf = (step: Step): string[] => sent(step).map((frame) => ("opId" in frame ? frame.opId : frame.type));

  function ready(chat: ChatSession = session(), ...frames: ServerFrame[]): ChatSession {
    chat.connected();
    feed(chat, minor(KEEPING_MINOR), idle, ...frames, pong);
    return chat;
  }

  it("shows no setting until a keeping is read: offline, unsupported on an older Sylo, waiting, and then the setting", () => {
    const chat = session();
    expect(chat.keeping).toEqual({ state: "offline", ops: new Map() });
    chat.connected();
    feed(chat, minor(KEEPING_MINOR - 1), idle, pong);
    expect(chat.keeping.state).toBe("unsupported");
    expect(chat.takesKeeping).toBe(false);
    chat.disconnected();
    chat.connected();
    feed(chat, minor(KEEPING_MINOR), idle);
    expect(chat.keeping).toEqual({ state: "waiting", ops: new Map() });
    expect(kinds(feed(chat, never))).toEqual(["keeping"]);
    expect(chat.keeping).toEqual({ state: "set", version: 0, setting: { remember: true, say: true, leaveOut: [] }, ops: new Map() });
    feed(chat, kept(2));
    expect(chat.keeping).toEqual({ state: "set", version: 2, setting: off, at: AT + 2, ops: new Map() });
  });

  it("takes the latest keeping as the setting whatever its version, and never shows one it can't read as a setting", () => {
    const chat = ready(session(), kept(5));
    feed(chat, kept(3, { remember: true, say: false, leaveOut: [] }));
    expect(chat.keeping).toMatchObject({ state: "set", version: 3, setting: { remember: true, say: false, leaveOut: [] } });
    feed(chat, { type: "keeping", version: 3, unavailable: true });
    expect(chat.keeping).toEqual({ state: "unavailable", version: 3, ops: new Map() });
  });

  it("holds nothing of the setting across a lost connection", () => {
    const chat = ready(session(), kept(2));
    expect(kinds(chat.disconnected())).toContain("keeping");
    expect(chat.keeping.state).toBe("offline");
    chat.connected();
    feed(chat, minor(KEEPING_MINOR), idle);
    expect(chat.keeping.state).toBe("waiting");
  });

  it("sends the whole setting with its opId and the version changed, and tells the result once", () => {
    const chat = ready(session(), kept(2));
    const step = chat.setKeeping("op-1", { remember: true, say: true, leaveOut: ["health", "my ex"] }, 2);
    expect(sent(step)).toEqual([{ type: "keeping_set", opId: "op-1", keeping: { remember: true, say: true, leaveOut: ["health", "my ex"] }, version: 2 }]);
    expect(chat.keeping.ops.get("op-1")).toEqual({ setting: { remember: true, say: true, leaveOut: ["health", "my ex"] }, version: 2, waiting: "result" });
    expect(feed(chat, done("op-1")).events).toEqual([{ kind: "keeping_result", opId: "op-1", outcome: "done" }, { kind: "keeping" }]);
    expect(chat.keeping.ops.size).toBe(0);
    expect(feed(chat, done("op-1")).events).toEqual([]);
  });

  it("tells a change your Sylo refused because the setting changed, with the setting as it is by then", () => {
    const chat = ready(session(), kept(2));
    chat.setKeeping("op-1", { remember: true, say: true, leaveOut: [] }, 2);
    const step = feed(chat, kept(3), refused("op-1", "changed"));
    expect(step.events).toEqual([{ kind: "keeping" }, { kind: "keeping_result", opId: "op-1", outcome: "refused", code: "changed" }, { kind: "keeping" }]);
    expect(chat.keeping).toMatchObject({ state: "set", version: 3, setting: off });
  });

  it("sends nothing your Sylo would refuse, and says why", () => {
    const chat = ready(session(), never);
    const problems = (leaveOut: string[]) => chat.setKeeping("op-1", { remember: true, say: true, leaveOut }, 0);
    for (const [leaveOut, problem] of [
      [["my\nex"], "topic_characters"],
      [['"ex"'], "topic_characters"],
      [[""], "topic_empty"],
      [["a".repeat(33)], "topic_too_long"],
      [["Health", "health"], "topic_twice"],
      [Array.from({ length: 9 }, (_, at) => `a${at}`), "too_many"],
      [["健".repeat(32), "康".repeat(32), "状".repeat(22)], "too_long_together"],
    ] as const) {
      const step = problems([...leaveOut]);
      expect(step.frames).toEqual([]);
      expect(step.events).toEqual([{ kind: "not_sent", problem }]);
    }
    expect(chat.keeping.ops.size).toBe(0);
  });

  it("neither sends nor keeps a change without a connection that takes it, and refuses an opId in use", () => {
    const chat = session();
    expect(chat.setKeeping("op-1", off, 0).events).toEqual([{ kind: "keeping_result", opId: "op-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, minor(KEEPING_MINOR - 1), idle, pong);
    const step = chat.setKeeping("op-1", off, 0);
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "keeping_result", opId: "op-1", outcome: "offline" }]);
    const taking = ready();
    taking.setKeeping("op-1", off, 0);
    expect(taking.setKeeping("op-1", off, 0).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });

  it("keeps a change until its result and sends it again after each welcome, after the session, the messages and the note ops", () => {
    let next = 0;
    const chat = new ChatSession({ afterSeq: 0, signer, now: () => AT, newId: () => `msg-${++next}` });
    chat.connected();
    feed(chat, minor(KEEPING_MINOR, "key-1"), idle, { type: "notes", store: "store-a", count: 0, changed: 0 }, never, pong, pong);
    chat.addNote("op-1", "first");
    chat.setKeeping("op-2", off, 0);
    chat.send("a message");
    chat.disconnected();
    expect([...chat.keeping.ops.keys()]).toEqual(["op-2"]);
    chat.connected();
    expect(typesOf(feed(chat, minor(KEEPING_MINOR, "key-1")))).toEqual(["session", "ping", "send", "op-1", "op-2"]);
    feed(chat, done("op-2"));
    chat.disconnected();
    chat.connected();
    expect(typesOf(feed(chat, minor(KEEPING_MINOR, "key-1")))).toEqual(["session", "ping", "send", "op-1"]);
  });

  it("gives a change up as unknown 12 hours after it was first sent, and on an older Sylo", () => {
    let now = AT;
    const chat = new ChatSession({ afterSeq: 0, now: () => now, newId: () => "id" });
    chat.connected();
    feed(chat, minor(KEEPING_MINOR), idle, never, pong);
    chat.setKeeping("op-1", off, 0);
    chat.disconnected();
    now = AT + NOTE_OP_GIVE_UP_MS - 1;
    chat.connected();
    expect(typesOf(feed(chat, minor(KEEPING_MINOR)))).toEqual(["op-1"]);
    chat.disconnected();
    now = AT + NOTE_OP_GIVE_UP_MS;
    chat.connected();
    const step = feed(chat, minor(KEEPING_MINOR));
    expect(typesOf(step)).toEqual([]);
    expect(step.events).toContainEqual({ kind: "keeping_result", opId: "op-1", outcome: "unknown" });
    const older = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "id" });
    older.connected();
    feed(older, minor(KEEPING_MINOR), idle, never, pong);
    older.setKeeping("op-1", off, 0);
    older.disconnected();
    older.connected();
    expect(feed(older, minor(KEEPING_MINOR - 1)).events).toContainEqual({ kind: "keeping_result", opId: "op-1", outcome: "unknown" });
    expect(older.keeping.ops.size).toBe(0);
  });

  it("keeps a change answered no_keys, sends it again once after the session it signs, and again when your Sylo wakes", () => {
    let next = 0;
    const chat = new ChatSession({ afterSeq: 0, signer, now: () => AT, newId: () => `msg-${++next}` });
    chat.connected();
    feed(chat, minor(KEEPING_MINOR, "key-1"), presenceOf("idle"), never, pong, pong);
    chat.setKeeping("op-1", off, 0);
    expect(feed(chat, refused("op-1", "no_keys")).events).toEqual([{ kind: "keeping" }]);
    expect(chat.keeping.ops.get("op-1")?.waiting).toBe("keys");
    expect(typesOf(feed(chat, { type: "rekey", activationKey: "key-1" }))).toEqual(["session", "op-1"]);
    feed(chat, refused("op-1", "no_keys"));
    expect(typesOf(feed(chat, { type: "rekey", activationKey: "key-1" }))).toEqual(["session"]);
    expect(typesOf(feed(chat, presenceOf("sleeping"), presenceOf("idle")))).toEqual(["op-1"]);
    feed(chat, done("op-1"));
    expect(typesOf(feed(chat, presenceOf("sleeping"), presenceOf("idle")))).toEqual([]);
  });
});

describe("a turn's name", () => {
  it("hands on the turn a delta names, or the run, and the message as it came", () => {
    const chat = session();
    open(chat);
    const turned = feed(chat, { type: "delta", messageId: "m-1", text: "On", turn: "turn-1", thread: "side-1" });
    expect(turned.events).toEqual([{ kind: "delta", messageId: "m-1", text: "On", thread: "side-1", turn: "turn-1" }]);
    const run = feed(chat, { type: "delta", messageId: "m-2", text: "Found", runId: "run-1" });
    expect(run.events).toEqual([{ kind: "delta", messageId: "m-2", text: "Found", runId: "run-1" }]);
    const plain = feed(chat, { type: "delta", messageId: "m-3", text: "Paused" });
    expect(plain.events).toEqual([{ kind: "delta", messageId: "m-3", text: "Paused" }]);
    const message: ServerFrame = { type: "message", seq: 1, at: AT, from: "sylo", text: "On it", messageId: "m-1", turn: "turn-1" };
    expect(feed(chat, message).events).toEqual([{ kind: "message", message, streamed: "On" }]);
  });

  it("hands on the turn a note names with the note", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(TURN_NAMES_MINOR), idle, { type: "notes", store: "store-a", count: 0, changed: 1 }, pong);
    const note: ServerFrame = { type: "note", note: 1, version: 1, at: AT, by: "sylo", text: "kept", cause: "turn", turn: "turn-1" };
    expect(feed(chat, note).events).toEqual([{ kind: "note", note, store: "store-a" }]);
  });
});

describe("an op given up at a set time", () => {
  const TenMinutes = 10 * 60_000;
  const store = "store-a";
  const welcomed = welcomeAtMinor(TURN_NAMES_MINOR);
  const synced: ServerFrame[] = [idle, { type: "notes", store, count: 1, changed: 1 }, pong];
  const done = (opId: string): ServerFrame => ({ type: "note_result", opId, outcome: "done", notes: [1] });
  const unknown = (opId: string): ChatEvent => ({ kind: "note_result", opId, outcome: "unknown" });

  function clocked(): { readonly chat: ChatSession; readonly at: (time: number) => void } {
    let now = AT;
    const chat = session(0, () => now);
    chat.connected();
    feed(chat, welcomed, ...synced);
    const at = (time: number): void => {
      now = time;
    };
    return { chat, at };
  }

  /** A put-back of note 1 whose words go at `AT + TEN_MINUTES`. */
  const putBack = (chat: ChatSession, opId = "op-1", giveUpAt = AT + TenMinutes): Step =>
    chat.restoreNote(opId, store, 1, { text: "the words", topic: "Home" }, { giveUpAt });

  it("keeps the op until its time and then drops it, words and all, saying it was never answered", () => {
    const { chat, at } = clocked();
    expect(sent(putBack(chat))).toEqual([{ type: "note_restore", opId: "op-1", store, note: 1, text: "the words", topic: "Home" }]);
    expect(chat.nextGiveUpAt).toBe(AT + TenMinutes);
    at(AT + TenMinutes - 1);
    expect(chat.timePassed().events).toEqual([]);
    expect(chat.notes.ops.has("op-1")).toBe(true);
    at(AT + TenMinutes);
    const step = chat.timePassed();
    expect(step.events).toEqual([unknown("op-1"), { kind: "notes" }]);
    expect(step.frames).toEqual([]);
    expect(chat.notes.ops.size).toBe(0);
    expect(chat.nextGiveUpAt).toBeUndefined();
    expect(JSON.stringify([...chat.notes.ops])).not.toContain("the words");
    // told once
    expect(chat.timePassed().events).toEqual([]);
  });

  it("lets go of the subjects a put-back and a correction back carry with their words, at their time", () => {
    const { chat, at } = clocked();
    putBack(chat);
    chat.restoreNote("op-2", store, 2, { text: "the words", about: [{ name: "Ana Quintela", kind: "person" }] }, { giveUpAt: AT + TenMinutes });
    chat.editNote("op-3", store, 1, 2, { text: "as it was", about: [{ name: "Rex Quintela", kind: "pet" }] }, { giveUpAt: AT + TenMinutes });
    expect(JSON.stringify([...chat.notes.ops])).toContain("Quintela");
    at(AT + TenMinutes);
    expect(chat.timePassed().events).toEqual([unknown("op-1"), unknown("op-2"), unknown("op-3"), { kind: "notes" }]);
    expect(chat.notes.ops.size).toBe(0);
    expect(JSON.stringify([...chat.notes.ops])).not.toContain("Quintela");
  });

  it("gives it up with no connection open, and never sends it on a later one", () => {
    const { chat, at } = clocked();
    putBack(chat);
    chat.disconnected();
    at(AT + TenMinutes);
    expect(chat.timePassed().events).toEqual([unknown("op-1"), { kind: "notes" }]);
    chat.connected();
    expect(sent(feed(chat, welcomed, ...synced))).toEqual([]);
  });

  it("sends it again on a new connection before its time, and not at or after it", () => {
    const early = clocked();
    putBack(early.chat);
    early.chat.disconnected();
    early.at(AT + TenMinutes - 1);
    early.chat.connected();
    expect(sent(feed(early.chat, welcomed)).map((frame) => frame.type)).toEqual(["note_restore"]);
    const late = clocked();
    putBack(late.chat);
    late.chat.disconnected();
    late.at(AT + TenMinutes);
    const opening = late.chat.connected();
    const step = feed(late.chat, welcomed);
    expect(sent(step)).toEqual([]);
    expect([...opening.events, ...step.events]).toContainEqual(unknown("op-1"));
    expect(late.chat.notes.ops.size).toBe(0);
  });

  it("sends no op whose time came between a connection opening and its welcome", () => {
    const { chat, at } = clocked();
    putBack(chat);
    chat.disconnected();
    at(AT + TenMinutes - 1);
    // the socket opens a millisecond before the op's time, and the welcome comes at it
    expect(chat.connected().events).toEqual([]);
    at(AT + TenMinutes);
    const step = feed(chat, welcomed);
    expect(sent(step).some((frame) => frame.type === "note_restore")).toBe(false);
    expect(step.events).toContainEqual(unknown("op-1"));
    expect(chat.notes.ops.size).toBe(0);
  });

  it("looks at the time as any input ends, so no timer is needed while frames come", () => {
    const { chat, at } = clocked();
    putBack(chat);
    at(AT + TenMinutes);
    expect(feed(chat, idle).events).toContainEqual(unknown("op-1"));
  });

  it("takes an answer that comes before the time as any op's, and tells nothing at the time", () => {
    const { chat, at } = clocked();
    putBack(chat);
    expect(feed(chat, done("op-1")).events).toEqual([{ kind: "note_result", opId: "op-1", outcome: "done", notes: [1] }, { kind: "notes" }]);
    at(AT + TenMinutes);
    expect(chat.timePassed().events).toEqual([]);
  });

  it("takes an answer that comes in the very step its time comes as the answer", () => {
    const { chat, at } = clocked();
    putBack(chat);
    at(AT + TenMinutes);
    expect(feed(chat, done("op-1")).events).toEqual([{ kind: "note_result", opId: "op-1", outcome: "done", notes: [1] }, { kind: "notes" }]);
  });

  it("reports an answer that comes after the time, once, on the connection the op went on, having kept only its id", () => {
    const { chat, at } = clocked();
    putBack(chat);
    at(AT + TenMinutes);
    chat.timePassed();
    expect(feed(chat, done("op-1")).events).toEqual([{ kind: "note_result", opId: "op-1", outcome: "done", notes: [1] }]);
    expect(feed(chat, done("op-1")).events).toEqual([]);
    const refused = clocked();
    putBack(refused.chat);
    refused.at(AT + TenMinutes);
    refused.chat.timePassed();
    expect(feed(refused.chat, { type: "note_result", opId: "op-1", outcome: "refused", code: "gone" }).events).toEqual([
      { kind: "note_result", opId: "op-1", outcome: "refused", code: "gone" },
    ]);
  });

  it("drops an answer for an op given up once its connection closed, or given up while none was open", () => {
    const closed = clocked();
    putBack(closed.chat);
    closed.at(AT + TenMinutes);
    closed.chat.timePassed();
    closed.chat.disconnected();
    closed.chat.connected();
    feed(closed.chat, welcomed, ...synced);
    expect(feed(closed.chat, done("op-1")).events).toEqual([]);
    const away = clocked();
    putBack(away.chat);
    away.chat.disconnected();
    away.at(AT + TenMinutes);
    away.chat.timePassed();
    away.chat.connected();
    feed(away.chat, welcomed, ...synced);
    expect(feed(away.chat, done("op-1")).events).toEqual([]);
  });

  it("neither sends nor keeps an op whose time has already come, or whose time is no time", () => {
    const { chat } = clocked();
    for (const giveUpAt of [AT, AT - 1, Number.NaN, 1.5]) {
      const step = putBack(chat, "op-1", giveUpAt);
      expect(step.frames).toEqual([]);
      expect(step.events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    }
    expect(chat.notes.ops.size).toBe(0);
  });

  it("gives up an op waiting for keys at its time, and each op by its own time", () => {
    const { chat, at } = clocked();
    putBack(chat, "op-1");
    feed(chat, { type: "note_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    expect(chat.notes.ops.get("op-1")?.waiting).toBe("keys");
    putBack(chat, "op-2", AT + 2 * TenMinutes);
    expect(chat.nextGiveUpAt).toBe(AT + TenMinutes);
    at(AT + TenMinutes);
    expect(chat.timePassed().events).toEqual([unknown("op-1"), { kind: "notes" }]);
    expect([...chat.notes.ops.keys()]).toEqual(["op-2"]);
    expect(chat.nextGiveUpAt).toBe(AT + 2 * TenMinutes);
  });

  it("never sends an op waiting for keys once its time has come, when keys come with no timer run", () => {
    // your Sylo wakes: the op that waited for keys would go again, but its time came while nothing woke the session
    const woken = clocked();
    feed(woken.chat, { type: "presence", state: "sleeping", since: AT });
    putBack(woken.chat);
    feed(woken.chat, { type: "note_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    woken.at(AT + TenMinutes);
    const wake = feed(woken.chat, idle);
    expect(sent(wake).some((frame) => frame.type === "note_restore")).toBe(false);
    expect(JSON.stringify(wake.frames)).not.toContain("the words");
    expect(wake.events).toContainEqual(unknown("op-1"));
    expect(woken.chat.notes.ops.size).toBe(0);
    // before its time it goes again, as any op that waited for keys does
    const early = clocked();
    feed(early.chat, { type: "presence", state: "sleeping", since: AT });
    putBack(early.chat);
    feed(early.chat, { type: "note_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    early.at(AT + TenMinutes - 1);
    expect(sent(feed(early.chat, idle)).map((frame) => frame.type)).toEqual(["note_restore"]);
    // and the same when it is this device's own session that brings the keys
    let now = AT;
    const signing = new ChatSession({ afterSeq: 0, signer, now: () => now, newId: () => "msg-1" });
    signing.connected();
    feed(signing, { ...welcomed, activationKey: "key-1" }, ...synced);
    putBack(signing);
    feed(signing, { type: "note_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    now = AT + TenMinutes;
    const rekeyed = feed(signing, { type: "rekey", activationKey: "key-1" });
    expect(sent(rekeyed).some((frame) => frame.type === "session")).toBe(true);
    expect(sent(rekeyed).some((frame) => frame.type === "note_restore")).toBe(false);
    expect(rekeyed.events).toContainEqual(unknown("op-1"));
  });

  it("sets a time on a correction as on a put-back, and leaves an op without one to its twelve hours", () => {
    const { chat, at } = clocked();
    chat.editNote("op-1", store, 1, 2, { text: "as it was" }, { giveUpAt: AT + TenMinutes });
    chat.addNote("op-2", "kept");
    chat.removeNotes("op-3", store, { notes: [{ note: 1, version: 2 }] });
    expect(chat.nextGiveUpAt).toBe(AT + TenMinutes);
    at(AT + TenMinutes);
    expect(chat.timePassed().events).toEqual([unknown("op-1"), { kind: "notes" }]);
    at(AT + NOTE_OP_GIVE_UP_MS - 1);
    expect(chat.timePassed().events).toEqual([]);
    expect([...chat.notes.ops.keys()]).toEqual(["op-2", "op-3"]);
  });

  it("gives up nothing else's ops: a setting's change has no such time", () => {
    const { chat, at } = clocked();
    feed(chat, { type: "keeping", version: 0, remember: true, say: true, leaveOut: [], store });
    chat.setKeeping("set-1", { remember: false, say: true, leaveOut: [] }, 0, store);
    at(AT + TenMinutes);
    expect(chat.timePassed().events).toEqual([]);
    expect(chat.keeping.ops.has("set-1")).toBe(true);
  });
});

describe("what a removal for good took", () => {
  const welcomed = welcomeAtMinor(TURN_NAMES_MINOR);

  it("is passed on with its store, list or no list, and never for another change", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomed, idle, { type: "notes", store: "store-a", count: 3, changed: 6 }, pong);
    expect(chat.notes.status).toBe("idle");
    const through = feed(chat, { type: "notes", store: "store-a", count: 1, changed: 7, after: 6, removed: { through: 41 } });
    expect(through.events).toEqual([{ kind: "notes", removed: { through: 41 }, store: "store-a" }]);
    expect(through.frames).toEqual([]);
    const batch = feed(chat, { type: "notes", store: "store-a", count: 0, changed: 8, after: 7, removed: { batch: "import-1" } });
    expect(batch.events).toEqual([{ kind: "notes", removed: { batch: "import-1" }, store: "store-a" }]);
    expect(feed(chat, { type: "notes", store: "store-a", count: 1, changed: 9, after: 8 }).events).toEqual([{ kind: "notes" }]);
  });

  it("is passed on from a Sylo of the minor that brought notes too: the frame is as old as they are", () => {
    const chat = session();
    chat.connected();
    feed(chat, { type: "welcome", minor: 7, latestSeq: 0 }, idle, { type: "notes", store: "store-a", count: 3, changed: 6 }, pong);
    const step = feed(chat, { type: "notes", store: "store-a", count: 0, changed: 7, after: 6, removed: { through: 3 } });
    expect(step.events).toEqual([{ kind: "notes", removed: { through: 3 }, store: "store-a" }]);
  });

  it("still drops what it took from a list that is held, and names the new store when the removal came under one", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomed, idle, { type: "notes", store: "store-a", count: 2, changed: 6 }, pong);
    chat.listNotes();
    feed(chat, {
      type: "notes_page",
      requestId: "msg-1",
      notes: [
        { note: 5, version: 1, at: AT, by: "sylo", text: "five" },
        { note: 3, version: 1, at: AT, by: "import", text: "three", from: "paste", batch: "import-1" },
      ],
      more: false,
      store: "store-a",
    });
    feed(chat, { type: "notes", store: "store-a", count: 1, changed: 7, after: 6, removed: { batch: "import-1" } });
    expect(chat.notes.notes.map((note) => note.note)).toEqual([5]);
    const other = feed(chat, { type: "notes", store: "store-b", count: 0, changed: 3, after: 2, removed: { through: 9 } });
    expect(other.events.at(-1)).toEqual({ kind: "notes", removed: { through: 9 }, store: "store-b" });
  });
});

describe("the setting's marker", () => {
  const welcomed = (minor = TURN_NAMES_MINOR): ServerFrame => welcomeAtMinor(minor);
  const off = { remember: false, say: true, leaveOut: ["health"] };
  const kept = (version: number, store?: string): ServerFrame => ({
    type: "keeping",
    version,
    remember: true,
    say: true,
    leaveOut: [],
    ...(version === 0 ? {} : { at: AT + version }),
    ...(store === undefined ? {} : { store }),
  });
  const stale = (opId: string): ChatEvent => ({ kind: "keeping_result", opId, outcome: "refused", code: "stale" });
  const typesOf = (step: Step): string[] => sent(step).map((frame) => ("opId" in frame ? frame.opId : frame.type));

  /** A session whose connection of `minor` read the setting at version 2: under `store-a`, or under no marker from an older Sylo. */
  function ready(minor = TURN_NAMES_MINOR): ChatSession {
    const chat = session();
    chat.connected();
    feed(chat, welcomed(minor), idle, kept(2, minor >= TURN_NAMES_MINOR ? "store-a" : undefined), pong);
    return chat;
  }

  it("holds the marker with the version, of a setting it can read and of one it can't", () => {
    const chat = ready();
    expect(chat.keeping).toMatchObject({ state: "set", version: 2, store: "store-a" });
    feed(chat, { type: "keeping", version: 4, unavailable: true, store: "store-b" });
    expect(chat.keeping).toEqual({ state: "unavailable", version: 4, store: "store-b", ops: new Map() });
    feed(chat, kept(1));
    expect(chat.keeping.store).toBeUndefined();
  });

  it("names in a change the marker the caller drew the setting under", () => {
    const chat = ready();
    expect(sent(chat.setKeeping("op-1", off, 2, "store-a"))).toEqual([{ type: "keeping_set", opId: "op-1", keeping: off, version: 2, store: "store-a" }]);
    expect(chat.keeping.ops.get("op-1")).toEqual({ setting: off, version: 2, waiting: "result" });
  });

  it("sends no change drawn under another marker than the one it holds, or under none, and says stale", () => {
    const chat = ready();
    for (const drawn of ["store-b", undefined]) {
      const step = chat.setKeeping("op-1", off, 2, drawn);
      expect(step.frames).toEqual([]);
      expect(step.events).toEqual([stale("op-1")]);
    }
    expect(chat.keeping.ops.size).toBe(0);
    // before any setting was read on this connection there is no marker to draw under
    const waiting = session();
    waiting.connected();
    feed(waiting, welcomed(), idle, pong);
    expect(waiting.setKeeping("op-1", off, 0, "store-a").events).toEqual([stale("op-1")]);
  });

  it("drops a change it keeps when the setting comes under another marker, says stale, and never sends it again", () => {
    const chat = ready();
    chat.setKeeping("op-1", off, 2, "store-a");
    const step = feed(chat, kept(2, "store-b"));
    expect(step.events).toEqual([stale("op-1"), { kind: "keeping" }]);
    expect(chat.keeping.ops.size).toBe(0);
    expect(feed(chat, { type: "keeping_result", opId: "op-1", outcome: "refused", code: "stale" }).events).toEqual([]);
    chat.disconnected();
    chat.connected();
    expect(typesOf(feed(chat, welcomed()))).toEqual([]);
  });

  it("keeps a change while the setting comes again under the same marker, at any version", () => {
    const chat = ready();
    chat.setKeeping("op-1", off, 2, "store-a");
    expect(feed(chat, kept(3, "store-a")).events).toEqual([{ kind: "keeping" }]);
    expect(chat.keeping.ops.has("op-1")).toBe(true);
    expect(feed(chat, { type: "keeping_result", opId: "op-1", outcome: "refused", code: "changed" }).events).toEqual([
      { kind: "keeping_result", opId: "op-1", outcome: "refused", code: "changed" },
      { kind: "keeping" },
    ]);
  });

  it("sends a kept change again after a welcome with its marker, and drops it when the sync names another", () => {
    const chat = ready();
    chat.setKeeping("op-1", off, 2, "store-a");
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcomed()))).toContainEqual({ type: "keeping_set", opId: "op-1", keeping: off, version: 2, store: "store-a" });
    expect(feed(chat, idle, kept(2, "store-b"), pong).events).toContainEqual(stale("op-1"));
    expect(chat.keeping.ops.size).toBe(0);
  });

  it("reports your Sylo's own stale as it came", () => {
    const chat = ready();
    chat.setKeeping("op-1", off, 2, "store-a");
    expect(feed(chat, { type: "keeping_result", opId: "op-1", outcome: "refused", code: "stale" }).events).toEqual([stale("op-1"), { kind: "keeping" }]);
  });

  it("names no marker to a Sylo that marks none, whatever the caller passes, and drops no change there", () => {
    const chat = ready(TURN_NAMES_MINOR - 1);
    // a Sylo one minor behind: it says its highest minor and shows its record, as that minor does, and marks nothing
    expect(TURN_NAMES_MINOR - 1).toBeGreaterThanOrEqual(DIAGNOSTICS_MINOR);
    expect(chat.serverMinor).toBe(TURN_NAMES_MINOR - 1);
    expect(chat.takesDiagnostics).toBe(true);
    expect(chat.keeping.store).toBeUndefined();
    expect(sent(chat.setKeeping("op-1", off, 2))).toEqual([{ type: "keeping_set", opId: "op-1", keeping: off, version: 2 }]);
    expect(sent(chat.setKeeping("op-2", off, 2, "store-a"))).toEqual([{ type: "keeping_set", opId: "op-2", keeping: off, version: 2 }]);
    expect(feed(chat, kept(3)).events).toEqual([{ kind: "keeping" }]);
    expect([...chat.keeping.ops.keys()]).toEqual(["op-1", "op-2"]);
  });

  it("sends a change kept with a marker to an older Sylo without it, when the next connection is one", () => {
    const chat = ready();
    chat.setKeeping("op-1", off, 2, "store-a");
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcomed(TURN_NAMES_MINOR - 1)))).toContainEqual({ type: "keeping_set", opId: "op-1", keeping: off, version: 2 });
    expect(chat.keeping.ops.has("op-1")).toBe(true);
  });

  it("gives up a change kept under no marker when the next Sylo marks the setting: it can't be sent there", () => {
    const chat = ready(TURN_NAMES_MINOR - 1);
    chat.setKeeping("op-1", off, 2);
    chat.disconnected();
    chat.connected();
    const step = feed(chat, welcomed());
    expect(typesOf(step)).toEqual([]);
    expect(step.events).toContainEqual({ kind: "keeping_result", opId: "op-1", outcome: "unknown" });
    expect(chat.keeping.ops.size).toBe(0);
  });
});

// Rules 179 to 185: a note's subjects through the shared side, on a connection of the minor that added them and on an older one.
describe("a note's subjects", () => {
  const ana: NoteSubject = { name: "Ana", kind: "person" };
  const lisbon: NoteSubject = { name: "Lisbon", kind: "place" };
  const welcomeOf = (minor: number): ServerFrame => welcomeAtMinor(minor);
  const notes: ServerFrame = { type: "notes", store: "store-a", count: 1, changed: 100 };

  function at(minor: number, chat: ChatSession = session()): ChatSession {
    chat.connected();
    feed(chat, welcomeOf(minor), idle, notes, pong);
    return chat;
  }

  it("speaks the minor that added subjects, and says whether this connection takes them", () => {
    // A later minor speaks it too: the autonomy level's (rule 222) is the session's now.
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(NOTE_SUBJECTS_MINOR);
    const chat = session();
    expect(chat.takesSubjects).toBe(false);
    expect(at(NOTE_SUBJECTS_MINOR, chat).takesSubjects).toBe(true);
    chat.disconnected();
    expect(chat.takesSubjects).toBe(false);
    expect(at(NOTE_SUBJECTS_MINOR - 1).takesSubjects).toBe(false);
    expect(at(6).takesSubjects).toBe(false);
  });

  it("sends an op's subjects as given, name and kind alone, and an empty correction to take them away", () => {
    const chat = at(NOTE_SUBJECTS_MINOR);
    const extra = { ...ana, notes: 3 } as NoteSubject;
    expect(sent(chat.addNote("op-1", "Ana moved to Lisbon", "Moves", {}, [extra, lisbon]))).toEqual([
      { type: "note_add", opId: "op-1", text: "Ana moved to Lisbon", topic: "Moves", about: [ana, lisbon] },
    ]);
    expect(sent(chat.editNote("op-2", "store-a", 4, 2, { about: [lisbon] }))).toEqual([
      { type: "note_edit", opId: "op-2", store: "store-a", note: 4, version: 2, about: [lisbon] },
    ]);
    expect(sent(chat.editNote("op-3", "store-a", 4, 3, { about: [] }))).toEqual([
      { type: "note_edit", opId: "op-3", store: "store-a", note: 4, version: 3, about: [] },
    ]);
    expect(sent(chat.restoreNote("op-4", "store-a", 4, { text: "Ana moved", about: [ana] }))).toEqual([
      { type: "note_restore", opId: "op-4", store: "store-a", note: 4, text: "Ana moved", about: [ana] },
    ]);
    // none given is none sent: an add or a put-back about nothing, and a correction that leaves the subjects as they are
    expect(sent(chat.addNote("op-5", "x", undefined, {}, []))).toEqual([{ type: "note_add", opId: "op-5", text: "x" }]);
    expect(sent(chat.restoreNote("op-6", "store-a", 5, { text: "x", about: [] }))).toEqual([
      { type: "note_restore", opId: "op-6", store: "store-a", note: 5, text: "x" },
    ]);
    expect(sent(chat.editNote("op-7", "store-a", 4, 4, { text: "y" }))).toEqual([
      { type: "note_edit", opId: "op-7", store: "store-a", note: 4, version: 4, text: "y" },
    ]);
    // each waits for its answer with what it carries, as any op does
    expect(chat.notes.ops.get("op-1")?.frame).toMatchObject({ about: [ana, lisbon] });
  });

  it("sends no op whose subjects the frame can't carry", () => {
    const chat = at(NOTE_SUBJECTS_MINOR);
    const four = [ana, lisbon, { name: "Porto", kind: "place" }, { name: "Rui", kind: "person" }] as NoteSubject[];
    const bad: NoteSubject[][] = [
      four,
      [{ name: "Ana\nSilva", kind: "person" }],
      [{ name: "x".repeat(49), kind: "person" }],
      [{ name: "Ana", kind: "friend" as "person" }],
    ];
    for (const about of bad) {
      const step = chat.addNote("op-1", "x", undefined, {}, about);
      expect(step.frames).toEqual([]);
      expect(step.events).toContainEqual({ kind: "not_sent", problem: "malformed" });
      expect(chat.editNote("op-2", "store-a", 1, 1, { about }).frames).toEqual([]);
      expect(chat.restoreNote("op-3", "store-a", 1, { text: "x", about }).frames).toEqual([]);
    }
    expect(chat.notes.ops.size).toBe(0);
  });

  it("sends ops without their subjects to an older Sylo, and no correction of subjects alone", () => {
    const chat = at(NOTE_SUBJECTS_MINOR - 1);
    expect(sent(chat.addNote("op-1", "Ana moved", undefined, {}, [ana]))).toEqual([{ type: "note_add", opId: "op-1", text: "Ana moved" }]);
    expect(sent(chat.restoreNote("op-2", "store-a", 4, { text: "Ana moved", topic: "Moves", about: [ana] }))).toEqual([
      { type: "note_restore", opId: "op-2", store: "store-a", note: 4, text: "Ana moved", topic: "Moves" },
    ]);
    expect(sent(chat.editNote("op-3", "store-a", 4, 2, { text: "Ana", about: [ana] }))).toEqual([
      { type: "note_edit", opId: "op-3", store: "store-a", note: 4, version: 2, text: "Ana" },
    ]);
    for (const about of [[ana], []]) {
      const alone = chat.editNote("op-4", "store-a", 4, 2, { about });
      expect(alone.frames).toEqual([]);
      expect(alone.events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    }
    expect([...chat.notes.ops.keys()]).toEqual(["op-1", "op-2", "op-3"]);
  });

  it("sends a kept op again as the next connection takes it: with its subjects to a Sylo that takes them, without to one that doesn't", () => {
    const chat = at(NOTE_SUBJECTS_MINOR);
    chat.addNote("op-1", "Ana moved", undefined, {}, [ana]);
    chat.editNote("op-2", "store-a", 4, 2, { about: [lisbon] });
    chat.disconnected();
    chat.connected();
    // an older Sylo: the add goes without them; the correction of subjects alone has nothing to send, and is given up as never answered
    const older = feed(chat, welcomeOf(NOTE_SUBJECTS_MINOR - 1));
    expect(sent(older)).toEqual([{ type: "note_add", opId: "op-1", text: "Ana moved" }]);
    expect(older.events).toContainEqual({ kind: "note_result", opId: "op-2", outcome: "unknown" });
    expect([...chat.notes.ops.keys()]).toEqual(["op-1"]);
    feed(chat, idle, notes, pong);
    chat.disconnected();
    chat.connected();
    // the op itself kept its subjects: a newer Sylo gets them again
    expect(sent(feed(chat, welcomeOf(NOTE_SUBJECTS_MINOR)))).toEqual([{ type: "note_add", opId: "op-1", text: "Ana moved", about: [ana] }]);
  });

  it("sends an op answered no_keys again as this connection takes it, once keys come", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeOf(NOTE_SUBJECTS_MINOR - 1), { type: "presence", state: "sleeping", since: AT }, notes, pong);
    chat.addNote("op-1", "Ana moved", undefined, {}, [ana]);
    feed(chat, { type: "note_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    const awake = feed(chat, { type: "presence", state: "idle", since: AT + 1 });
    expect(sent(awake).filter((frame) => frame.type === "note_add")).toEqual([{ type: "note_add", opId: "op-1", text: "Ana moved" }]);
  });

  it("holds the subjects your Sylo says a note has, as kept, and drops them when it says none", () => {
    const chat = at(NOTE_SUBJECTS_MINOR);
    chat.listNotes();
    feed(chat, {
      type: "notes_page",
      requestId: "msg-1",
      notes: [{ note: 4, version: 1, at: AT, by: "sylo", text: "Ana moved", about: [ana] }],
      more: false,
      store: "store-a",
    });
    expect(chat.notes.notes[0]?.about).toEqual([ana]);
    // the device asked for "ana" as a place: your Sylo kept it as it holds it, and the note says so
    chat.editNote("op-1", "store-a", 4, 1, { about: [{ name: "ana", kind: "place" }, lisbon] });
    const told: NoteFrame = { type: "note", note: 4, version: 2, at: AT, by: "sylo", text: "Ana moved", about: [ana, lisbon], cause: "device" };
    const step = feed(chat, told);
    expect(step.events).toContainEqual({ kind: "note", note: told, store: "store-a" });
    expect(chat.notes.notes[0]?.about).toEqual([ana, lisbon]);
    const { about: _, ...bare } = told;
    feed(chat, { ...bare, version: 3 });
    expect(chat.notes.notes[0]).not.toHaveProperty("about");
  });
});

describe("filing an import", () => {
  const welcomeOf = (minor: number): ServerFrame => welcomeAtMinor(minor);
  const notes: ServerFrame = { type: "notes", store: "store-a", count: 3, changed: 100 };

  function at(minor: number, chat: ChatSession = session()): ChatSession {
    chat.connected();
    feed(chat, welcomeOf(minor), idle, notes, pong);
    return chat;
  }

  it("files on a connection of the minor that added it, and tells what it came to once", () => {
    const chat = at(LABELS_MINOR);
    expect(chat.takesLabels).toBe(true);
    expect(sent(chat.labelNotes("op-1", "store-a", "import-1"))).toEqual([{ type: "notes_label", opId: "op-1", store: "store-a", batch: "import-1" }]);
    expect([...chat.notes.ops.keys()]).toEqual(["op-1"]);
    const result: ServerFrame = { type: "note_result", opId: "op-1", outcome: "done", count: 9, subjects: 4, inUse: 12, missed: 0 };
    expect(feed(chat, result).events).toContainEqual({ kind: "note_result", opId: "op-1", outcome: "done", count: 9, subjects: 4, inUse: 12, missed: 0 });
    expect(chat.notes.ops.size).toBe(0);
    expect(feed(chat, result).events.filter((event) => event.kind === "note_result")).toEqual([]);
  });

  it("sends nothing to an older Sylo, and never under a marker it no longer holds", () => {
    const older = at(LABELS_MINOR - 1);
    expect(older.takesLabels).toBe(false);
    expect(older.takesNotes).toBe(true);
    const step = older.labelNotes("op-1", "store-a", "import-1");
    expect(sent(step)).toEqual([]);
    expect(step.events).toContainEqual({ kind: "not_sent", problem: "malformed" });
    expect(older.notes.ops.size).toBe(0);
    const chat = at(LABELS_MINOR);
    const stale = chat.labelNotes("op-2", "store-b", "import-1");
    expect(sent(stale)).toEqual([]);
    expect(stale.events).toContainEqual({ kind: "note_result", opId: "op-2", outcome: "refused", code: "stale" });
  });

  it("sends a filing on its way again after a welcome of the same minor, and gives it up to an older Sylo", () => {
    const chat = at(LABELS_MINOR);
    chat.labelNotes("op-1", "store-a", "import-1");
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcomeOf(LABELS_MINOR)))).toContainEqual({ type: "notes_label", opId: "op-1", store: "store-a", batch: "import-1" });
    chat.disconnected();
    chat.connected();
    const older = feed(chat, welcomeOf(LABELS_MINOR - 1));
    expect(sent(older).filter((frame) => frame.type === "notes_label")).toEqual([]);
    expect(older.events).toContainEqual({ kind: "note_result", opId: "op-1", outcome: "unknown" });
  });
});

describe("the autonomy level and the confirm asked (rules 222 to 233)", () => {
  const level = (frame: Partial<Extract<ServerFrame, { type: "autonomy" }>> = {}): ServerFrame => ({
    type: "autonomy",
    version: 0,
    level: "proactive",
    acts: "proactive",
    store: "store-a",
    ...frame,
  });
  const asked: Extract<ServerFrame, { type: "confirm_card" }> = {
    type: "confirm_card",
    cardId: "card-1",
    state: "open",
    what: "command",
    command: "note add",
    flags: { text: "Dentist on Friday" },
    expires: AT + 180_000,
  };

  /** A connection of `minor` whose sync held `synced`. */
  function at(minor: number, synced: readonly ServerFrame[] = [level()], chat: ChatSession = session()): ChatSession {
    chat.connected();
    feed(chat, welcomeAtMinor(minor), idle, ...synced, pong);
    return chat;
  }

  it("speaks the minor that added them, and says whether this connection takes the level", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(AUTONOMY_MINOR);
    const chat = session();
    expect(chat.autonomy).toMatchObject({ state: "offline" });
    expect(at(AUTONOMY_MINOR, [], chat).takesAutonomy).toBe(true);
    chat.disconnected();
    expect(chat.takesAutonomy).toBe(false);
    expect(at(AUTONOMY_MINOR - 1, []).takesAutonomy).toBe(false);
  });

  it("shows nothing as the level before one is read, after the connection is lost, or on an older Sylo, where it isn't available", () => {
    expect(at(AUTONOMY_MINOR, []).autonomy).toMatchObject({ state: "waiting" });
    const older = at(AUTONOMY_MINOR - 1, []);
    expect(older.autonomy).toMatchObject({ state: "unsupported" });
    expect(older.autonomy.level).toBeUndefined();
    const chat = at(AUTONOMY_MINOR);
    expect(chat.autonomy).toMatchObject({ state: "set", level: "proactive", acts: "proactive", version: 0, store: "store-a" });
    chat.disconnected();
    expect(chat.autonomy).toMatchObject({ state: "offline" });
    expect(chat.autonomy.level).toBeUndefined();
  });

  it("holds the latest autonomy as the level, whatever its version, and shows what it acts at beside what was chosen", () => {
    const chat = at(AUTONOMY_MINOR);
    feed(chat, level({ version: 3, level: "transcendence", acts: "proactive", at: AT }));
    expect(chat.autonomy).toMatchObject({ state: "set", level: "transcendence", acts: "proactive", version: 3, at: AT });
    feed(chat, level({ version: 1, level: "conservative", acts: "conservative", at: AT }));
    expect(chat.autonomy).toMatchObject({ level: "conservative", version: 1 });
    // A level your Sylo can't read is never shown as a level: only that it acts as conservative.
    feed(chat, { type: "autonomy", version: 4, unavailable: true, acts: "conservative", store: "store-a" });
    expect(chat.autonomy).toMatchObject({ state: "unavailable", version: 4, acts: "conservative" });
    expect(chat.autonomy.level).toBeUndefined();
  });

  it("sets the level from the version and the marker drawn, keeps it until answered, and sends it again after the next welcome", () => {
    const chat = at(AUTONOMY_MINOR);
    expect(sent(chat.setAutonomy("op-1", "conservative", 0, "store-a"))).toEqual([
      { type: "autonomy_set", opId: "op-1", level: "conservative", version: 0, store: "store-a" },
    ]);
    expect(chat.autonomy.ops.get("op-1")).toEqual({ level: "conservative", version: 0, waiting: "result" });
    chat.disconnected();
    chat.connected();
    expect(sent(feed(chat, welcomeAtMinor(AUTONOMY_MINOR)))).toContainEqual({
      type: "autonomy_set",
      opId: "op-1",
      level: "conservative",
      version: 0,
      store: "store-a",
    });
    const answered = feed(chat, idle, level({ version: 1, level: "conservative", acts: "conservative", at: AT }), pong, {
      type: "autonomy_result",
      opId: "op-1",
      outcome: "done",
    });
    expect(answered.events).toContainEqual({ kind: "autonomy_result", opId: "op-1", outcome: "done" });
    expect(chat.autonomy.ops.size).toBe(0);
  });

  it("sends no change drawn under another marker, nor one with no connection that takes it, and says why", () => {
    const chat = at(AUTONOMY_MINOR);
    const stale = chat.setAutonomy("op-1", "conservative", 0, "store-b");
    expect(sent(stale)).toEqual([]);
    expect(stale.events).toContainEqual({ kind: "autonomy_result", opId: "op-1", outcome: "refused", code: "stale" });
    const older = at(AUTONOMY_MINOR - 1, []);
    const offline = older.setAutonomy("op-2", "conservative", 0, "store-a");
    expect(sent(offline)).toEqual([]);
    expect(offline.events).toContainEqual({ kind: "autonomy_result", opId: "op-2", outcome: "offline" });
  });

  it("drops a change it keeps when the marker changes, as stale; and gives one up on an older Sylo, never sending it there", () => {
    const chat = at(AUTONOMY_MINOR);
    chat.setAutonomy("op-1", "conservative", 0, "store-a");
    const moved = feed(chat, level({ store: "store-b" }));
    expect(moved.events).toContainEqual({ kind: "autonomy_result", opId: "op-1", outcome: "refused", code: "stale" });
    chat.setAutonomy("op-2", "conservative", 0, "store-b");
    chat.disconnected();
    chat.connected();
    const older = feed(chat, welcomeAtMinor(AUTONOMY_MINOR - 1));
    expect(sent(older).some((frame) => frame.type === "autonomy_set")).toBe(false);
    expect(older.events).toContainEqual({ kind: "autonomy_result", opId: "op-2", outcome: "unknown" });
  });

  it("keeps a change answered no_keys and sends it again once keys may have come", () => {
    const chat = at(AUTONOMY_MINOR);
    chat.setAutonomy("op-1", "conservative", 0, "store-a");
    feed(chat, { type: "autonomy_result", opId: "op-1", outcome: "refused", code: "no_keys" });
    expect(chat.autonomy.ops.get("op-1")?.waiting).toBe("keys");
    const woke = feed(chat, { type: "presence", state: "sleeping", since: AT }, { type: "presence", state: "idle", since: AT });
    expect(sent(woke)).toContainEqual({ type: "autonomy_set", opId: "op-1", level: "conservative", version: 0, store: "store-a" });
  });

  it("holds a confirm asked as it opened, sends the person's yes or no, and lets it go when it settles", () => {
    const chat = at(AUTONOMY_MINOR);
    expect(feed(chat, asked).events).toContainEqual({ kind: "confirm_card", card: asked });
    expect(chat.confirmCards.get("card-1")).toEqual(asked);
    expect(sent(chat.confirm("card-1", true))).toEqual([{ type: "confirm_answer", cardId: "card-1", yes: true }]);
    expect(chat.confirmAnswering.get("card-1")).toBe(true);
    feed(chat, { ...asked, state: "confirmed" });
    expect(chat.confirmCards.size).toBe(0);
    expect(chat.confirmAnswering.size).toBe(0);
  });

  it("answers no asked it doesn't hold", () => {
    const chat = at(AUTONOMY_MINOR);
    const step = chat.confirm("card-9", true);
    expect(sent(step)).toEqual([]);
    expect(step.events).toContainEqual({ kind: "not_sent", problem: "no_card" });
  });

  it("never shows a asked that comes again changed in its place, sends no yes under it, drops a yes on its way, and still sends a no", () => {
    const chat = at(AUTONOMY_MINOR);
    feed(chat, asked);
    chat.confirm("card-1", true);
    feed(chat, { ...asked, flags: { text: "Something else" } });
    expect(chat.confirmCards.get("card-1")).toEqual(asked);
    expect(chat.changedConfirmCards.has("card-1")).toBe(true);
    expect(chat.confirmAnswering.size).toBe(0);
    const yes = chat.confirm("card-1", true);
    expect(sent(yes)).toEqual([]);
    expect(yes.events).toContainEqual({ kind: "not_sent", problem: "card_changed" });
    expect(sent(chat.confirm("card-1", false))).toEqual([{ type: "confirm_answer", cardId: "card-1", yes: false }]);
    // The same asked again changes nothing.
    expect(feed(chat, asked).events).toEqual([]);
  });

  it("sends an answer again after a sync that still shows its asked, and lets a asked go that a sync no longer shows", () => {
    const chat = at(AUTONOMY_MINOR, [level(), asked]);
    chat.confirm("card-1", false);
    chat.disconnected();
    chat.connected();
    const again = feed(chat, welcomeAtMinor(AUTONOMY_MINOR), idle, level(), asked, pong);
    expect(sent(again)).toContainEqual({ type: "confirm_answer", cardId: "card-1", yes: false });
    chat.disconnected();
    chat.connected();
    feed(chat, welcomeAtMinor(AUTONOMY_MINOR), idle, level(), pong);
    expect(chat.confirmCards.size).toBe(0);
    expect(chat.confirmAnswering.size).toBe(0);
  });
});

describe("the sticker book", () => {
  const book: StickersFrame = {
    type: "stickers",
    earned: [{ id: "hello-connected", at: AT, seen: false, species: "hedgehog" }],
    offered: ["hello-connected", "hello-kept-words"],
    introduced: false,
  };
  const zoned = (zone: string | undefined) => {
    let next = 0;
    return new ChatSession({
      afterSeq: 0,
      newId: () => {
        next += 1;
        return `msg-${next}`;
      },
      zone: () => zone,
    });
  };
  const openAt = (chat: ChatSession, minor: number, ...sync: ServerFrame[]): Step => {
    const hello = chat.connected();
    const rest = feed(chat, welcomeAtMinor(minor), idle, ...sync, pong);
    return { ...rest, frames: [...hello.frames, ...rest.frames] };
  };

  it("speaks the minor that brought the book, or a newer one", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(STICKERS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(STICKERS_MINOR);
  });

  it("reads nothing from a companion's first welcome, which says nothing of the transcript", () => {
    const chat = session();
    chat.connected();
    const challenged = {
      type: "welcome",
      minor: COMPANION_MINOR,
      activationKey: "a".repeat(32),
      serverMinor: COMPANION_MINOR,
      challenge: "c".repeat(43),
    } as const;
    expect(chat.received(encodeServerFrame(challenged)).events).toEqual([]);
  });

  it("holds the book the sync says, in place of any before, and lets it go with the connection", () => {
    const chat = session();
    const step = openAt(chat, STICKERS_MINOR, book);
    expect(kinds(step)).toContain("stickers");
    expect(chat.stickers).toEqual(book);
    expect(chat.takesStickers).toBe(true);
    const seen = { ...book, earned: [{ ...book.earned[0], seen: true }], introduced: true } as StickersFrame;
    feed(chat, seen);
    expect(chat.stickers).toEqual(seen);
    expect(kinds(chat.disconnected())).toContain("stickers");
    expect(chat.stickers).toBeUndefined();
    expect(chat.takesStickers).toBe(false);
  });

  it("keeps an earned id its catalog doesn't know", () => {
    const chat = session();
    const newer = { ...book, earned: [{ id: "future-sticker", at: AT, seen: false }] };
    openAt(chat, STICKERS_MINOR, newer);
    expect(chat.stickers?.earned.map((sticker) => sticker.id)).toEqual(["future-sticker"]);
  });

  it("sends stickers_seen and a claim on a connection that takes them, and tells their answers", () => {
    const chat = session();
    openAt(chat, STICKERS_MINOR, book);
    expect(sent(chat.markStickersSeen("op-1", ["hello-connected"], true))).toEqual([
      { type: "stickers_seen", opId: "op-1", ids: ["hello-connected"], introduced: true },
    ]);
    expect(sent(chat.claimSticker("op-2", "hello-kept-words"))).toEqual([{ type: "sticker_claim", opId: "op-2", id: "hello-kept-words" }]);
    const answered = feed(
      chat,
      { type: "sticker_result", opId: "op-1", outcome: "done" },
      { type: "sticker_result", opId: "op-2", outcome: "refused", code: "busy" },
      // One it didn't send, and one answered already, are dropped.
      { type: "sticker_result", opId: "op-3", outcome: "done" },
      { type: "sticker_result", opId: "op-1", outcome: "done" },
    );
    expect(answered.events).toEqual([
      { kind: "sticker_result", opId: "op-1", outcome: "done" },
      { kind: "sticker_result", opId: "op-2", outcome: "refused", code: "busy" },
    ]);
  });

  it("sends neither op offline, nor to a Sylo older than the book, nor with ids it can't carry", () => {
    const chat = session();
    expect(chat.markStickersSeen("op-1", ["hello-connected"]).events).toEqual([{ kind: "sticker_result", opId: "op-1", outcome: "offline" }]);
    openAt(chat, STICKERS_MINOR - 1);
    const older = chat.claimSticker("op-2", "hello-kept-words");
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "sticker_result", opId: "op-2", outcome: "unsupported" }]);
    expect(chat.stickers).toBeUndefined();
    const fifty = Array.from({ length: 51 }, (_, index) => `x-${index}`);
    for (const ids of [[], fifty, ["day-sent", "day-sent"], ["Day Sent"]]) {
      expect(chat.markStickersSeen("op-3", ids).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    }
    expect(chat.claimSticker("op-4", "Day Sent").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(chat.claimSticker("op 5", "day-sent").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });

  it("tells an op on its way as offline when its connection closes, so it may be sent again", () => {
    const chat = session();
    openAt(chat, STICKERS_MINOR, book);
    chat.markStickersSeen("op-1", ["hello-connected"]);
    expect(chat.disconnected().events).toContainEqual({ kind: "sticker_result", opId: "op-1", outcome: "offline" });
  });

  it("says the zone in hello on a first connection, and not to a Sylo whose latest welcome said it speaks less than the book's minor", () => {
    const chat = zoned("Europe/London");
    expect(sent(chat.connected())[0]).toEqual({ type: "hello", minor: SESSION_MINOR, afterSeq: 0, zone: "Europe/London", caps: HELLO_CAPS });
    feed(chat, welcomeAtMinor(STICKERS_MINOR), idle, pong);
    chat.disconnected();
    expect(sent(chat.connected())[0]).toEqual({ type: "hello", minor: SESSION_MINOR, afterSeq: 0, zone: "Europe/London" });
    // A Sylo older than the book: the next hello carries none.
    feed(chat, welcomeAtMinor(STICKERS_MINOR - 1), idle, pong);
    chat.disconnected();
    expect(sent(chat.connected())[0]).toEqual({ type: "hello", minor: SESSION_MINOR, afterSeq: 0 });
  });

  it("drops the zone from the hello after one was refused, until a welcome names the book's minor again", () => {
    const chat = zoned("America/Toronto");
    openAt(chat, STICKERS_MINOR);
    chat.disconnected();
    expect(sent(chat.connected())[0]).toMatchObject({ zone: "America/Toronto" });
    feed(chat, { type: "error", code: "invalid_frame", version: "1.18" });
    chat.disconnected();
    const again = sent(chat.connected());
    expect(again[0]).toEqual({ type: "hello", minor: SESSION_MINOR, afterSeq: 0 });
    feed(chat, welcomeAtMinor(STICKERS_MINOR), idle, pong);
    chat.disconnected();
    expect(sent(chat.connected())[0]).toMatchObject({ zone: "America/Toronto" });
  });

  it("leaves out a zone it can't carry, and one it doesn't have", () => {
    for (const zone of [undefined, "", "Z".repeat(65)]) {
      const chat = zoned(zone);
      openAt(chat, STICKERS_MINOR);
      chat.disconnected();
      expect(sent(chat.connected())[0]).toEqual({ type: "hello", minor: SESSION_MINOR, afterSeq: 0 });
    }
  });
});

describe("the reminders", () => {
  const list: RemindersFrame = {
    type: "reminders",
    reminders: [{ id: "m-aaaaaaaaaa", at: AT + 60_000, zone: "UTC", repeat: "daily", text: "Call mom" }],
  };
  const openAt = (chat: ChatSession, minor: number, ...sync: ServerFrame[]): Step => {
    const hello = chat.connected();
    const rest = feed(chat, welcomeAtMinor(minor), idle, ...sync, pong);
    return { ...rest, frames: [...hello.frames, ...rest.frames] };
  };

  it("holds the list the sync says and lets it go with the connection", () => {
    const chat = session();
    expect(kinds(openAt(chat, REMINDERS_MINOR, list))).toContain("reminders");
    expect(chat.reminders).toEqual(list);
    expect(chat.takesReminders).toBe(true);
    expect(kinds(chat.disconnected())).toContain("reminders");
    expect(chat.reminders).toBeUndefined();
    expect(chat.takesReminders).toBe(false);
  });

  it("sends a cancel on a connection that takes it, and nothing on one that doesn't or for a malformed id", () => {
    const chat = session();
    openAt(chat, REMINDERS_MINOR, list);
    expect(sent(chat.cancelReminder("m-aaaaaaaaaa"))).toEqual([{ type: "reminder_cancel", id: "m-aaaaaaaaaa" }]);
    expect(kinds(chat.cancelReminder("nope"))).toContain("not_sent");
    const older = session();
    openAt(older, REMINDERS_MINOR - 1);
    expect(sent(older.cancelReminder("m-aaaaaaaaaa"))).toEqual([]);
  });
});

describe("the to-do list", () => {
  const list: TodosFrame = {
    type: "todos",
    items: [
      { id: "t-aaaaaaaaaa", starter: "connect", addedAt: AT, state: "todo" },
      { id: "t-bbbbbbbbbb", starter: "connect-email", parent: "t-aaaaaaaaaa", addedAt: AT, state: "todo" },
      { id: "t-cccccccccc", starter: "named", addedAt: AT, state: "done", doneAt: AT, by: "already" },
    ],
    order: ["t:t-aaaaaaaaaa", "r:routine-1"],
    offered: ["connect", "connect-email", "named"],
  };
  const openAt = (chat: ChatSession, minor: number, ...sync: ServerFrame[]): Step => {
    const hello = chat.connected();
    const rest = feed(chat, welcomeAtMinor(minor), idle, ...sync, pong);
    return { ...rest, frames: [...hello.frames, ...rest.frames] };
  };

  it("speaks the minor that brought the list, or a newer one", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(TODOS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(TODOS_MINOR);
  });

  it("holds the list the sync says, in place of any before, and lets it go with the connection", () => {
    const chat = session();
    const step = openAt(chat, TODOS_MINOR, list);
    expect(kinds(step)).toContain("todos");
    expect(chat.todos).toEqual(list);
    expect(chat.takesTodos).toBe(true);
    const ticked = { ...list, items: list.items.map((item, at) => (at === 1 ? { ...item, state: "done", doneAt: AT + 1, by: "fact" } : item)) } as TodosFrame;
    feed(chat, ticked);
    expect(chat.todos).toEqual(ticked);
    expect(kinds(chat.disconnected())).toContain("todos");
    expect(chat.todos).toBeUndefined();
    expect(chat.takesTodos).toBe(false);
  });

  it("keeps a starter its catalog doesn't know", () => {
    const chat = session();
    openAt(chat, TODOS_MINOR, { ...list, items: [{ id: "t-dddddddddd", starter: "future-starter", addedAt: AT, state: "todo" }] });
    expect(chat.todos?.items.map((item) => item.starter)).toEqual(["future-starter"]);
  });

  it("sends a tick and an order on a connection that takes them, and tells their answers", () => {
    const chat = session();
    openAt(chat, TODOS_MINOR, list);
    expect(sent(chat.setTodo("op-1", "t-bbbbbbbbbb", true, "chat"))).toEqual([
      { type: "todo_op", opId: "op-1", op: "set", id: "t-bbbbbbbbbb", done: true, via: "chat" },
    ]);
    expect(sent(chat.orderTodos("op-2", ["r:routine-1", "t:t-aaaaaaaaaa"]))).toEqual([
      { type: "todo_op", opId: "op-2", op: "order", keys: ["r:routine-1", "t:t-aaaaaaaaaa"] },
    ]);
    const answered = feed(
      chat,
      { type: "todo_result", opId: "op-1", outcome: "done" },
      { type: "todo_result", opId: "op-2", outcome: "refused", code: "busy" },
      // One it didn't send, and one answered already, are dropped.
      { type: "todo_result", opId: "op-3", outcome: "done" },
      { type: "todo_result", opId: "op-1", outcome: "done" },
    );
    expect(answered.events).toEqual([
      { kind: "todo_result", opId: "op-1", outcome: "done" },
      { kind: "todo_result", opId: "op-2", outcome: "refused", code: "busy" },
    ]);
  });

  it("sends neither op offline, nor to a Sylo older than the list, nor with ids it can't carry", () => {
    const chat = session();
    expect(chat.setTodo("op-1", "t-bbbbbbbbbb", true, "hand").events).toEqual([{ kind: "todo_result", opId: "op-1", outcome: "offline" }]);
    openAt(chat, TODOS_MINOR - 1);
    const older = chat.setTodo("op-2", "t-bbbbbbbbbb", false, "hand");
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "todo_result", opId: "op-2", outcome: "unsupported" }]);
    expect(chat.todos).toBeUndefined();
    expect(chat.setTodo("op-3", "bbbbbbbbbb", true, "hand").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    expect(chat.setTodo("op 4", "t-bbbbbbbbbb", true, "hand").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    const long = Array.from({ length: 401 }, (_, index) => `r:routine-${index}`);
    for (const keys of [long, ["r:routine-1", "r:routine-1"], ["x:routine-1"], ["t:routine-1"]]) {
      expect(chat.orderTodos("op-5", keys).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    }
  });

  it("renames a to-do on a connection of minor 46, trimmed, and takes the name back with none (rules 612 and 614)", () => {
    const chat = session();
    openAt(chat, TODO_NAME_MINOR, list);
    expect(chat.takesTodoNames).toBe(true);
    expect(sent(chat.renameTodo("op-1", "t-bbbbbbbbbb", "  Call the bank  "))).toEqual([
      { type: "todo_op", opId: "op-1", op: "rename", id: "t-bbbbbbbbbb", name: "Call the bank" },
    ]);
    expect(sent(chat.renameTodo("op-2", "t-bbbbbbbbbb", undefined))).toEqual([{ type: "todo_op", opId: "op-2", op: "rename", id: "t-bbbbbbbbbb" }]);
    expect(feed(chat, { type: "todo_result", opId: "op-1", outcome: "done" }).events).toEqual([{ kind: "todo_result", opId: "op-1", outcome: "done" }]);
  });

  it("sends no rename below minor 46, or with a name or an id it can't carry", () => {
    const chat = session();
    openAt(chat, TODO_NAME_MINOR - 1, list);
    expect(chat.takesTodoNames).toBe(false);
    const older = chat.renameTodo("op-1", "t-bbbbbbbbbb", "Call the bank");
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "todo_result", opId: "op-1", outcome: "unsupported" }]);
    // A set still goes, as before.
    expect(sent(chat.setTodo("op-2", "t-bbbbbbbbbb", true, "hand"))).toHaveLength(1);
    const newer = session();
    openAt(newer, TODO_NAME_MINOR, list);
    for (const name of ["", "   ", "x".repeat(121), "two\nlines"]) {
      expect(newer.renameTodo("op-3", "t-bbbbbbbbbb", name).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
    }
    expect(newer.renameTodo("op-4", "bbbbbbbbbb", "Fine").events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });

  it("tells an op on its way as offline when its connection closes, so it may be sent again", () => {
    const chat = session();
    openAt(chat, TODOS_MINOR, list);
    chat.setTodo("op-1", "t-bbbbbbbbbb", true, "hand");
    expect(chat.disconnected().events).toContainEqual({ kind: "todo_result", opId: "op-1", outcome: "offline" });
  });
});

describe("the documents your Sylo writes", () => {
  // biome-ignore lint/security/noSecrets: an example document id, not a secret
  const Id = "k3J9x0Qm1uV2aB7cD4eF5g";
  const document = {
    id: Id,
    kind: "document",
    format: "md",
    title: "Weekly report",
    version: 1,
    state: "ready",
    excerpt: "Six things happened.",
    bytes: 20,
    at: new Date(AT).toISOString(),
    changedAt: new Date(AT).toISOString(),
    kept: false,
  } as const;

  function opened(minor = ARTIFACTS_MINOR): ChatSession {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(minor), idle, pong);
    return chat;
  }

  it("sends a read and tells its answer, once, to the one that asked", () => {
    const chat = opened();
    expect(chat.takesArtifacts).toBe(true);
    expect(sent(chat.listArtifacts("lib-1"))).toEqual([{ type: "artifacts_list", requestId: "lib-1" }]);
    const answered = feed(
      chat,
      { type: "artifacts_page", requestId: "lib-1", artifacts: [document], next: "abc.def" },
      { type: "artifacts_page", requestId: "lib-1", artifacts: [] },
    );
    expect(answered.events).toEqual([{ kind: "artifacts_page", requestId: "lib-1", outcome: "answered", artifacts: [document], next: "abc.def" }]);
    expect(sent(chat.readArtifact("doc-1", Id, 1))).toEqual([{ type: "artifact_get", requestId: "doc-1", id: Id, have: 1 }]);
    expect(feed(chat, { type: "artifact_body", requestId: "doc-1", id: Id, version: 1, unchanged: true }).events).toEqual([
      {
        kind: "artifact_body",
        requestId: "doc-1",
        outcome: "answered",
        body: { type: "artifact_body", requestId: "doc-1", id: Id, version: 1, unchanged: true },
      },
    ]);
    expect(feed(chat, { type: "artifact_body", requestId: "doc-9", id: Id, code: "busy" }).events).toEqual([]);
    // A page answers a list, never a read of the same name.
    chat.readArtifact("same", Id);
    expect(feed(chat, { type: "artifacts_page", requestId: "same", artifacts: [] }).events).toEqual([]);
  });

  it("tells a refused read and a result, and every change another device made", () => {
    const chat = opened();
    chat.readArtifact("doc-1", Id);
    expect(feed(chat, { type: "artifact_body", requestId: "doc-1", id: Id, code: "not_found" }).events).toEqual([
      { kind: "artifact_body", requestId: "doc-1", outcome: "refused", code: "not_found" },
    ]);
    expect(sent(chat.keepArtifact("keep-1", Id, true))).toEqual([{ type: "artifact_keep", opId: "keep-1", id: Id, kept: true }]);
    expect(feed(chat, { type: "artifact_result", opId: "keep-1", outcome: "done", artifact: { ...document, kept: true } }).events).toEqual([
      { kind: "artifact_result", opId: "keep-1", outcome: "done", artifact: { ...document, kept: true } },
    ]);
    chat.deleteArtifact("del-1", Id);
    expect(feed(chat, { type: "artifact_result", opId: "del-1", outcome: "refused", code: "busy" }).events).toEqual([
      { kind: "artifact_result", opId: "del-1", outcome: "refused", code: "busy" },
    ]);
    expect(feed(chat, { type: "artifact", artifact: document }, { type: "artifact_gone", id: Id }).events).toEqual([
      { kind: "artifact", artifact: document },
      { kind: "artifact_gone", id: Id },
    ]);
  });

  it("says offline for what the connection lost, and unsupported on an older server, sending nothing", () => {
    const chat = opened();
    chat.listArtifacts("lib-1");
    chat.deleteArtifact("del-1", Id);
    const closed = chat.disconnected();
    expect(closed.events).toEqual(
      expect.arrayContaining([
        { kind: "artifacts_page", requestId: "lib-1", outcome: "offline" },
        { kind: "artifact_result", opId: "del-1", outcome: "offline" },
      ]),
    );
    expect(chat.listArtifacts("lib-2").events).toEqual([{ kind: "artifacts_page", requestId: "lib-2", outcome: "offline" }]);
    const older = opened(ARTIFACTS_MINOR - 1);
    expect(older.takesArtifacts).toBe(false);
    const step = older.keepArtifact("keep-1", Id, true);
    expect(step.frames).toEqual([]);
    expect(step.events).toEqual([{ kind: "artifact_result", opId: "keep-1", outcome: "unsupported" }]);
    expect(older.readArtifact("bad id", Id).events).toEqual([{ kind: "not_sent", problem: "malformed" }]);
  });
});

describe("attachments", () => {
  const part = (over: Record<string, unknown> = {}) => {
    const [data] = cutAttachment(Uint8Array.of(1, 2, 3)) ?? [];
    return { opId: "put-1", attach: "a-1", total: 3, part: 1, parts: 1, name: "a.png", mime: "image/png", data: data ?? "", ...over };
  };
  const done = (opId: string, attach: string): ServerFrame => ({
    type: "attach_result",
    opId,
    attach,
    outcome: "done",
    kind: "image",
    mime: "image/webp",
    size: 3,
    w: 10,
    h: 8,
  });

  it("sends a part on a connection of the minor that added them, and tells what became of it", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(ATTACH_MINOR), idle, pong);
    expect(chat.takesAttachments).toBe(true);
    expect(sent(chat.putAttachment(part()))).toEqual([{ type: "attach_put", ...part() }]);
    const taken = feed(chat, { type: "attach_result", opId: "put-1", attach: "a-1", outcome: "part", received: 1 });
    expect(taken.events).toEqual([{ kind: "attach_result", opId: "put-1", attach: "a-1", outcome: "part", received: 1 }]);
    expect(feed(chat, done("put-1", "a-1")).events).toEqual([
      { kind: "attach_result", opId: "put-1", attach: "a-1", outcome: "done", what: "image", mime: "image/webp", size: 3, w: 10, h: 8 },
    ]);
    const refused = feed(chat, { type: "attach_result", opId: "put-2", attach: "a-2", outcome: "refused", code: "day_limit" });
    expect(refused.events).toEqual([{ kind: "attach_result", opId: "put-2", attach: "a-2", outcome: "refused", code: "day_limit" }]);
  });

  it("sends nothing to a Sylo of the minor before, or without an open connection, and says so at once", () => {
    const chat = session();
    expect(chat.putAttachment(part()).events).toEqual([{ kind: "attach_result", opId: "put-1", attach: "a-1", outcome: "offline" }]);
    chat.connected();
    feed(chat, welcomeAtMinor(ATTACH_MINOR - 1), idle, pong);
    expect(chat.takesAttachments).toBe(false);
    const older = chat.putAttachment(part());
    expect(sent(older)).toEqual([]);
    expect(older.events).toEqual([{ kind: "attach_result", opId: "put-1", attach: "a-1", outcome: "unsupported" }]);
    const asked = chat.requestAttachments(["a-1", "a-2"], "thumb");
    expect(sent(asked)).toEqual([]);
    expect(asked.events).toEqual([
      { kind: "attach_body", id: "a-1", view: "thumb", unavailable: true },
      { kind: "attach_body", id: "a-2", view: "thumb", unavailable: true },
    ]);
  });

  it("refuses a part the protocol would not take before it is sent", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(ATTACH_MINOR), idle, pong);
    for (const bad of [part({ part: 2 }), part({ name: "bad\nname" }), part({ total: 20_000_000 }), part({ data: "not base64!" })]) {
      const step = chat.putAttachment(bad);
      expect(sent(step)).toEqual([]);
      expect(step.events).toEqual([{ kind: "attach_result", opId: "put-1", attach: "a-1", outcome: "refused", code: "refused" }]);
    }
  });

  it("asks for pictures and words, each id once and eight at most, and tells each answer", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(ATTACH_MINOR), idle, pong);
    expect(sent(chat.requestAttachments(["a-1", "a-2", "a-1"], "full"))).toEqual([{ type: "attach_get", ids: ["a-1", "a-2"], view: "full" }]);
    expect(sent(chat.requestAttachments([], "text"))).toEqual([]);
    const nine = Array.from({ length: 9 }, (_, at) => `a-${at}`);
    const over = chat.requestAttachments(nine, "thumb");
    expect(sent(over)).toEqual([]);
    expect(over.events.map((event) => event.kind)).toEqual(Array(9).fill("attach_body"));
    expect(feed(chat, { type: "attach_body", id: "a-1", view: "full", mime: "image/webp", data: "aGk" }).events).toEqual([
      { kind: "attach_body", id: "a-1", view: "full", mime: "image/webp", data: "aGk" },
    ]);
    expect(feed(chat, { type: "attach_body", id: "a-2", view: "text", text: "Buy milk." }).events).toEqual([
      { kind: "attach_body", id: "a-2", view: "text", text: "Buy milk." },
    ]);
    expect(feed(chat, { type: "attach_body", id: "a-3", view: "thumb", gone: true }).events).toEqual([
      { kind: "attach_body", id: "a-3", view: "thumb", gone: true },
    ]);
  });

  it("sends a message that names kept attachments, with empty words when there are none, and not on an older connection", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(ATTACH_MINOR), idle, pong);
    expect(sent(chat.sendAttached("What is this?", ["a-1", "a-2"]))).toEqual([
      { type: "send", clientMessageId: "msg-1", text: "What is this?", attachments: ["a-1", "a-2"] },
    ]);
    expect(sent(chat.sendAttached("", ["a-1"], { thread: "side-1" }))).toEqual([
      { type: "send", clientMessageId: "msg-2", text: "", thread: "side-1", attachments: ["a-1"] },
    ]);
    // no attachments is a send like any other, and empty words are empty
    expect(sent(chat.sendAttached("hello", []))).toEqual([{ type: "send", clientMessageId: "msg-3", text: "hello" }]);
    expect(chat.sendAttached("", []).events).toEqual([{ kind: "not_sent", problem: "empty" }]);
    for (const ids of [["a-1", "a-1"], Array.from({ length: 7 }, (_, at) => `a-${at}`)]) {
      const step = chat.sendAttached("x", ids);
      expect(sent(step)).toEqual([]);
      expect(step.events).toEqual([{ kind: "not_sent", problem: "no_attachments" }]);
    }
    const older = session();
    older.connected();
    feed(older, welcomeAtMinor(ATTACH_MINOR - 1), idle, pong);
    const refused = older.sendAttached("x", ["a-1"]);
    expect(sent(refused)).toEqual([]);
    expect(refused.events).toEqual([{ kind: "not_sent", problem: "no_attachments" }]);
  });

  it("holds a person's message with attachments in the transcript as it came", () => {
    const chat = session();
    chat.connected();
    feed(chat, welcomeAtMinor(ATTACH_MINOR), idle, pong);
    const message: ServerFrame = {
      type: "message",
      seq: 1,
      at: AT + 1,
      from: "person",
      text: "",
      clientMessageId: "other-1",
      attachments: [{ id: "a-1", kind: "image", name: "a.png", mime: "image/webp", size: 3, w: 10, h: 8 }],
    };
    const step = feed(chat, message);
    expect(step.events[0]).toMatchObject({ kind: "message", message: { attachments: [{ id: "a-1" }] } });
    expect(chat.highestSeq).toBe(1);
  });
});
