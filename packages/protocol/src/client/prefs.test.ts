// The person's preferences (client protocol, rule 1000): the two frames and their limits, the minor that brought them, who may send one, and what the
// shared session does with them: a change shown at once, sent again after each sync until the server shows it, and the server's word winning.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame, serverFrameTypes } from "./codec.ts";
import { type ClientFrame, HOST_UNIT_MINOR, PREFS_MINOR, PROTOCOL_MINOR, type ServerFrame, typeMinors } from "./frames.ts";
import {
  mergePrefs,
  PREFS_CHROMES_MINOR,
  prefsShown,
  remoteJournalOf,
  TASKS_AT_ONCE_DEFAULT,
  TASKS_AT_ONCE_MAX,
  TASKS_AT_ONCE_MIN,
  TASKS_AT_ONCE_MINOR,
  tasksAtOnceOf,
} from "./prefs.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 10, 2, 12, 0, 0);

const wire = (frame: Record<string, unknown>): string => JSON.stringify({ v: 1, ...frame });

describe("the frames", () => {
  it("come in at the minor after the schedule's, and are known from it alone", () => {
    expect(PREFS_MINOR).toBe(158);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(PREFS_MINOR);
    expect(typeMinors.get("prefs_set")).toBe(PREFS_MINOR);
    expect(typeMinors.get("prefs")).toBe(PREFS_MINOR);
    expect(serverFrameTypes).toContain("prefs");
  });

  it("read a view, either of the two, and a record that holds only its time", () => {
    for (const mepediaGraph of ["pages", "facts"] as const) {
      expect(decodeClientFrame(wire({ type: "prefs_set", mepediaGraph }))).toEqual({ ok: true, frame: { type: "prefs_set", mepediaGraph } });
      expect(decodeServerFrame(wire({ type: "prefs", mepediaGraph, at: AT }))).toEqual({ ok: true, frame: { type: "prefs", mepediaGraph, at: AT } });
    }
    expect(decodeServerFrame(wire({ type: "prefs", at: AT }))).toEqual({ ok: true, frame: { type: "prefs", at: AT } });
  });

  it("refuse a view that is neither, a member they don't know and a prefs_set that changes nothing", () => {
    expect(decodeClientFrame(wire({ type: "prefs_set", mepediaGraph: "timeline" }))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(decodeClientFrame(wire({ type: "prefs_set", mepediaGraph: "facts", theme: "dark" }))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(decodeClientFrame(wire({ type: "prefs_set" }))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(decodeServerFrame(wire({ type: "prefs", mepediaGraph: "timeline", at: AT }))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(decodeServerFrame(wire({ type: "prefs", mepediaGraph: "facts" }))).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("are never written to a connection below the minor", () => {
    expect(() => encodeServerFrame({ type: "prefs", mepediaGraph: "facts", at: AT }, PREFS_MINOR - 1)).toThrow(FrameError);
    expect(encodeServerFrame({ type: "prefs", mepediaGraph: "facts", at: AT }, PREFS_MINOR)).toContain('"prefs"');
  });
});

describe("a connection below the minor", () => {
  it("is refused a prefs_set as an unknown frame, and a connection at it takes one from a device and from a browser's companion", () => {
    const text = wire({ type: "prefs_set", mepediaGraph: "facts" });
    expect(receiveClientFrame("open", text, { role: "client", minor: PREFS_MINOR - 1 })).toMatchObject({ ok: false, code: "unknown_frame" });
    expect(receiveClientFrame("open", text, { role: "client", minor: PREFS_MINOR })).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", text, { role: "companion", minor: PREFS_MINOR })).toMatchObject({ ok: true });
  });
});

function session(companion = false): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    now: () => AT,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    ...(companion ? { companion: true } : {}),
  });
}

function sent(step: Step): ClientFrame[] {
  return step.frames.map((text) => {
    const decoded = decodeClientFrame(text);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return { frames: steps.flatMap((step) => step.frames), events: steps.flatMap((step) => step.events), shouldReconnect: false };
}

/** A device's connection of `minor` and its sync, with `synced` frames in it: what the session sent from the welcome on. */
function connect(chat: ChatSession, minor = SESSION_MINOR, ...synced: ServerFrame[]): Step {
  chat.connected();
  return feed(chat, { type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, ...synced, { type: "pong" });
}

describe("the session", () => {
  it("holds nothing until the server says something or the person changes something", () => {
    const chat = session();
    connect(chat);
    expect(chat.prefsRecord).toBeUndefined();
    expect(chat.prefsView).toBeUndefined();
  });

  it("shows the server's record from the sync and tells a change of it", () => {
    const chat = session();
    const step = connect(chat, SESSION_MINOR, { type: "prefs", mepediaGraph: "facts", at: AT });
    expect(chat.prefsView).toEqual({ mepediaGraph: "facts" });
    expect(step.events).toContainEqual({ kind: "prefs", prefs: { type: "prefs", mepediaGraph: "facts", at: AT } });
    expect(feed(chat, { type: "prefs", mepediaGraph: "facts", at: AT }).events).toEqual([]);
    expect(feed(chat, { type: "prefs", mepediaGraph: "pages", at: AT + 1 }).events).toEqual([
      { kind: "prefs", prefs: { type: "prefs", mepediaGraph: "pages", at: AT + 1 } },
    ]);
    expect(chat.prefsView).toEqual({ mepediaGraph: "pages" });
  });

  it("shows a change at once, sends it, and holds it over the server's old word until the server shows it", () => {
    const chat = session();
    connect(chat, SESSION_MINOR, { type: "prefs", mepediaGraph: "pages", at: AT });
    expect(sent(chat.setPrefs({ mepediaGraph: "facts" }))).toEqual([{ type: "prefs_set", mepediaGraph: "facts" }]);
    expect(chat.prefsView).toEqual({ mepediaGraph: "facts" });
    // an old record that comes before the server has taken the change doesn't take it back
    feed(chat, { type: "prefs", mepediaGraph: "pages", at: AT + 1 });
    expect(chat.prefsView).toEqual({ mepediaGraph: "facts" });
    feed(chat, { type: "prefs", mepediaGraph: "facts", at: AT + 2 });
    expect(chat.prefsView).toEqual({ mepediaGraph: "facts" });
    // shown: nothing is sent again after a sync
    expect(sent(connect(chat, SESSION_MINOR, { type: "prefs", mepediaGraph: "facts", at: AT + 2 }))).not.toContainEqual({
      type: "prefs_set",
      mepediaGraph: "facts",
    });
  });

  it("sends a change again after each sync that doesn't show it, and the server's word then wins once it shows another", () => {
    const chat = session();
    connect(chat);
    chat.setPrefs({ mepediaGraph: "facts" });
    const again = connect(chat, SESSION_MINOR, { type: "prefs", mepediaGraph: "pages", at: AT });
    expect(sent(again)).toContainEqual({ type: "prefs_set", mepediaGraph: "facts" });
    expect(chat.prefsView).toEqual({ mepediaGraph: "facts" });
    feed(chat, { type: "prefs", mepediaGraph: "facts", at: AT + 1 });
    const quiet = connect(chat, SESSION_MINOR, { type: "prefs", mepediaGraph: "pages", at: AT + 2 });
    expect(sent(quiet)).not.toContainEqual({ type: "prefs_set", mepediaGraph: "facts" });
    expect(chat.prefsView).toEqual({ mepediaGraph: "pages" });
  });

  it("keeps a change made while offline, and sends it once a connection that carries it opens", () => {
    const chat = session();
    expect(chat.setPrefs({ mepediaGraph: "facts" }).frames).toEqual([]);
    expect(chat.prefsView).toEqual({ mepediaGraph: "facts" });
    expect(sent(connect(chat))).toContainEqual({ type: "prefs_set", mepediaGraph: "facts" });
  });

  it("sends nothing to a connection below the minor, and still shows the change", () => {
    const chat = session();
    connect(chat, PREFS_MINOR - 1);
    expect(chat.takesPrefs).toBe(false);
    expect(chat.setPrefs({ mepediaGraph: "facts" }).frames).toEqual([]);
    expect(chat.prefsView).toEqual({ mepediaGraph: "facts" });
  });

  it("lets a browser's companion set it", () => {
    const chat = session(true);
    chat.connected();
    const key = "A".repeat(40);
    const challenge = "c".repeat(43);
    feed(chat, { type: "welcome", minor: SESSION_MINOR, serverMinor: SESSION_MINOR, activationKey: key, challenge });
    chat.prove(challenge, { grant: "g".repeat(200), proof: "p".repeat(100) });
    feed(chat, { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, activationKey: key });
    expect(chat.takesPrefs).toBe(true);
    expect(sent(chat.setPrefs({ mepediaGraph: "facts" }))).toEqual([{ type: "prefs_set", mepediaGraph: "facts" }]);
  });

  it("writes the frame the codec reads", () => {
    expect(decodeClientFrame(encodeClientFrame({ type: "prefs_set", mepediaGraph: "facts" }))).toEqual({
      ok: true,
      frame: { type: "prefs_set", mepediaGraph: "facts" },
    });
  });
});

describe('the retired switch "fill by itself only into my paired Chromes"', () => {
  it("keeps its own minor, which the protocol speaks, as the one from which the sync always holds the record", () => {
    expect(PREFS_CHROMES_MINOR).toBeGreaterThan(PREFS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(PREFS_CHROMES_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(PREFS_CHROMES_MINOR);
  });

  it("stays a boolean member of prefs_set and of prefs that a frame from an older build may carry", () => {
    for (const chromesOnly of [true, false]) {
      expect(decodeClientFrame(wire({ type: "prefs_set", chromesOnly }))).toEqual({ ok: true, frame: { type: "prefs_set", chromesOnly } });
      expect(decodeServerFrame(wire({ type: "prefs", chromesOnly, at: AT }))).toEqual({ ok: true, frame: { type: "prefs", chromesOnly, at: AT } });
    }
    expect(decodeClientFrame(wire({ type: "prefs_set", chromesOnly: "yes" }))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(decodeServerFrame(wire({ type: "prefs", chromesOnly: 1, at: AT }))).toMatchObject({ ok: false, code: "invalid_frame" });
  });

  it("is refused from a connection below its minor, and taken from a full device and a browser's companion alike at it (no longer the device's alone)", () => {
    const text = wire({ type: "prefs_set", chromesOnly: true });
    expect(receiveClientFrame("open", text, { role: "client", minor: PREFS_CHROMES_MINOR - 1 })).toMatchObject({ ok: false });
    expect(receiveClientFrame("open", text, { role: "client", minor: PREFS_CHROMES_MINOR })).toMatchObject({ ok: true });
    for (const chromesOnly of [true, false]) {
      expect(receiveClientFrame("open", wire({ type: "prefs_set", chromesOnly }), { role: "companion", minor: PREFS_CHROMES_MINOR })).toMatchObject({
        ok: true,
      });
    }
  });

  it("is left out of the record a connection below its minor is sent", () => {
    const text = encodeServerFrame({ type: "prefs", mepediaGraph: "facts", chromesOnly: true, at: AT }, PREFS_CHROMES_MINOR - 1);
    expect(JSON.parse(text)).not.toHaveProperty("chromesOnly");
    expect(JSON.parse(text)).toHaveProperty("mepediaGraph", "facts");
  });

  it("is neither sent nor read by a session: a record that still holds it changes nothing a device shows, and a change of the graph's view is sent without it", () => {
    const chat = session();
    connect(chat, SESSION_MINOR, { type: "prefs", mepediaGraph: "facts", chromesOnly: true, at: AT });
    expect(chat.prefsRecord).toMatchObject({ mepediaGraph: "facts" });
    expect("chromesOnlyView" in chat).toBe(false);
    expect("chromesOnlyShown" in chat).toBe(false);
    expect(sent(chat.setPrefs({ mepediaGraph: "pages" }))).toEqual([{ type: "prefs_set", mepediaGraph: "pages" }]);
  });
});

describe("the person's own number of tasks at once", () => {
  it("comes in at its own minor, which the protocol speaks, with 32 for everyone who never chose and a ceiling above twenty", () => {
    expect(TASKS_AT_ONCE_MINOR).toBeGreaterThan(PREFS_CHROMES_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(TASKS_AT_ONCE_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(TASKS_AT_ONCE_MINOR);
    expect(TASKS_AT_ONCE_DEFAULT).toBe(32);
    expect(TASKS_AT_ONCE_MIN).toBe(1);
    expect(TASKS_AT_ONCE_MAX).toBeGreaterThanOrEqual(20);
    expect(tasksAtOnceOf(undefined)).toBe(TASKS_AT_ONCE_DEFAULT);
    expect(tasksAtOnceOf({ tasksAtOnce: 3 })).toBe(3);
  });

  it("is a whole number from the fewest to the most, on prefs_set and on prefs, and nothing else", () => {
    for (const tasksAtOnce of [TASKS_AT_ONCE_MIN, 10, TASKS_AT_ONCE_MAX]) {
      expect(decodeClientFrame(wire({ type: "prefs_set", tasksAtOnce }))).toEqual({ ok: true, frame: { type: "prefs_set", tasksAtOnce } });
      expect(decodeServerFrame(wire({ type: "prefs", tasksAtOnce, at: AT }))).toEqual({ ok: true, frame: { type: "prefs", tasksAtOnce, at: AT } });
    }
    for (const bad of [0, -1, TASKS_AT_ONCE_MAX + 1, 2.5, "10", true]) {
      expect(decodeClientFrame(wire({ type: "prefs_set", tasksAtOnce: bad }))).toMatchObject({ ok: false });
      expect(decodeServerFrame(wire({ type: "prefs", tasksAtOnce: bad, at: AT }))).toMatchObject({ ok: false });
    }
  });

  it("is taken from a full device at its minor alone, refused below it, and never from a browser's companion", () => {
    const text = wire({ type: "prefs_set", tasksAtOnce: 12 });
    expect(receiveClientFrame("open", text, { role: "client", minor: TASKS_AT_ONCE_MINOR - 1 })).toMatchObject({ ok: false });
    expect(receiveClientFrame("open", text, { role: "client", minor: TASKS_AT_ONCE_MINOR })).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", text, { role: "companion", minor: TASKS_AT_ONCE_MINOR })).toMatchObject({ ok: false, code: "device_required" });
  });

  it("is left out of a prefs told to a connection below its minor", () => {
    const below = encodeServerFrame({ type: "prefs", mepediaGraph: "facts", tasksAtOnce: 20, at: AT }, TASKS_AT_ONCE_MINOR - 1);
    expect(JSON.parse(below)).not.toHaveProperty("tasksAtOnce");
    expect(JSON.parse(below)).toHaveProperty("mepediaGraph", "facts");
    expect(JSON.parse(encodeServerFrame({ type: "prefs", tasksAtOnce: 20, at: AT }, TASKS_AT_ONCE_MINOR))).toHaveProperty("tasksAtOnce", 20);
  });

  it("shows at once, is sent until the server shows it, and is never sent on a connection below its minor", () => {
    const chat = session();
    connect(chat, SESSION_MINOR, { type: "prefs", at: AT });
    expect(chat.takesTasksAtOnce).toBe(true);
    expect(sent(chat.setPrefs({ tasksAtOnce: 20 }))).toEqual([{ type: "prefs_set", tasksAtOnce: 20 }]);
    expect(chat.prefsView).toEqual({ tasksAtOnce: 20 });
    // a sync that does not show it sends it again; the server's word then settles it
    feed(chat, { type: "prefs", at: AT + 1 });
    feed(chat, { type: "prefs", tasksAtOnce: 20, at: AT + 2 });
    expect(chat.prefsView).toEqual({ tasksAtOnce: 20 });

    const old = session();
    connect(old, TASKS_AT_ONCE_MINOR - 1, { type: "prefs", at: AT });
    expect(old.takesTasksAtOnce).toBe(false);
    expect(old.setPrefs({ tasksAtOnce: 20 }).frames).toEqual([]);
    // the graph's view asked beside it goes without it
    expect(sent(old.setPrefs({ mepediaGraph: "facts" }))).toEqual([{ type: "prefs_set", mepediaGraph: "facts" }]);
  });
});

describe("the person's Remote journal switch (rule 1076)", () => {
  it("is a boolean on prefs_set and on prefs, unknown until a device sets it, and merges and shows like any member", () => {
    for (const remoteJournal of [true, false]) {
      expect(decodeClientFrame(wire({ type: "prefs_set", remoteJournal }))).toEqual({ ok: true, frame: { type: "prefs_set", remoteJournal } });
      expect(decodeServerFrame(wire({ type: "prefs", remoteJournal, at: AT }))).toEqual({ ok: true, frame: { type: "prefs", remoteJournal, at: AT } });
    }
    for (const bad of ["yes", 1, null]) {
      expect(decodeClientFrame(wire({ type: "prefs_set", remoteJournal: bad }))).toMatchObject({ ok: false });
    }
    expect(remoteJournalOf(undefined)).toBeUndefined();
    expect(remoteJournalOf({ mepediaGraph: "facts" })).toBeUndefined();
    expect(remoteJournalOf({ remoteJournal: false })).toBe(false);
    expect(mergePrefs({ remoteJournal: true, tasksAtOnce: 4 }, { remoteJournal: false })).toEqual({ remoteJournal: false, tasksAtOnce: 4 });
    expect(prefsShown({ remoteJournal: true }, undefined)).toBe(false);
    expect(prefsShown({ remoteJournal: true }, { remoteJournal: true })).toBe(true);
  });

  it("is taken from a full device at its minor alone, refused below it, and never from a browser's companion", () => {
    const text = wire({ type: "prefs_set", remoteJournal: true });
    expect(receiveClientFrame("open", text, { role: "client", minor: HOST_UNIT_MINOR - 1 })).toMatchObject({ ok: false });
    expect(receiveClientFrame("open", text, { role: "client", minor: HOST_UNIT_MINOR })).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", text, { role: "companion", minor: HOST_UNIT_MINOR })).toMatchObject({ ok: false, code: "device_required" });
  });

  it("is left out of a prefs told to a connection below its minor, and sent by the session on a connection at it alone", () => {
    const below = encodeServerFrame({ type: "prefs", mepediaGraph: "facts", remoteJournal: true, at: AT }, HOST_UNIT_MINOR - 1);
    expect(JSON.parse(below)).not.toHaveProperty("remoteJournal");
    expect(JSON.parse(encodeServerFrame({ type: "prefs", remoteJournal: false, at: AT }, HOST_UNIT_MINOR))).toHaveProperty("remoteJournal", false);
    const chat = session();
    connect(chat, SESSION_MINOR, { type: "prefs", at: AT });
    expect(chat.takesRemoteJournal).toBe(true);
    expect(sent(chat.setPrefs({ remoteJournal: false }))).toEqual([{ type: "prefs_set", remoteJournal: false }]);
    const old = session();
    connect(old, HOST_UNIT_MINOR - 1, { type: "prefs", at: AT });
    expect(old.takesRemoteJournal).toBe(false);
    expect(old.setPrefs({ remoteJournal: true }).frames).toEqual([]);
  });
});
