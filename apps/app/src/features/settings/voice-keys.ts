/**
 * The arrow keys on the voices, on the web: one radio group of the twelve (and your own voice once it is made), roving focus.
 *
 *   const move = voiceArrow({ key, targetId: e.target.id, ids, disabled });   // undefined: not ours, leave the key alone
 *   // move: { next: "hazel", tab: 0, focusId: "phone-voice-hazel" }
 *
 * An arrow acts only when focus is on a voice (a tile, or your own voice's row): on the family tabs, Hear or Delete it keeps its own job
 * and nothing is chosen. The choice moves from the voice that has focus, and the tab that holds the next voice comes with it, so the
 * voice is drawn in the same render that asks for its focus.
 */
import { familyIndex, type VoiceId } from "./voice";

/** The id a voice's control carries on the web (its `nativeID`). */
export const voiceDomId = (v: VoiceId) => `phone-voice-${v}`;

/** The voice a focused element is, if it is a voice's control. */
export function voiceOfDomId(id: string | undefined, ids: readonly VoiceId[]): VoiceId | undefined {
  return id === undefined ? undefined : ids.find((v) => voiceDomId(v) === id);
}

export function arrowStep(key: string): 1 | -1 | 0 {
  if (key === "ArrowRight" || key === "ArrowDown") return 1;
  if (key === "ArrowLeft" || key === "ArrowUp") return -1;
  return 0;
}

export type VoiceMove = {
  readonly next: VoiceId;
  /** The family tab that draws `next` (undefined: your own voice, which belongs to none; the tab stays). */
  readonly tab: number | undefined;
  readonly focusId: string;
};

export function voiceArrow(args: { key: string; targetId: string | undefined; ids: readonly VoiceId[]; disabled: boolean }): VoiceMove | undefined {
  const step = arrowStep(args.key);
  const from = voiceOfDomId(args.targetId, args.ids);
  if (step === 0 || from === undefined || args.disabled) return undefined;
  const next = args.ids[(args.ids.indexOf(from) + step + args.ids.length) % args.ids.length];
  if (next === undefined) return undefined;
  return { next, tab: familyIndex(next), focusId: voiceDomId(next) };
}
