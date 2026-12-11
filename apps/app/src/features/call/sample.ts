/**
 * The sample call a dev build plays (there is no telephony on a device alone): the script in ./script.ts as the frames your Sylo sends, so
 * the call screen, the call in the nav and the call's card in the chat run on exactly what a real call gives them. Dev routes alone start
 * it; a release build never does (`__DEV__`).
 *
 *   startSample("pool")                 // dials, rings, then plays the call at a speaking pace, asking you once
 *   sampleAt("asking", Date.now())      // a call laid out at one moment, held still (headless shots, the chat's dev states)
 *
 * Your Sylo's words come as interim lines that grow word by word and then land final (rule 703); the business's land whole. A note you send
 * is worked into the conversation at your Sylo's next turn; End says goodbye first; an ask waits until it is answered or its time runs out.
 */
import type { CallFrame } from "@sylo/protocol/client/call";
import { type CallLine, type HeldCall, withLine } from "@sylo/protocol/client/call-held";

import { CALL_SPARKS_PER_MINUTE } from "../../core/chat/approval";
import { CALL_SCRIPTS, type CallScript, POOL_CALL, POOL_CALL_SECONDS, type ScriptLine } from "./script";
import { type AskAnswer, type CallDriver, driveCalls, useCall } from "./store";

/** ms per word while your Sylo speaks (≈ 165 words a minute). */
const WORD_MS = 360;
/** Ringing before they pick up. */
const RING_MS = 2600;
/** How long an ask waits for you (the setting's default, 2 minutes). */
const ASK_WAIT_MS = 120_000;
export const SAMPLE_CALL_ID = "sample-call";
const SAMPLE_CARD_ID = "sample-ask";

/** The moments a sample call can be laid out at, for the dev routes. */
export const SAMPLE_STATES = [
  "refused",
  "approving",
  "declined",
  "ringing",
  "live",
  "asking",
  "transcendence",
  "done",
  "booked",
  "failed",
  "voicemail",
  "no_answer",
  "busy",
  "sparks",
  "you",
] as const;
export type SampleState = (typeof SAMPLE_STATES)[number];

function frameOf(script: CallScript, now: number, more: Partial<CallFrame>): CallFrame {
  return {
    type: "call",
    callId: SAMPLE_CALL_ID,
    state: "starting",
    opened: now - 1000,
    name: script.name,
    number: script.number,
    topic: script.topic,
    voice: "aster",
    recording: true,
    minutes: 10,
    runId: "sample-run",
    ...more,
  } as CallFrame;
}

/** The script's spoken lines up to `count`, as final lines timed as the engine would say them. */
function linesUpTo(script: CallScript, count: number): CallLine[] {
  let at = 0;
  const lines: CallLine[] = [];
  for (const step of script.lines.slice(0, count)) {
    if ("ask" in step) continue;
    at += step.pause + step.text.split(" ").length * WORD_MS;
    lines.push({ id: lines.length + 1, speaker: step.speaker, kind: step.filler ? "filler" : "said", text: step.text, at, final: true });
  }
  return lines;
}

const askAt = (script: CallScript) => script.lines.findIndex((step) => "ask" in step);

