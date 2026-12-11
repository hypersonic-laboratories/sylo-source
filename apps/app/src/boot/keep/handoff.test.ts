// The handoff (./handoff.ts): the words typed in the painted chat reach the real composer, and a send pressed there is performed once, by the composer's own send.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFirstFrame } from "../../core/chat/first-frame.ts";
import * as link from "../paint/link.ts";
import { leaveFor, startHandoff } from "./handoff.ts";

beforeEach(() => link.resetLink());

/** The app's side: Chat's draft, and a composer that sends what the draft holds when asked. */
function app(now = { at: 1000 }) {
  const drafts: { text: string; focus: boolean }[] = [];
  const sent: string[] = [];
  const stop = startHandoff({ setDraft: (text, options) => drafts.push({ text, focus: options.focus }), now: () => now.at });
  const composer = () => link.onSend(() => sent.push(drafts.at(-1)?.text ?? ""), now.at);
  return { drafts, sent, stop, composer, now };
}

describe("typed text survives the handoff", () => {
  it("is put in Chat's draft with the field taking focus, once", () => {
    const { drafts } = app();
    link.carry({ text: "see you at 7", focus: true, send: false });
    expect(drafts).toEqual([{ text: "see you at 7", focus: true }]);
    link.carry({ text: "", focus: false, send: false });
    expect(drafts).toHaveLength(1);
  });

  it("is kept when the stage hands it over before the app listens", () => {
    link.carry({ text: "early words", focus: false, send: false });
    const { drafts } = app();
    expect(drafts).toEqual([{ text: "early words", focus: false }]);
  });
});

describe("words no one took do not wait for a later login", () => {
  afterEach(() => vi.useRealTimers());

  it("lapses words handed over with no one listening, as a send does", () => {
    vi.useFakeTimers({ now: 10_000 });
    link.carry({ text: "for the old login", focus: true, send: true });
    vi.setSystemTime(10_000 + link.SEND_LAPSE_MS + 1);
    const { drafts, sent, composer } = app({ at: 10_000 + link.SEND_LAPSE_MS + 1 });
    composer();
    expect(drafts).toEqual([]);
    expect(sent).toEqual([]);
  });
});

describe("a send pressed while painted is performed once, by the real composer", () => {
  it("sends once when the composer is there", () => {
    const { sent, composer } = app();
    composer();
    link.carry({ text: "hello", focus: true, send: true });
    expect(sent).toEqual(["hello"]);
  });

  it("sends once when the composer comes after the handoff, and never twice", () => {
    const { sent, composer } = app();
    link.carry({ text: "hello", focus: true, send: true });
    expect(sent).toEqual([]);
    const stop = composer();
    expect(sent).toEqual(["hello"]);
    stop();
    composer();
    expect(sent).toEqual(["hello"]);
  });

  it("lets a send go that the composer took too long to take up", () => {
    const { sent, composer, now } = app();
    link.carry({ text: "hello", focus: true, send: true });
    now.at += link.SEND_LAPSE_MS + 1;
    composer();
    expect(sent).toEqual([]);
  });

  it("asks for no send without a press, or without words", () => {
    const { sent, composer } = app();
    composer();
    link.carry({ text: "hello", focus: true, send: false });
    link.carry({ text: "   ", focus: true, send: true });
    expect(sent).toEqual([]);
  });
});

describe("what ends the painted chat", () => {
  it("is away, none or stuck from the launch hold; never its cap, and never the hold's own drawn", () => {
    expect(leaveFor("away")).toBe("away");
    expect(leaveFor("none")).toBe("none");
    expect(leaveFor("stuck")).toBe("stuck");
    expect(leaveFor("capped")).toBeUndefined();
    expect(leaveFor("drawn")).toBeUndefined();
  });

  it("holds through the launch hold's 2.5 s cap, which reveals 'capped'", () => {
    const timers: { run: () => void; ms: number }[] = [];
    const hold = createFirstFrame({ capMs: 2500, hardCapMs: 8000, later: (run, ms) => (timers.push({ run, ms }), () => undefined) });
    hold.begin();
    hold.send({ kind: "mounted" });
    const heard: (link.LeaveReason | undefined)[] = [];
    hold.onReveal((by) => heard.push(leaveFor(by)));
    timers.find((timer) => timer.ms === 2500)?.run();
    expect(hold.state()).toEqual({ kind: "revealed", by: "capped" });
    expect(heard).toEqual([undefined]);
    expect(link.hasLeft()).toBe(false);
  });
});
