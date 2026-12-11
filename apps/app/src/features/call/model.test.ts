import type { CallFrame } from "@sylo/protocol/client/call";
import type { CallLine, HeldCall } from "@sylo/protocol/client/call-held";
import { describe, expect, test } from "vitest";

import {
  askLeft,
  callCard,
  caption,
  clock,
  currentCall,
  lastLine,
  optionFor,
  phaseOf,
  playLabel,
  playLength,
  sparksText,
  speaking,
  statusOf,
  upFor,
} from "./model";

const AT = Date.UTC(2026, 9, 21, 15, 0, 0);
const SYLO = "Sylo";

const frame = (state: CallFrame["state"], more: Partial<CallFrame> = {}): CallFrame => ({
  type: "call",
  callId: "call-1",
  state,
  opened: AT,
  name: "BlueWave Pool Service",
  number: "+14165550187",
  topic: "Pool cleaning",
  voice: "aster",
  recording: true,
  minutes: 10,
  ...more,
});
const said = (id: number, speaker: CallLine["speaker"], text: string, final = true): CallLine => ({ id, speaker, kind: "said", text, at: id * 1000, final });
const held = (call: CallFrame, lines: CallLine[] = []): HeldCall => ({ call, lines });
const card = (h: HeldCall, now = AT + 84_000) => callCard(h, { now, sylo: SYLO });

const live = frame("live", { placed: "approval", answered: AT });
const ended = (outcome: NonNullable<CallFrame["outcome"]>, more: Partial<CallFrame> = {}) =>
  frame("ended", { placed: "approval", answered: AT, ended: AT + 222_000, seconds: 222, outcome, ...more });

