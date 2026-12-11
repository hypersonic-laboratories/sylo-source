/**
 * The kept calls a dev build shows (there is no Sylo to keep any on a device alone): six calls in the protocol's own shapes (`calls_page`,
 * `call_record` and its recording parts, `call_settings`, `voice_clone`, `envelope`), so the Calls list, a call's detail and its player,
 * Phone calls, Your voice and Autonomy's Transcendence part run on exactly what your Sylo sends them. Dev routes alone start it; a release
 * build never does (`__DEV__`).
 *
 *   startSampleCalls("ready")       // the history read, settings at their defaults, no voice, no envelope
 *   startSampleCalls("offline")     // every read told offline
 *
 * The recordings are made here: a soft tone on the side that speaks (the business left, your Sylo right) for as long as each line, silence
 * between, a gap where the sample's stream was "lost", and in one call a part that doesn't open, so every state of the player shows.
 */
import { encodeMulawSample, MULAW_SILENCE } from "@sylo/call/mulaw";
import type { CallPart, CallRef, CallSettings, CallSettingsFrame, EnvelopeFrame, RecordLine, VoiceCloneFrame } from "@sylo/protocol/client/call";
import { DEFAULT_CALL_SETTINGS, VOICE_UNDO_MS } from "@sylo/protocol/client/call";
import type { CallRecord } from "@sylo/protocol/client/call-kept";

import type { PlayedPart } from "@/core/calls/recording";
import { SAMPLE_CALL_ID } from "../call/sample";
import { POOL_CALL, POOL_CALL_SECONDS } from "../call/script";
import { withRecordPage } from "./history";
import { type CallsDriver, useCalls } from "./store";

/** The moments the sample can be laid out at, for the dev routes. */
export const SAMPLE_CALLS_STATES = [
  "ready",
  "empty",
  "loading",
  "offline",
  "locked",
  "more",
  "own",
  "picked",
  "deleting",
  "envelope",
  "expired",
  "changed",
  "refused",
  "allowed",
] as const;
export type SampleCallsState = (typeof SAMPLE_CALLS_STATES)[number];

const MIN = 60_000;
const DAY = 86_400_000;
/** How long the sample takes to answer, as a quick connection would. */
const ANSWER_MS = 350;
const PART_BYTES_PER_MS = 16;
/** The silence after a call's last line, before the hang-up. */
const HEARD_TAIL_MS = 6000;
const SAMPLE_RATE = 8000;

type SampleCall = { readonly ref: CallRef; readonly record: CallRecord; readonly broken?: string };

/** Lines said one after another, `gap` ms apart, each its words' length at an easy pace. */
function spoken(lines: readonly { speaker: "them" | "sylo" | "you"; kind?: RecordLine["kind"]; text?: string; lengthMs?: number }[]): RecordLine[] {
  let at = 600;
  return lines.map((line, index) => {
    const kind = line.kind ?? (line.speaker === "you" ? "note" : "said");
    const out: RecordLine =
      kind === "gap"
        ? { id: index + 1, speaker: "sylo", kind, at, lengthMs: line.lengthMs ?? 4000 }
        : { id: index + 1, speaker: line.speaker, kind, text: line.text ?? "", at };
    at += kind === "gap" ? (line.lengthMs ?? 4000) : kind === "note" ? 2500 : 4200 + (line.text ?? "").split(" ").length * 380;
    return out;
  });
}