/** A sample call laid out at one moment, held still: what the chat's dev states and the call screen's headless shots show. */
export function sampleAt(state: SampleState, now: number, script: CallScript = POOL_CALL): HeldCall {
  const ask = script.lines[askAt(script)] as Extract<ScriptLine, { ask: string }> | undefined;
  const answered = now - 84_000;
  const ended = (outcome: NonNullable<CallFrame["outcome"]>, seconds: number, more: Partial<CallFrame> = {}): CallFrame =>
    frameOf(script, now, {
      state: "ended",
      placed: "approval",
      ...(seconds > 0 ? { answered: now - seconds * 1000 } : {}),
      ended: now,
      seconds,
      outcome,
      sparks: Math.round((Math.max(seconds, 60) / 60) * CALL_SPARKS_PER_MINUTE * 0.6),
      ...more,
    });
  switch (state) {
    case "refused":
      return {
        call: frameOf(script, now, { state: "refused", reason: "hours", script: "Hi, this is Carla Mendes. I’d like to book every-other-week pool cleaning." }),
        lines: [],
      };
    case "approving":
      return { call: frameOf(script, now, { state: "approving" }), lines: [] };
    case "declined":
      return { call: frameOf(script, now, { state: "declined" }), lines: [] };
    case "ringing":
      return { call: frameOf(script, now, { state: "ringing", placed: "approval" }), lines: [] };
    case "transcendence":
      return { call: frameOf(script, now, { state: "live", placed: "envelope", answered }), lines: linesUpTo(script, 3) };
    case "live": {
      const lines = linesUpTo(script, 3);
      const next = script.lines[3] as Extract<ScriptLine, { speaker: string }>;
      const words = next.text.split(" ").slice(0, 4).join(" ");
      return {
        call: frameOf(script, now, { state: "live", placed: "approval", answered }),
        lines: [...lines, { id: lines.length + 1, speaker: "sylo", kind: "said", text: words, at: 84_000, final: false }],
      };
    }
    case "asking":
      return {
        call: frameOf(script, now, {
          state: "asking",
          placed: "approval",
          answered,
          ask: { id: 1, cardId: SAMPLE_CARD_ID, question: ask?.ask ?? "Which works?", options: [...(ask?.options ?? [])], until: now + 72_000 },
        }),
        lines: linesUpTo(script, askAt(script)),
      };
    case "done":
      return { call: ended("done", 142, { summary: "Dana will email a quote by Friday.", facts: ["Quote by email, by Friday"] }), lines: linesUpTo(script, 4) };
    case "booked":
      return {
        call: ended("booked", script === POOL_CALL ? POOL_CALL_SECONDS : 222, {
          summary: script.outcome.summary,
          facts: ["First visit Thu, Oct 15 at 9 AM", ...script.outcome.facts.slice(1)],
          asks: [{ id: 1, question: ask?.ask ?? "Which works?", status: "answered", answer: "Thursday 9 AM" }],
        }),
        lines: linesUpTo(script, script.lines.length),
      };
    case "failed":
      return { call: ended("failed", 18, { summary: "The line dropped before Dana could check the calendar." }), lines: linesUpTo(script, 2) };
    case "voicemail":
      return { call: ended("voicemail", 34, { summary: "Left a voicemail asking BlueWave to call Carla back." }), lines: [] };
    case "no_answer":
      return { call: ended("no_answer", 0), lines: [] };
    case "busy":
      return { call: ended("busy", 0), lines: [] };
    case "sparks":
      return { call: ended("sparks", 96, { facts: ["$140 a visit, chemicals included"] }), lines: linesUpTo(script, 5) };
    case "you":
      return { call: ended("you", 51), lines: linesUpTo(script, 3) };
  }
}

// --- the engine ---------------------------------------------------------------------------------------------------------------------------

let timers: ReturnType<typeof setTimeout>[] = [];
let queue: ScriptLine[] = [];
let script: CallScript = POOL_CALL;
let held: HeldCall | null = null;
let nextLine = 1;
let askTimer: ReturnType<typeof setTimeout> | undefined;
let asked: { readonly step: Extract<ScriptLine, { ask: string }>; readonly id: number } | null = null;
let answers: NonNullable<CallFrame["asks"]> = [];
let claimed = false;

/** Dev only: how fast the sample plays (`/call?pace=0.5` half speed, for a long walkthrough). */
let pace = 1;
export function setCallPace(p: number) {
  if (__DEV__) pace = p > 0 ? p : 1;
}

function after(ms: number, run: () => void) {
  timers.push(setTimeout(run, ms / pace));
}

function stopEngine() {
  for (const timer of timers) clearTimeout(timer);
  timers = [];
  clearTimeout(askTimer);
}

