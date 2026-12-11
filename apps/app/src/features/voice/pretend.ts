/**
 * The sample-data build's voice: there is no Sylo to hear a take, so a pretend one does. A take is kept in memory as a clip (played back from
 * there), its bubble shows "sending", and a beat later the words land as the transcript and the scripted chat goes on from them. A shipped
 * app has no sample-data switch (api/config.ts), so none of this runs in it.
 */
import { MOCK } from "@/api";
import { newId } from "@/core/platform/random";
import { useChat } from "@/features/chat/store";

import type { HandedTake, TakeWriting } from "./controller";
import { voiceClips } from "./link";

/** What the pretend Sylo hears, in turn: things a person says to the one they text. */
export const PRETEND_HEARD = [
  "Can you move my dentist appointment to Thursday morning, and let Mira know?",
  "Remind me to renew the car insurance before the end of the month.",
  "What did I say I wanted to cook this weekend?",
  "I’m running about ten minutes late. Can you tell the group?",
] as const;

const HEARD_AFTER_MS = 900;
let heard = 0;

/** A take, pretend-heard: its bubble now, its words a beat later. */
export function pretendTake(take: HandedTake): void {
  if (!MOCK) return;
  const id = `u-voice-${newId()}`;
  const clip = `local:${id}`;
  const at = Date.now();
  voiceClips.put(clip, { bytes: take.bytes, format: take.format });
  useChat.setState((s) => ({
    items: [...s.items, { kind: "user", id, text: "", at, delivery: "sending", voice: { ms: take.ms, local: { phase: "sending" } } }],
  }));
  setTimeout(() => {
    const text = PRETEND_HEARD[heard++ % PRETEND_HEARD.length] as string;
    useChat.getState().send(text, { id, at, voice: { ms: take.ms, clip } });
  }, HEARD_AFTER_MS);
}

/** A take, pretend-written down: its words a beat later, for the composer. */
export function pretendWrite(_take: HandedTake): TakeWriting {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const result = new Promise<{ ok: true; text: string }>((resolve) => {
    timer = setTimeout(() => resolve({ ok: true, text: PRETEND_HEARD[heard++ % PRETEND_HEARD.length] as string }), HEARD_AFTER_MS);
  });
  return { result, cancel: () => clearTimeout(timer) };
}

/**
 * A clip to play in the sample chat's seeded voice messages: a quiet two-tone phrase of `ms`, as a 16-bit mono WAV. It says nothing, and is
 * only there so the play button has something to play.
 */
export function pretendClip(ms: number): Uint8Array {
  const rate = 8000;
  const samples = Math.round((rate * ms) / 1000);
  const out = new Uint8Array(44 + samples * 2);
  const view = new DataView(out.buffer);
  const text = (at: number, word: string) => {
    for (let i = 0; i < word.length; i++) view.setUint8(at + i, word.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    // syllables: a slow pulse over a soft tone that drifts, so it sounds like someone murmuring rather than a beep
    const pulse = Math.max(0, Math.sin(t * 9)) ** 1.5;
    const tone = Math.sin(2 * Math.PI * (180 + 40 * Math.sin(t * 2.3)) * t) + 0.4 * Math.sin(2 * Math.PI * 360 * t);
    view.setInt16(44 + i * 2, Math.round(tone * pulse * 5000), true);
  }
  return out;
}