/** The six kept calls, laid out around `now`. */
export function sampleCalls(now: number): SampleCall[] {
  const said = (from: number, to?: number) =>
    POOL_CALL.lines.slice(from, to).flatMap((line) => ("text" in line && line.filler !== true ? [{ speaker: line.speaker, text: line.text }] : []));
  const pool = spoken([
    ...said(0, 5),
    { speaker: "you", text: "Ask if they do saltwater pools" },
    { speaker: "sylo", kind: "filler", text: "One moment, let me check." },
    { speaker: "sylo", kind: "gap", lengthMs: 4200 },
    ...said(7),
  ]);
  // the recording runs to the call's one length, as a real one does until the hang-up
  const poolEnd = POOL_CALL_SECONDS * 1000;
  const gapLine = pool.find((line) => line.kind === "gap");
  const gapFrom = gapLine?.at ?? 60_000;
  const gapTo = gapFrom + (gapLine?.lengthMs ?? 4000);
  const dental = spoken([
    { speaker: "them", text: "Bloor Dental, how can I help?" },
    {
      speaker: "sylo",
      text: "Hi, this is Sylo, an AI calling for Carla Mendes. This call is recorded and transcribed. Is there an opening for a cleaning next week?",
    },
    { speaker: "them", text: "We have Tuesday at 10 or Wednesday at 3." },
    { speaker: "sylo", kind: "press", text: "2" },
    { speaker: "sylo", text: "Tuesday at 10, please. Does her plan cover it?" },
    { speaker: "them", text: "It does. She’s all set for Tuesday." },
  ]);
  const dentalEnd = (dental.at(-1)?.at ?? 0) + HEARD_TAIL_MS;
  const vm = spoken([
    { speaker: "sylo", text: "Hi, this is Sylo, an AI calling for Carla Mendes about a quote for gutter cleaning. Please call her back. Thank you." },
  ]);
  const vmEnd = (vm.at(-1)?.at ?? 0) + 4000;
  const call = (
    callId: string,
    name: string,
    number: string,
    topic: string,
    opened: number,
    outcome: CallRef["outcome"],
    lines: RecordLine[],
    parts: CallPart[],
    more: Partial<CallRecord> = {},
  ): SampleCall => {
    const heard = lines.length === 0 ? 0 : (lines.at(-1)?.at ?? 0) + HEARD_TAIL_MS;
    const recorded = parts.reduce((end, part) => Math.max(end, part.offsetMs + part.lengthMs), 0);
    const seconds = callId === SAMPLE_CALL_ID ? POOL_CALL_SECONDS : Math.ceil(Math.max(heard, recorded) / 1000);
    return {
      ref: { callId, name, topic, opened, seconds, outcome, audio: parts.length > 0 },
      record: {
        callId,
        name,
        number,
        topic,
        voice: "hazel",
        opened,
        ...(seconds > 0 ? { answered: opened + 6000 } : {}),
        seconds,
        outcome,
        placed: "approval",
        lines,
        more: false,
        parts,
        ...more,
      },
    };
  };
  const part = (id: string, offsetMs: number, lengthMs: number): CallPart => ({ id, blob: `blob-${id}`, scope: "conversation", offsetMs, lengthMs });
  return [
    call(
      SAMPLE_CALL_ID,
      POOL_CALL.name,
      POOL_CALL.number,
      POOL_CALL.topic,
      now - 25 * MIN,
      "booked",
      pool,
      [part("pool-1", 0, gapFrom), part("pool-2", gapTo, poolEnd - gapTo)],
      {
        summary: POOL_CALL.outcome.summary,
        facts: ["First visit Thu, Oct 15 at 9 AM", ...POOL_CALL.outcome.facts.slice(1)],
        asks: [
          {
            id: 1,
            question: "BlueWave can start Thursday the 15th at 9 AM or Friday the 16th at 2 PM. Which works?",
            status: "answered",
            answer: "Thursday 9 AM",
          },
        ],
      },
    ),
    call("sample-dental", "Bloor Dental", "+14165550118", "Dental cleaning", now - 3 * 60 * MIN, "booked", dental, [part("dental-1", 0, dentalEnd)], {
      summary: "Cleaning booked for Tuesday at 10 AM. Covered by her plan.",
      facts: ["Tue, Oct 27 at 10 AM", "Covered by her plan"],
    }),
    {
      ...call("sample-gutters", "Clearline Gutters", "+16475550142", "Gutter cleaning quote", now - DAY - 2 * 60 * MIN, "voicemail", vm, [
        part("gutters-1", 0, vmEnd),
        part("gutters-2", vmEnd + 1500, 3000),
      ]),
      broken: "gutters-2",
    },
    call("sample-movers", "Two Hands Movers", "+19055550166", "Moving quote", now - 2 * DAY, "no_answer", [], []),
    call(
      "sample-library",
      "Toronto Public Library",
      "+14165550123",
      "Renew a book",
      now - 4 * DAY,
      "done",
      spoken([{ speaker: "them", text: "Your book is renewed until November 12." }]),
      [],
      {
        summary: "Renewed until Nov 12.",
      },
    ),
    call("sample-vet", "Riverdale Vet", "+14165550199", "Vaccine reminder", now - 9 * DAY, "you", spoken([{ speaker: "them", text: "Please hold." }]), []),
  ];
}

