/**
 * Dev states for voice messages (/chat?state=voice…): the bubbles a person's voice makes, on the sample chat. Played from a pretend clip
 * (a quiet murmur, not speech); the words are what the transcript would say.
 */

import { voiceClips } from "@/features/voice/link";
import type { SentFailure } from "@/features/voice/phrases";
import { pretendClip } from "@/features/voice/pretend";
import { type UserItem, useChat } from "../store";
import type { DevStates, LabRoute } from "./types";

const NOW = () => Date.now();

function voiceRow(id: string, text: string, voice: NonNullable<UserItem["voice"]>, at: number, delivery?: UserItem["delivery"]): UserItem {
  return { kind: "user", id, text, at, ...(delivery ? { delivery } : null), voice };
}

function playable(id: string, ms: number): { ms: number; clip: string } {
  const clip = `local:${id}`;
  voiceClips.put(clip, { bytes: pretendClip(ms), format: "wav" });
  return { ms, clip };
}

function put(rows: UserItem[]) {
  useChat.setState((s) => ({ items: [...s.items, ...rows] }));
}

const failed = (code: SentFailure, again: boolean) => ({ ms: 4300, local: { phase: "failed" as const, code, again } });

export const DEV: DevStates = {
  voice: () => {
    const at = NOW() - 60_000;
    put([
      voiceRow("dev-voice-1", "Can you move my dentist appointment to Thursday morning, and let Mira know?", playable("dev-voice-1", 7400), at),
      voiceRow("dev-voice-2", "Remind me to renew the car insurance before the end of the month.", { ms: 5100 }, at + 20_000),
      voiceRow("dev-voice-6", "Log in to example.com, my password is [password kept out of the chat]", { ms: 6300 }, at + 40_000),
    ]);
  },
  "voice-states": () => {
    const at = NOW() - 120_000;
    put([
      voiceRow("dev-voice-1", "Can you move my dentist appointment to Thursday morning, and let Mira know?", playable("dev-voice-1", 7400), at),
      voiceRow("dev-voice-3", "", { ms: 3200, local: { phase: "sending" } }, at + 20_000, "sending"),
      voiceRow("dev-voice-4", "", failed("offline", true), at + 40_000, "not_sent"),
      voiceRow("dev-voice-5", "", failed("nothing_heard", false), at + 60_000, "not_sent"),
    ]);
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=voice", label: "voice · three voice messages: one plays (a quiet murmur), one is the words alone, one had a password cut out" },
  { href: "/chat?state=voice-states", label: "voice · a playable one, one sending, one that couldn’t send (Send again), one nothing was heard in" },
];
