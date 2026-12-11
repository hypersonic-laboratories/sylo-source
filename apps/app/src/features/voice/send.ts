import { useSyncExternalStore } from "react";

import { MOCK } from "@/api";
import { isLive, liveChat, subscribeLive } from "@/features/chat/live-chat";

import type { HandedTake, TakeWriter } from "./controller";
import { keptTranscribes, useVoiceKept } from "./kept";
import { transcripts, voiceDesk } from "./link";
import { pretendTake, pretendWrite } from "./pretend";

/** Whether voice messages can be sent from this build now: a live chat that takes them, or the sample chat, which pretends. */
export function canSendVoice(): boolean {
  return !isLive() || liveChat()?.chat.takesVoice === true;
}

/** A finished take goes to your Sylo: its bubble shows at once. In the sample-data build a pretend one answers. */
export function sendTake(take: HandedTake): void {
  if (!isLive()) {
    pretendTake(take);
    return;
  }
  voiceDesk.add(take, liveChat()?.thread ?? null);
}

/**
 * What the stop button does with a take: have your Sylo write it down, for the composer (client protocol, rule 789). Only where it can: a live
 * chat whose Sylo does it now, or the sample chat, which pretends. Otherwise stop keeps the take in hand, as it did before.
 */
export const takeWriter: TakeWriter = {
  available: () => (isLive() ? liveChat()?.chat.transcribesVoice === true : MOCK),
  write: (take) => (isLive() ? transcripts.write(take, liveChat()?.thread ?? null) : pretendWrite(take)),
};

/**
 * What the mic paints. Once your Sylo's welcome has come on this run, its word is the whole truth (what `takeWriter.available` reads). Before it, which on a
 * page opened straight on is a few seconds, the last welcome's word kept on this device (./kept.ts), so the mic is there at the first frame and the welcome only
 * corrects it. A take made before the welcome stays in hand until it can be written down, as it did when the mic was not drawn yet.
 */
function micShown(): boolean {
  if (!isLive()) return MOCK || keptTranscribes();
  const chat = liveChat()?.chat;
  return chat?.serverMinor === undefined ? keptTranscribes() : chat.transcribesVoice;
}

/** Keeps what the welcome said, for the next launch's first frame. Only an open connection's word: a connection that is down says nothing about what your Sylo does. */
function learn(): void {
  const chat = liveChat()?.chat;
  if (chat?.online === true && chat.serverMinor !== undefined) useVoiceKept.getState().keep(chat.transcribesVoice);
}

/** Calls `listener` when the linked chat changes, when a chat links or lets go (then it follows the new one), and when the kept word comes back from the cache. */
function watchWriter(listener: () => void): () => void {
  const hear = () => {
    learn();
    listener();
  };
  let off = liveChat()?.chat.subscribe(hear);
  const unlink = subscribeLive(() => {
    off?.();
    off = liveChat()?.chat.subscribe(hear);
    hear();
  });
  const unkeep = useVoiceKept.subscribe((state, before) => {
    if (state.kept !== before.kept) listener();
  });
  learn();
  return () => {
    unlink();
    unkeep();
    off?.();
  };
}

/**
 * Whether the mic shows, as the screen reads it. The chat links, and your Sylo's welcome says it writes takes down, after the first render of a page opened
 * straight on: read once at render, the mic stayed hidden until something else drew the screen; so it is painted from the last welcome's word at once (`micShown`),
 * and follows the live one. This is the one reader React code uses (`takeWriter.available` is for callers outside React, and is the live truth only).
 */
export function useTranscribesVoice(): boolean {
  return useSyncExternalStore(watchWriter, micShown, micShown);
}