/** A part's audio: a soft tone on the speaking side for each line in it, silence elsewhere (stereo µ-law, the business left, your Sylo right). */
function partAudio(lines: readonly RecordLine[], place: CallPart): Uint8Array {
  const audio = new Uint8Array(place.lengthMs * PART_BYTES_PER_MS).fill(MULAW_SILENCE);
  const said = lines.filter((line) => line.kind === "said" || line.kind === "filler");
  said.forEach((line, index) => {
    const end = Math.min(said[index + 1]?.at ?? line.at + 6000, line.at + 1200 + (line.text ?? "").split(" ").length * 380) - 300;
    const from = Math.max(line.at, place.offsetMs);
    const to = Math.min(end, place.offsetMs + place.lengthMs);
    const channel = line.speaker === "them" ? 0 : 1;
    const pitch = line.speaker === "them" ? 196 : 262;
    for (let ms = from; ms < to; ms += 1) {
      for (let s = 0; s < SAMPLE_RATE / 1000; s += 1) {
        const t = (ms - line.at) / 1000 + s / SAMPLE_RATE;
        const swell = Math.min(1, (to - ms) / 120, (ms - from) / 120) * (0.6 + 0.4 * Math.sin(t * 9));
        const frame = ((ms - place.offsetMs) * (SAMPLE_RATE / 1000) + s) * 2 + channel;
        if (frame < audio.length) audio[frame] = encodeMulawSample(Math.sin(2 * Math.PI * pitch * t) * 5000 * swell);
      }
    }
  });
  return audio;
}

/** The sample's settings, voice and envelope for a state. */
function startingChoices(state: SampleCallsState, now: number): { settings: CallSettingsFrame; voice: VoiceCloneFrame; envelope: EnvelopeFrame } {
  const own = state === "own" || state === "deleting";
  // the numbers a person allows (client protocol, rule 919), the fictional 555-01xx ones
  const allowed = [
    { number: "+14165550118", label: "Mum", agreed: now - 3 * DAY },
    { number: "+16475550142", label: "Sam (test phone)", agreed: now - DAY },
  ];
  // picked: a voice past its family's first, as only a client of minor 100 is told
  const settings: CallSettings = {
    ...DEFAULT_CALL_SETTINGS,
    ...(own ? { voice: "own" as const } : state === "picked" ? { voice: "linden" as const } : {}),
    ...(state === "allowed" ? { allowed } : {}),
  };
  const voice: VoiceCloneFrame =
    state === "deleting"
      ? { type: "voice_clone", state: "deleting", at: now - 2 * DAY, until: now + VOICE_UNDO_MS }
      : own
        ? { type: "voice_clone", state: "ready", at: now - DAY }
        : { type: "voice_clone", state: "none" };
  const caps = { perDay: 3, minutes: 10, own: false, share: false };
  const envelope: EnvelopeFrame =
    state === "envelope"
      ? { type: "envelope", state: "active", version: 1, at: now - DAY, expires: now + 89 * DAY, call: caps, used: 1 }
      : state === "expired"
        ? { type: "envelope", state: "expired", version: 1, at: now - 91 * DAY, expires: now - DAY, call: caps }
        : { type: "envelope", state: "none", version: 0 };
  return { settings: { type: "call_settings", version: 2, at: now - 5 * DAY, settings }, voice, envelope };
}

let running: { state: SampleCallsState; driver: CallsDriver } | undefined;

