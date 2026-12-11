// Recovery for the sample-data build (EXPO_PUBLIC_SYLO_MOCK=1, dev only): the words page with nothing behind it, so each of its steps can be looked at.
// The "words" are an ordinary list of 24 English words, not a key. Nothing here is reachable from a signed-in build.
import type { Recovery, RecoveryStatus } from "./recovery.ts";

const WORDS = [
  "ocean",
  "lantern",
  "maple",
  "violet",
  "anchor",
  "meadow",
  "copper",
  "harbor",
  "timber",
  "juniper",
  "pebble",
  "saddle",
  "willow",
  "ember",
  "canyon",
  "orchid",
  "marble",
  "falcon",
  "thistle",
  "ribbon",
  "garnet",
  "quartz",
  "fennel",
  "summit",
];

/** `made` says the account has words already, from a day this year; anything else, none yet. */
export function sampleRecovery(which: string | undefined): Recovery {
  const status: RecoveryStatus = which === "made" ? { kind: "made", at: new Date(new Date().getFullYear(), 9, 9).getTime() } : { kind: "none" };
  return {
    status: async () => status,
    show: async () => ({ words: WORDS, save: async () => ({ ok: true }) }),
    join: async () => ({ ok: false, problem: { kind: "refused" } }),
  };
}