function show(next: HeldCall) {
  held = next;
  useCall.getState().put("sample", [next]);
}

function setCall(more: Partial<CallFrame>) {
  if (!held) return;
  show({ ...held, call: { ...held.call, ...more } as CallFrame });
}

function elapsed(): number {
  return held?.call.answered === undefined ? 0 : Date.now() - held.call.answered;
}

function putLine(line: Omit<CallLine, "at"> & { at?: number }) {
  if (!held) return;
  const { id, speaker, kind, text, final } = line;
  const lines = withLine(held.lines, {
    type: "call_line",
    callId: SAMPLE_CALL_ID,
    id,
    speaker,
    kind,
    ...(text === undefined ? {} : { text }),
    at: line.at ?? elapsed(),
    final,
  });
  show({ ...held, lines });
}

/** Say the next step: a pause, then your Sylo's words one at a time (interim, then final), or theirs whole. */
function next() {
  const step = queue.shift();
  if (!step) return finish("booked");
  if ("ask" in step) {
    after(step.pause, () => openAsk(step));
    return;
  }
  after(step.pause, () => say(step.speaker, step.text, step.filler ? "filler" : "said", next));
}

function say(speaker: "sylo" | "them", text: string, kind: "said" | "filler", then: () => void) {
  const id = nextLine++;
  const at = elapsed();
  if (speaker === "them" || kind === "filler") {
    after(text.split(" ").length * WORD_MS, () => {
      putLine({ id, speaker, kind, text, at, final: true });
      then();
    });
    return;
  }
  const words = text.split(" ");
  const step = (shown: number) => {
    putLine({ id, speaker, kind, text: words.slice(0, shown).join(" "), at, final: false });
    if (shown < words.length) return after(WORD_MS, () => step(shown + 1));
    after(WORD_MS, () => {
      putLine({ id, speaker, kind, text, at, final: true });
      then();
    });
  };
  step(1);
}

function openAsk(step: Extract<ScriptLine, { ask: string }>) {
  const id = answers.length + 1;
  asked = { step, id };
  setCall({ state: "asking", ask: { id, cardId: SAMPLE_CARD_ID, question: step.ask, options: [...step.options], until: Date.now() + ASK_WAIT_MS / pace } });
  askTimer = setTimeout(() => settleAsk(undefined), ASK_WAIT_MS / pace);
}

function settleAsk(answer: string | undefined) {
  if (!asked || !held) return;
  clearTimeout(askTimer);
  const { step, id } = asked;
  asked = null;
  answers = [
    ...answers,
    answer === undefined ? { id, question: step.ask, status: "timed_out" as const } : { id, question: step.ask, status: "answered" as const, answer },
  ];
  const { ask: _done, ...rest } = held.call;
  show({ ...held, call: { ...rest, state: "live" } as CallFrame });
  const words = answer === undefined ? step.noAnswer : step.answered.replace("{answer}", answer.replace(/[.?!]+$/, ""));
  after(500, () => say("sylo", words, "said", next));
}

function finish(outcome: "booked" | "you") {
  stopEngine();
  queue = [];
  if (!held) return;
  const seconds = Math.round(elapsed() / 1000);
  const { ask: _ask, ...rest } = held.call;
  const booked = outcome === "booked";
  show({
    ...held,
    call: {
      ...rest,
      state: "ended",
      ended: Date.now(),
      seconds,
      outcome,
      ...(booked ? { summary: script.outcome.summary, facts: [...script.outcome.facts] } : {}),
      ...(answers.length > 0 ? { asks: answers } : {}),
      sparks: Math.round((Math.max(seconds, 60) / 60) * CALL_SPARKS_PER_MINUTE * 0.6),
    } as CallFrame,
  });
}

