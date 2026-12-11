/**
 * The egg's words: the hatched creature's hello (the app's lines in its voice, written on the device, never a
 * model call), the hint, and what a screen reader hears. Pure.
 */
import { t } from "@lingui/core/macro";
import { unnamedSylo } from "@/i18n/words";

/** The hint, there from the first frame: holding is how it hatches (a tap cracks it a little, and still works, but isn't what it asks for). */
export const hintWords = () => t`Hold me`;

/** The plain way through for anyone who can't tap or hold. */
export const hatchLabel = () => t`Hatch`;

/**
 * What it says once it is out, under it: a greeting, then who it is and to ask. The welcome screen has already said what it is for, so this
 * keeps it short: "Nice to meet you." and two lines in its own voice. "I'm your Sylo." before it has been named, which is always the case
 * here (Make it yours is after the egg).
 */
export function hello(sylo?: string | null): { title: string; lines: readonly string[] } {
  const me = (sylo ?? "").replace(/\s+/g, " ").trim() || unnamedSylo();
  return {
    title: t`Nice to meet you.`,
    lines: [t`I’m ${me}. Ask me for anything, and I’ll keep it between you and me.`, t`I can’t wait to get started.`],
  };
}

/** The egg as a button, for a screen reader: what it is and what a double tap does. */
export function eggLabel(sylo: string): string {
  const me = sylo.trim() || unnamedSylo();
  return t`${me}’s egg`;
}
export const eggHint = () => t`Double-tap to crack it. The Hatch action hatches it.`;

/** What a screen reader hears at each stage (once each), and at the hatch. */
export function stageLine(stage: number, stages: number): string {
  if (stage >= stages) return t`It’s about to hatch.`;
  if (stage <= 1) return t`It cracked.`;
  return stage === stages - 1 ? t`The cracks are spreading.` : t`It cracked some more.`;
}

export function hatchedLine(sylo: string, words: string): string {
  const me = sylo.trim() || unnamedSylo();
  const Me = `${me.charAt(0).toUpperCase()}${me.slice(1)}`;
  return t`${Me} hatched. ${words}`;
}
