/**
 * The voices your Sylo speaks in on the calls it makes for you (Settings › Phone calls): one of its twelve, in four families of three, or
 * your own, made from a short recording of you (Settings › Phone calls › Your voice). Which one is a call setting (client protocol, rule 714),
 * the same on every device; your own voice's state is your Sylo's word (rule 717). Whatever the voice, every call opens by saying it is Sylo,
 * an AI, calling for you.
 *
 *   VOICE_FAMILIES         // the four families: what they sound like, and their three voices, each with its orb's colours
 *   VOICES                 // the twelve, family by family
 *   voiceName("own")       // "Your voice"
 */

import { t } from "@lingui/core/macro";
import { VOICE_PASSAGE } from "@sylo/call/passage";
import type { CallSettings } from "@sylo/protocol/client/call";

export type VoiceId = CallSettings["voice"];
export type SyloVoiceId = Exclude<VoiceId, "own">;

/** `line`: what its family sounds like. `orb`: the two colours of the voice's orb (its face in the list), light to deep, in its family's range. */
export type SyloVoice = { id: SyloVoiceId; name: string; line: string; orb: readonly [string, string] };
export type VoiceFamily = { line: string; voices: readonly [SyloVoice, SyloVoice, SyloVoice] };

/** `line` is a function and the lines are getters, so a family reads the language when a screen draws it, never at import. */
function family(line: () => string, voices: readonly [Omit<SyloVoice, "line">, Omit<SyloVoice, "line">, Omit<SyloVoice, "line">]): VoiceFamily {
  const [a, b, c] = voices;
  const voice = (each: Omit<SyloVoice, "line">): SyloVoice => ({
    ...each,
    get line() {
      return line();
    },
  });
  return {
    get line() {
      return line();
    },
    voices: [voice(a), voice(b), voice(c)],
  };
}

/** The families in the order the protocol lists them, each led by the voice it had before there were three (rose, amber, green, blue). */
export const VOICE_FAMILIES: readonly VoiceFamily[] = [
  family(
    () => t`Warm and unhurried`,
    [
      { id: "aster", name: "Aster", orb: ["#F7BFA0", "#DE6F93"] },
      { id: "hazel", name: "Hazel", orb: ["#F4C9A8", "#C8745A"] },
      { id: "linden", name: "Linden", orb: ["#F6B9C4", "#B9568A"] },
    ],
  ),
  family(
    () => t`Bright and quick`,
    [
      { id: "rowan", name: "Rowan", orb: ["#FFD27A", "#F2784B"] },
      { id: "robin", name: "Robin", orb: ["#FFE08A", "#F59E2E"] },
      { id: "finch", name: "Finch", orb: ["#FFC98F", "#E9573F"] },
    ],
  ),
  family(
    () => t`Low and calm`,
    [
      { id: "sage", name: "Sage", orb: ["#A8DDB9", "#3E9A8C"] },
      { id: "cedar", name: "Cedar", orb: ["#C2DCA8", "#5E8F4E"] },
      { id: "moss", name: "Moss", orb: ["#9FD9CF", "#2F7F86"] },
    ],
  ),
  family(
    () => t`Clear and crisp`,
    [
      { id: "wren", name: "Wren", orb: ["#9FD8FF", "#3B78E7"] },
      { id: "alder", name: "Alder", orb: ["#B5C8FF", "#5A63D8"] },
      { id: "heron", name: "Heron", orb: ["#A6E6F2", "#2C8FB8"] },
    ],
  ),
];
export const VOICES: readonly SyloVoice[] = VOICE_FAMILIES.flatMap((f) => f.voices);
export const DEFAULT_VOICE: SyloVoiceId = "aster";

/** What you read aloud to make your voice: about 30 seconds, the words the consent names and your Sylo checks the take against. */
export const PASSAGE = VOICE_PASSAGE;

/** The recording's shortest, and where its ring is full (s): a take may run to 60 (rule 716), and 30 is plenty. */
export const RECORD_MIN = 10;
export const RECORD_MAX = 30;

/** The chosen voice's name, as the call and Settings say it. */
export function voiceName(v: VoiceId): string {
  return v === "own" ? t`Your voice` : (VOICES.find((x) => x.id === v)?.name ?? "Aster");
}

/** The family tabs' one word each, in the order of VOICE_FAMILIES. */
export function familyWords(): readonly string[] {
  return [t`Warm`, t`Bright`, t`Calm`, t`Crisp`];
}

/** The index of the family a voice belongs to; undefined for your own voice, which belongs to none. */
export function familyIndex(v: VoiceId): number | undefined {
  const at = VOICE_FAMILIES.findIndex((f) => f.voices.some((x) => x.id === v));
  return at < 0 ? undefined : at;
}
