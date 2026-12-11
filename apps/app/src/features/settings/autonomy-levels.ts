/** What Settings → Autonomy's level list says and does, as plain values: each level's emoji and one line, which row is chosen, and what a press sends. */

import { t } from "@lingui/core/macro";

import type { AutonomySource, AutonomyState } from "@/features/autonomy/source";
import { LEVELS } from "@/features/onboarding/autonomy/copy";
import type { Autonomy } from "@/state/onboarding";

export const LEVEL_EMOJI: Record<Autonomy, string> = { conservative: "🐢", proactive: "🏃", transcendence: "✨" };

/** One short line each, the same facts as the level's own line (onboarding/autonomy/copy.ts); a store build keeps its cards, so it promises no acting first. */
export const levelLine = (level: Autonomy): string => {
  switch (level) {
    case "conservative":
      return t`Asks before it starts work or changes what it keeps`;
    case "proactive":
      return t`Gets on with it; sending or paying needs your yes`;
    case "transcendence":
      return t`Acts first, tells you after; only payments and Vault changes ask`;
  }
};

export type LevelRow = { level: Autonomy; emoji: string; line: string; checked: boolean };

/** The rows, in order, with the level held (or on its way) checked. No level to show: none is. */
export function levelRows(level: Autonomy | undefined): LevelRow[] {
  return LEVELS.map((l) => ({ level: l, emoji: LEVEL_EMOJI[l], line: levelLine(l), checked: l === level }));
}

/**
 * A press on a row: the change goes to your Sylo as every setting does, and `onChoose` follows, where Transcendence signs the call envelope with the
 * presence key (Face ID, a fingerprint, the passcode). Nothing is sent while there is no level to change.
 */
export function pressLevel(
  opts: { disabled: boolean; shown: AutonomyState["shown"]; source: Pick<AutonomySource, "does">; onChoose?: (level: Autonomy) => void },
  level: Autonomy,
): boolean {
  if (opts.disabled || opts.shown === undefined) return false;
  opts.source.does.choose(opts.shown, level);
  opts.onChoose?.(level);
  return true;
}

/** Which picker draws the levels: the vertical slider or the radio list it replaced. */
export type LevelPicker = "slider" | "list";

/** The switch's picker (RELEASE.settings.autonomySlider), unless a dev link names one (`?picker=list|slider`; the caller passes none in a store build). */
export function pickerOf(slider: boolean, dev?: string): LevelPicker {
  if (dev === "list" || dev === "slider") return dev;
  return slider ? "slider" : "list";
}
