/**
 * The Keys step's words, from src/core's report alone (flow.ts `KeysTruthState`): nothing a beat says is untrue of what the report says.
 * Pure, for the screen (Keys.tsx) and the tests.
 */

import { t } from "@lingui/core/macro";
import type { KeysPhase, KeysTruthState } from "./flow";

/** What the forge says under the stage, from the report alone. */
export function forgeStatus(truth: KeysTruthState, still: boolean): string | null {
  switch (truth.kind) {
    case "making":
      return still ? t`Still making your keys…` : t`Making your keys…`;
    case "made":
      return t`Your keys are ready.`;
    case "failed":
      return truth.line;
  }
}

/** The heading for each beat: nothing it says is untrue of the report. */
export function headingFor(phase: KeysPhase, truth: KeysTruthState, lost: string): { title: string; lede: string } {
  // no paragraph under the heading: the three rows say it (the prototype's "nobody can open your pod, including us" is never said:
  // not true as docs/architecture/README.md documents its own limit)
  if (phase === "explain") return { title: t`Your keys, made here.`, lede: "" };
  if (phase === "forge") {
    if (truth.kind === "failed") return { title: t`Your keys aren’t ready.`, lede: t`This device couldn’t finish setting up its keys yet.` };
    if (truth.kind === "made") {
      return {
        title: t`Your keys.`,
        lede: truth.how === "start" ? t`Made on this device as you signed in.` : t`Made on this device as it joined your account.`,
      };
    }
    return { title: t`Making your keys.`, lede: t`On this device. It takes a moment.` };
  }
  if (truth.kind === "made" && truth.how === "join") return { title: t`Your keys are made.`, lede: t`Your words added this device to your account.` };
  if (truth.kind === "made" && truth.how === "pair") return { title: t`Your keys are made.`, lede: t`Your other device added this one to your account.` };
  return { title: t`Your keys are made.`, lede: t`Next, your Emergency Kit, in case you lose this ${lost}.` };
}

export function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
