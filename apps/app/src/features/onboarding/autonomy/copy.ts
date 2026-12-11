/**
 * The three levels' words: each title always paired with its one line of consequence, and the posture your Sylo takes on the dial at
 * each stop. Every line is true of what your Sylo enforces (client protocol, rules 222 to 233; the autonomy pull request's "What the copy
 * may and may not say"):
 *
 * - Conservative asks before each change to what it keeps (notes, pages, tasks, drafts, a routine it cancels or pauses) and before it
 *   starts work. It never asks before a reply, an emoji or a question to the person, so the line says neither.
 * - Proactive is today's behaviour: it gets on with it, and a send or a payment still needs the person's approval, as at every level.
 * - Transcendence acts first and tells the person after: sends, shares, invites, deletes, app posts and browser presses go out before
 *   any card, calls under the signed envelope (client protocol, rule 720), and a sign-in with the one saved login for the site (rule 593).
 *   Payments and changes to the Vault still ask. The line says so, and nothing more.
 *   A store build keeps the line it had, and its sends and payments still ask: the App Store and Play review notes promise it.
 */
import { t } from "@lingui/core/macro";

import type { Mood } from "@/presence";
import type { Autonomy } from "@/state/onboarding";

export const LEVELS: readonly Autonomy[] = ["conservative", "proactive", "transcendence"];

/** A line's last two words held together, so it never ends on one word alone. */
const together = (s: string) => s.replace(/ ([^ ]+)$/, " $1");

// why getters: a word read at import would stay English; each read asks the language again, and callers index LEVEL by level id
export const LEVEL = {
  conservative: {
    get title() {
      return t`Conservative`;
    },
    get meaning() {
      return together(t`Asks before it changes what it keeps or starts work.`);
    },
    // waits: paws folded (the idle still)
    mood: "idle" as Mood,
  },
  proactive: {
    get title() {
      return t`Proactive`;
    },
    get meaning() {
      return together(t`Gets on with it. Sending or paying still needs your yes.`);
    },
    // ready: alert (a still; it never pleads)
    mood: "needsYou" as Mood,
  },
  transcendence: {
    get title() {
      return t`Transcendence`;
    },
    get meaning() {
      return together(t`Acts first and tells you after. Only payments and Vault changes ask.`);
    },
    // the same posture as Proactive: ready, never pleading
    mood: "needsYou" as Mood,
  },
} satisfies Record<Autonomy, { title: string; meaning: string; mood: Mood }>;