const sampleDriver: CallDriver = {
  note: (_callId, text) => {
    if (!held || held.call.state === "ended") return;
    putLine({ id: nextLine++, speaker: "you", kind: "note", text, final: true });
    // your Sylo takes it up at its next turn, in its own words; the other side answers it briefly
    const at = queue.findIndex((step) => "speaker" in step && step.speaker === "sylo");
    const ask: ScriptLine = { speaker: "sylo", pause: 700, text: `One more thing from Carla: ${lowerFirst(text.replace(/[.?!]+$/, ""))}?` };
    const reply: ScriptLine = { speaker: "them", pause: 900, text: "Sure, I’ve made a note of that for her." };
    queue.splice(at < 0 ? queue.length : at, 0, ask, reply);
  },
  end: () => {
    if (!held) return;
    const state = held.call.state;
    if (state === "starting" || state === "ringing") return finish("you");
    if (state === "ended") return;
    // your Sylo never just drops the line on someone: it says goodbye, then hangs up
    stopEngine();
    asked = null;
    queue = [];
    after(400, () => say("sylo", "Sorry, I have to go now. Thanks for your time, goodbye.", "said", () => after(600, () => finish("you"))));
  },
  listen: (_callId, on) => {
    // the sample has no audio: the control still holds its state
    useCall.getState().setListening(on ? "on" : "off");
  },
  answer: (_callId, answer: AskAnswer) => {
    // the sample holds one question at a time, as the chat does
    if (asked === null || asked.id !== answer.ask) return false;
    settleAsk("reply" in answer ? answer.reply : answer.words);
    return true;
  },
};

/** The sample's calls are driven here from the first dev route that plays one, for as long as the app runs. */
function claim() {
  if (claimed) return;
  claimed = true;
  driveCalls("sample", sampleDriver);
}

/** Dials the sample call (dev only); one at a time. */
export function startSample(id = "pool") {
  if (!__DEV__) return;
  const chosen = CALL_SCRIPTS[id];
  if (!chosen || (held && held.call.state !== "ended")) return;
  claim();
  stopEngine();
  script = chosen;
  queue = [...chosen.lines];
  nextLine = 1;
  answers = [];
  asked = null;
  show({ call: frameOf(chosen, Date.now(), { state: "starting", placed: "approval", opened: Date.now() }), lines: [] });
  useCall.getState().open(SAMPLE_CALL_ID);
  after(400, () => setCall({ state: "ringing" }));
  after(RING_MS, () => {
    setCall({ state: "live", answered: Date.now() });
    next();
  });
}

/** Lays the sample call out at one moment and holds it there (dev only): the chat's dev states and the call screen's headless shots. */
export function placeSample(state: SampleState) {
  if (!__DEV__) return;
  claim();
  stopEngine();
  script = POOL_CALL;
  const laid = sampleAt(state, Date.now());
  held = laid;
  nextLine = laid.lines.length + 1;
  answers = [...(laid.call.asks ?? [])];
  const askIndex = askAt(POOL_CALL);
  if (state === "asking") {
    asked = { step: POOL_CALL.lines[askIndex] as Extract<ScriptLine, { ask: string }>, id: 1 };
    queue = POOL_CALL.lines.slice(askIndex + 1);
  } else {
    asked = null;
    queue = laid.call.state === "ended" ? [] : POOL_CALL.lines.slice(3);
  }
  useCall.getState().put("sample", [laid]);
  useCall.getState().open(SAMPLE_CALL_ID);
}

/** The sample's asks so far and how each went: what a dev route closes the ask's choice card with. */
export function sampleAsks(): NonNullable<CallFrame["asks"]> {
  return answers;
}

function lowerFirst(s: string) {
  return s.charAt(0).toLowerCase() + s.slice(1);
}

// Dev only: the call screen's layout script (apps/app/scripts/call-layout) swaps the calls on screen the way a call ending does.
if (typeof __DEV__ !== "undefined" && __DEV__) (globalThis as { __callDev?: unknown }).__callDev = { useCall, sampleAt };