describe("a call's card", () => {
  test("refused: says why in plain words and hands the call to you, with the script", () => {
    const c = card(held(frame("refused", { reason: "hours", script: "Hi, I’d like to book a cleaning." })));
    expect(c).toMatchObject({
      phase: "refused",
      tone: "problem",
      title: "Sylo can’t call BlueWave Pool Service",
      status: "It’s outside 8 AM to 8 PM there.",
      script: "Hi, I’d like to book a cleaning.",
      number: "(416) 555-0187",
    });
    expect(c.can).toEqual({ open: false, end: false, listen: false, tell: false, transcript: false, callYourself: true });
    expect(card(held(frame("refused", { reason: "mobile" }))).status).toBe("That’s a mobile number. Sylo only calls businesses.");
    expect(card(held(frame("refused", { reason: "sparks" }))).status).toBe("Not enough Sparks to start a call.");
  });

  test("waiting on its approval, declined, not approved in time, and placed but not gone out", () => {
    expect(card(held(frame("approving")))).toMatchObject({
      phase: "approving",
      tone: "needs",
      title: "Call BlueWave Pool Service?",
      status: "Waiting for your OK",
    });
    expect(card(held(frame("declined")))).toMatchObject({ phase: "unplaced", title: "Didn’t call BlueWave Pool Service", status: "You said not now" });
    expect(card(held(frame("expired"))).status).toBe("Not approved in time");
    expect(card(held(frame("interrupted", { placed: "approval" })))).toMatchObject({ title: "Call to BlueWave Pool Service", status: "Didn’t go out" });
    expect(card(held(frame("approving"))).can.end).toBe(false);
  });

  test("calling: ringing, with End and nothing to listen to yet", () => {
    const c = card(held(frame("ringing", { placed: "approval" })));
    expect(c).toMatchObject({ phase: "calling", tone: "live", title: "Calling BlueWave Pool Service", status: "Ringing" });
    // a title that ends in an ellipsis reads as one cut off: only the status line says it is still ringing
    expect(c.title).not.toMatch(/[…]$/);
    expect(c.can).toMatchObject({ open: true, end: true, tell: true, listen: false });
  });

  test("live: the timer, the latest line, Listen only while it keeps audio", () => {
    const c = card(held(live, [said(1, "them", "BlueWave, this is Dana."), said(2, "sylo", "Hi Dana, this is Sylo", false)]));
    expect(c).toMatchObject({ phase: "live", title: "On the phone with BlueWave Pool Service", status: "Live · 1:24", last: "Sylo: Hi Dana, this is Sylo" });
    expect(c.can).toMatchObject({ end: true, listen: true, tell: true });
    expect(card(held({ ...live, recording: false })).can.listen).toBe(false);
    expect(card(held(frame("hold", { placed: "approval", answered: AT }))).status).toBe("On hold · 1:24");
    expect(card(held(frame("voicemail", { placed: "approval", answered: AT }))).title).toBe("Leaving BlueWave Pool Service a voicemail");
  });

  test("asking: the card keeps to the call; the ask block alone says who needs whom and for how long, so the chat never says it twice", () => {
    const ask = { id: 1, cardId: "card-9", question: "Thursday 9 AM or Friday 2 PM?", options: ["Thursday 9 AM", "Friday 2 PM"], until: AT + 84_000 + 72_000 };
    const c = card(held(frame("asking", { placed: "approval", answered: AT, ask })));
    expect(c).toMatchObject({ phase: "asking", tone: "needs", title: "On the phone with BlueWave Pool Service", status: "Live · 1:24", ask });
    expect(c.status).not.toMatch(/needs you/);
    expect(c.last).toBeUndefined();
    expect(c.label).not.toContain("Thursday 9 AM");
  });

  test("placed under Transcendence: says so, and offers End throughout", () => {
    const c = card(held(frame("ringing", { placed: "envelope" })));
    expect(c.placed).toBe("Placed under Transcendence");
    expect(c.can.end).toBe(true);
    expect(card(held(frame("starting", { placed: "approval" }))).placed).toBeUndefined();
  });

  test("ended: one title for each outcome, with the length and the Sparks", () => {
    const titles = (["done", "booked", "failed", "voicemail", "no_answer", "busy", "sparks", "you"] as const).map((o) => card(held(ended(o))).title);
    expect(titles).toEqual([
      "Called BlueWave Pool Service",
      "Booked with BlueWave Pool Service",
      "Call to BlueWave Pool Service failed",
      "Left BlueWave Pool Service a voicemail",
      "BlueWave Pool Service didn’t answer",
      "BlueWave Pool Service’s line was busy",
      "Ended: Sparks ran low",
      "You ended the call",
    ]);
    expect(card(held(ended("booked", { sparks: 22_400_000 }))).status).toBe("3:42 · 22M Sparks");
    expect(card(held(ended("no_answer", { seconds: 0, answered: undefined }))).status).toBe("Didn’t connect");
    expect(card(held(ended("booked"))).tone).toBe("good");
    expect(card(held(ended("sparks"))).tone).toBe("problem");
  });

  test("ended: the summary, the facts, each ask and its answer or none in time, and a transcript once it has lines", () => {
    const c = card(
      held(
        ended("booked", {
          summary: "Booked every-other-week cleaning, starting Thursday.",
          facts: ["First visit Thu, Oct 15 at 9 AM", "$140 a visit"],
          asks: [
            { id: 1, question: "Thursday or Friday?", status: "answered", answer: "Thursday" },
            { id: 2, question: "Gate code?", status: "timed_out", late: true },
          ],
        }),
        [said(1, "them", "Hi")],
      ),
    );
    expect(c.summary).toBe("Booked every-other-week cleaning, starting Thursday.");
    expect(c.facts).toEqual(["First visit Thu, Oct 15 at 9 AM", "$140 a visit"]);
    expect(c.asks).toEqual([
      { question: "Thursday or Friday?", answer: "Thursday" },
      { question: "Gate code?", answer: "No answer in time (you answered later)" },
    ]);
    expect(c.can).toMatchObject({ transcript: true, open: true, end: false, tell: false, listen: false });
    expect(card(held(ended("busy"))).can.transcript).toBe(false);
  });
});

