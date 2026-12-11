/**
 * What the composer's voice parts share while a take is on: the pill replaces the field, and the note over the capsule says why a take did
 * not go. The pill and the note are drawn apart (./VoiceRow.tsx, ./VoiceNote.tsx), so the take's phase and failure are read from here.
 */
import { create } from "zustand";

import type { VoicePhase } from "./controller";
import type { SentFailure, TakeFailure } from "./phrases";

export type VoiceUi = {
  phase: VoicePhase;
  failure: TakeFailure | undefined;
  /** Why the take in hand was not written down, in `stopped`: the note offers to try again. */
  unwritten: SentFailure | undefined;
  /** Asks for the words of the take in hand again; closes the note about them. */
  writeAgain: () => void;
  dismissUnwritten: () => void;
  /** Clears a failure: the take's controller sets it, so the note that shows the failure can close it. */
  dismiss: () => void;
};

export const useVoiceUi = create<VoiceUi>()(() => ({
  phase: "idle",
  failure: undefined,
  unwritten: undefined,
  writeAgain: () => {},
  dismissUnwritten: () => {},
  dismiss: () => {},
}));

/** A take is on: the microphone is opening or open, the take is being written down, stopped in hand, or being handed over. The pill stands in for the field. */
export const isLive = (phase: VoicePhase): boolean =>
  phase === "requesting" || phase === "recording" || phase === "writing" || phase === "stopped" || phase === "sending";