/** Puts the sample in the calls store, laid out at `state`; again with another state starts it afresh. A dev build's alone. */
export function startSampleCalls(state: SampleCallsState): void {
  if (!__DEV__) return;
  if (running?.state === state && useCalls.getState().driver === running.driver) return;
  const now = Date.now();
  let calls = sampleCalls(now);
  const choices = startingChoices(state, now);
  let settings = choices.settings;
  let voice = choices.voice;
  let envelope = choices.envelope;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const later = (ms: number, run: () => void) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (useCalls.getState().driver === driver) run();
    }, ms);
    timers.add(timer);
  };
  const store = useCalls.getState;
  const unreadable = state === "offline" || state === "locked" || state === "refused";
  const status = state === "offline" ? "offline" : state === "locked" ? "locked" : "refused";
  const driver: CallsDriver = {
    list: (before) => {
      if (state === "loading") return;
      if (unreadable) return later(ANSWER_MS, () => store().heardListProblem(status));
      const kept = state === "empty" ? [] : calls.map((each) => each.ref).filter((ref) => before === undefined || ref.opened < before);
      const page = state === "more" ? kept.slice(0, 3) : kept;
      later(ANSWER_MS, () => store().heardPage({ calls: page, more: page.length < kept.length }));
    },
    get: (callId) => {
      if (state === "loading") return;
      if (unreadable) return later(ANSWER_MS, () => store().heardRecordProblem(callId, status));
      const found = calls.find((each) => each.ref.callId === callId);
      later(ANSWER_MS, () => {
        if (found === undefined) return store().heardRecordProblem(callId, "gone");
        store().heardRecord(withRecordPage({ status: "loading", whole: false }, found.record).view);
      });
    },
    delete: (callId) =>
      later(ANSWER_MS, () => {
        calls = calls.filter((each) => each.ref.callId !== callId);
        store().heardGone(callId);
      }),
    openRecording: async (callId, parts) => {
      const found = calls.find((each) => each.ref.callId === callId);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const played: PlayedPart[] = parts.map((part) =>
        found?.broken === part.id
          ? { place: { id: part.id, offsetMs: part.offsetMs, lengthMs: part.lengthMs }, audio: new Uint8Array(), problem: "unopened" }
          : { place: { id: part.id, offsetMs: part.offsetMs, lengthMs: part.lengthMs }, audio: partAudio(found?.record.lines ?? [], part) },
      );
      return { ok: true, recording: { parts: played, missing: played.filter((each) => each.problem !== undefined).length } };
    },
    setSettings: (version, next) =>
      later(ANSWER_MS, () => {
        if (state === "changed" && version === settings.version) {
          settings = { ...settings, version: settings.version + 1, at: Date.now(), settings: { ...(settings.settings ?? DEFAULT_CALL_SETTINGS), hold: 8 } };
          store().heardSettings(settings, true);
          return store().heardSettingsAnswer("refused", "changed");
        }
        if (next.voice === "own" && voice.state !== "ready") return store().heardSettingsAnswer("refused", "no_voice");
        settings = { type: "call_settings", version: settings.version + 1, at: Date.now(), settings: next };
        store().heardSettings(settings, true);
        store().heardSettingsAnswer("done");
      }),
    putVoice: async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      later(ANSWER_MS, () => {
        voice = { type: "voice_clone", state: "checking" };
        store().heardVoice(voice);
        store().heardVoiceProblem(undefined);
      });
      later(2400, () => {
        voice = { type: "voice_clone", state: "making" };
        store().heardVoice(voice);
      });
      later(4800, () => {
        voice = state === "refused" ? { type: "voice_clone", state: "failed" } : { type: "voice_clone", state: "ready", at: Date.now() };
        store().heardVoice(voice);
      });
      return { ok: true };
    },
    deleteVoice: () =>
      later(ANSWER_MS, () => {
        const at = voice.at ?? Date.now();
        voice = { type: "voice_clone", state: "deleting", at, until: Date.now() + VOICE_UNDO_MS };
        store().heardVoice(voice);
        store().heardVoiceProblem(undefined);
        later(VOICE_UNDO_MS, () => {
          if (voice.state !== "deleting") return;
          voice = { type: "voice_clone", state: "none" };
          store().heardVoice(voice);
          if (settings.settings?.voice === "own") {
            settings = { ...settings, version: settings.version + 1, at: Date.now(), settings: { ...settings.settings, voice: "aster" } };
            store().heardSettings(settings, true);
          }
        });
      }),
    restoreVoice: () =>
      later(ANSWER_MS, () => {
        if (voice.state !== "deleting") return store().heardVoiceProblem("There’s no voice to change.");
        voice = { type: "voice_clone", state: "ready", at: voice.at ?? Date.now() };
        store().heardVoice(voice);
        store().heardVoiceProblem(undefined);
      }),
    setEnvelope: async (caps) => {
      await new Promise((resolve) => setTimeout(resolve, caps === undefined ? 0 : 500));
      later(ANSWER_MS, () => {
        const version = envelope.version + 1;
        envelope =
          caps === undefined
            ? { type: "envelope", state: "none", version, at: Date.now() }
            : { type: "envelope", state: "active", version, at: Date.now(), expires: Date.now() + 90 * DAY, call: caps, used: 0 };
        store().heardEnvelope(envelope);
        store().heardEnvelopeProblem(undefined);
      });
      return { ok: true };
    },
  };
  for (const timer of timers) clearTimeout(timer);
  running = { state, driver };
  store().drive(driver);
  if (!unreadable && state !== "loading") {
    store().heardSettings(settings, true);
    store().heardVoice(voice);
    store().heardEnvelope(envelope);
  }
}

/** Whether the calls the screens show are the dev build's sample. */
export function isSampleCalls(): boolean {
  return running !== undefined && useCalls.getState().driver === running.driver;
}