describe("the call's moment", () => {
  test("phases and the coarse status the call in the nav switches on", () => {
    expect(phaseOf(frame("hold"))).toBe("live");
    expect(statusOf(undefined)).toBe("idle");
    expect(statusOf(held(frame("ringing", { placed: "approval" })))).toBe("dialing");
    expect(statusOf(held(frame("asking", { placed: "approval", answered: AT, ask: { id: 1, cardId: "c", question: "Q?", options: [], until: AT } })))).toBe(
      "live",
    );
    expect(statusOf(held(ended("done")))).toBe("ended");
    expect(statusOf(held(frame("refused", { reason: "invalid" })))).toBe("idle");
  });

  test("who is talking: your Sylo while its words are interim", () => {
    expect(speaking(held(live, [said(1, "sylo", "Hi", false)]))).toBe("sylo");
    expect(speaking(held(live, [said(1, "sylo", "Hi")]))).toBeNull();
    expect(lastLine(held(live, [said(1, "them", "Hi"), { id: 2, speaker: "you", kind: "note", text: "Ask about salt", at: 3, final: true }]), SYLO)).toBe(
      "BlueWave Pool Service: Hi",
    );
  });

  test("the caption is the latest thing said, with who said it, and never a note of yours", () => {
    const note: CallLine = { id: 3, speaker: "you", kind: "note", text: "Ask about salt", at: 3, final: true };
    expect(caption(held(live), SYLO)).toBeUndefined();
    expect(caption(held(live, [said(1, "them", "Hi"), said(2, "sylo", "Hello, this is Sylo")]), SYLO)).toEqual({
      who: SYLO,
      text: "Hello, this is Sylo",
      mine: true,
    });
    expect(caption(held(live, [said(1, "them", "Hi"), note]), SYLO)).toEqual({ who: "BlueWave Pool Service", text: "Hi", mine: false });
  });

  test("time on the call, an ask's time left, Sparks in words", () => {
    expect(upFor(live, AT + 61_500)).toBe(61_500);
    expect(upFor(frame("ringing"), AT + 5000)).toBe(0);
    expect(clock(61_500)).toBe("1:01");
    expect(askLeft(AT + 3000, AT)).toBe("Any moment now");
    expect(sparksText(850_000)).toBe("850K Sparks");
    expect(sparksText(1_250_000_000)).toBe("1.3B Sparks");
  });

  test("a quick reply picks the choice card's option by its label", () => {
    const options = [
      { id: "o1", label: "Thursday 9 AM" },
      { id: "o2", label: "Friday 2 PM" },
    ];
    expect(optionFor("Friday 2 PM", options)).toBe("o2");
    expect(optionFor("Saturday", options)).toBeUndefined();
  });

  test("the current call: the one asked for, else the newest up", () => {
    const a = held(frame("live", { callId: "a", opened: AT, placed: "approval", answered: AT }));
    const b = held(frame("ringing", { callId: "b", opened: AT + 10, placed: "approval" }));
    const c = held(ended("done", { callId: "c" }));
    expect(currentCall({ a, b, c }, null)).toBe("b");
    expect(currentCall({ a, b, c }, "c")).toBe("c");
    expect(currentCall({ c }, "gone")).toBeNull();
  });

  test("the Play pill's length is the call's own seconds, never the status line's words", () => {
    expect(playLength(222)).toBe("3:42");
    expect(playLabel(222)).toBe("Play the recording, 3:42");
    // a recorded call that never connected has no length to give: not "Didn't connect"
    expect(playLength(0)).toBeUndefined();
    expect(playLength(undefined)).toBeUndefined();
    expect(playLabel(0)).toBe("Play the recording");
    expect(playLabel(undefined)).not.toMatch(/connect/i);
  });
});
