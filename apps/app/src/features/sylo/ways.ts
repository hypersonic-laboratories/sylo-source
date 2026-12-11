/**
 * Your ways: how you like things done, for Sylo to work around (Your Sylo's fifth section; the
 * founder's call: a concept of its own, apart from memory, which lives in Mepedia). Three kinds:
 *
 *   habit    your rhythm, as a sentence about you: "You run with Sam on Sunday mornings"
 *   like     what to reach for: "An aisle seat", "Quiet restaurants"
 *   dislike  what to steer clear of: "Overnight flights", "Phone calls: text instead"
 *
 * A fact about your life is Mepedia's (where you live, Maya's birthday); a way is a standing
 * preference Sylo acts on: what it picks, when it reaches you, what it avoids. Each keeps where it
 * came from (your words in Chat, or you added it) and where Sylo last worked around it, the same
 * receipts Mepedia's lines carry, so a way is never a setting nobody reads.
 *
 *   useWays.getState().add('like', 'Window seats')           // the tab, or "I like …" in Chat
 *   useWays.getState().edit(id, 'Window seats on long flights')
 *   useWays.getState().remove(id)                            // with Undo (the sheet's toast)
 *   wayFrom('I don’t like phone calls')                       // { kind: 'dislike', text: 'Phone calls' }
 *
 * Not persisted, like the rest of the sample story (Things, Mepedia): a relaunch starts it again.
 */

import { t } from "@lingui/core/macro";
import { create } from "zustand";
import { clockNow, dayAt, MINUTE } from "@/features/things/time";

export type WayKind = "habit" | "like" | "dislike";

/** Where a way came from: your words in Chat, or you wrote it here. */
export type WaySource = { kind: "chat"; at: number; quote: string } | { kind: "you"; at: number };

/** A time Sylo worked around it (newest first), and the thing it was for. */
export type WayUse = { label: string; at: number; thingId?: string };

export type Way = { id: string; kind: WayKind; text: string; source: WaySource; used?: WayUse[] };

export const WAY_KINDS: { kind: WayKind; title: string; add: string; placeholder: string }[] = [
  { kind: "habit", title: "Habits", add: "Add a habit", placeholder: "You’re up by 7 on weekends" },
  { kind: "like", title: "Likes", add: "Add a like", placeholder: "Window seats" },
  { kind: "dislike", title: "Dislikes", add: "Add a dislike", placeholder: "Cilantro" },
];

/** The longest a way can be: a line, not a paragraph. */
export const WAY_MAX = 80;

// the story's fixed dates (2026), as in Things and Mepedia
const fixed = (month: number, day: number, hour = 9, minute = 0) => new Date(2026, month - 1, day, hour, minute).getTime();

/** The sample ways, timed against the same story as Things and Mepedia (the Lisbon errand, Friday's dinner). */
export function buildWays(now: number): Way[] {
  const ago = (m: number) => now - m * MINUTE;
  // as in mepedia/mock.ts: the Lisbon errand read your notes 3 s in; the dinner errand at 33 min ago
  const flightAsk = ago(52) - 4_000;
  const flightNotes = flightAsk + 7_000;
  const dinnerNotes = ago(33);
  // the last Sunday before today, 8 AM: the run Sylo kept the morning clear for
  const sunday = dayAt(now, -((new Date(now).getDay() + 7) % 7 || 7), 8);
  const lisbon = { label: t`Lisbon, Oct 12–15`, at: flightNotes, thingId: "lisbon" };
  return [
    {
      id: "runs",
      kind: "habit",
      text: "You run with Sam on Sunday mornings",
      source: { kind: "chat", at: fixed(8, 16, 9, 12), quote: "Sam and I run on Sunday mornings, so nothing before noon." },
      used: [{ label: t`Run with Sam`, at: sunday }],
    },
    { id: "early", kind: "habit", text: "You’re up by 6:30 on weekdays", source: { kind: "you", at: fixed(9, 3, 7, 5) } },
    {
      id: "evenings",
      kind: "habit",
      text: "You go quiet after 9 PM",
      source: { kind: "chat", at: fixed(9, 8, 21, 40), quote: "Nothing after 9 unless it can’t wait." },
    },
    {
      id: "aisle",
      kind: "like",
      text: "An aisle seat",
      source: { kind: "chat", at: flightAsk, quote: "Find me a flight to Lisbon, October 12–15. Aisle, no red-eyes." },
      used: [lisbon],
    },
    {
      id: "quiet",
      kind: "like",
      text: "Quiet restaurants",
      source: { kind: "chat", at: ago(34), quote: "Book a table for four this Friday at 8 PM, somewhere quiet near me." },
      used: [{ label: t`Dinner for 4, Friday`, at: dinnerNotes, thingId: "dinner" }],
    },
    {
      id: "walk",
      kind: "like",
      text: "Walking distance from home",
      source: { kind: "chat", at: fixed(8, 28, 18, 12), quote: "Somewhere quiet near me. I’m in the Annex, so walking distance is best." },
      used: [{ label: t`Dinner for 4, Friday`, at: dinnerNotes, thingId: "dinner" }],
    },
    {
      id: "redeyes",
      kind: "dislike",
      text: "Overnight flights",
      source: { kind: "chat", at: fixed(9, 25, 8, 30), quote: "Never booking a red-eye again after Montreal." },
      used: [lisbon],
    },
    { id: "calls", kind: "dislike", text: "Phone calls: text instead", source: { kind: "you", at: fixed(9, 3, 7, 6) } },
  ];
}

type WaysUndo = { id: number; message: string; previous: Way[] };

type WaysStore = {
  ways: Way[];
  /** The last change you can take back (Your Sylo's toast shows it). */
  undoable: WaysUndo | null;
  load: (now?: number) => void;
  /** A new way; returns its id (Chat's receipt undoes by it). Empty or a repeat adds nothing. */
  add: (kind: WayKind, text: string, source?: WaySource) => string | null;
  edit: (id: string, text: string) => void;
  /** Gone at once, with Undo. */
  remove: (id: string) => void;
  /** Chat's Undo on its receipt: gone quietly (the receipt says so). */
  drop: (id: string) => void;
  undo: () => void;
  dismissUndo: () => void;
};

let seq = 1;
const clean = (text: string) =>
  text
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[.!]+$/, "")
    .slice(0, WAY_MAX);

export const useWays = create<WaysStore>()((set, get) => ({
  ways: buildWays(clockNow()),
  undoable: null,
  load: (now = clockNow()) => set({ ways: buildWays(now), undoable: null }),
  add: (kind, text, source = { kind: "you", at: clockNow() }) => {
    const t = clean(text);
    if (!t || get().ways.some((w) => w.kind === kind && w.text.toLowerCase() === t.toLowerCase())) return null;
    const id = `way-${source.at}-${seq++}`;
    set({ ways: [...get().ways, { id, kind, text: t.charAt(0).toUpperCase() + t.slice(1), source }] });
    return id;
  },
  edit: (id, text) => {
    const t = clean(text);
    if (!t) return;
    const next = t.charAt(0).toUpperCase() + t.slice(1);
    // your words now: the source becomes you (as a corrected line in Mepedia does)
    set({ ways: get().ways.map((w) => (w.id === id && w.text !== next ? { ...w, text: next, source: { kind: "you", at: clockNow() } } : w)) });
  },
  remove: (id) => {
    const previous = get().ways;
    const way = previous.find((w) => w.id === id);
    if (!way) return;
    set({ ways: previous.filter((w) => w.id !== id), undoable: { id: seq++, message: t`Removed`, previous } });
  },
  drop: (id) => set({ ways: get().ways.filter((w) => w.id !== id) }),
  undo: () => {
    const u = get().undoable;
    if (u) set({ ways: u.previous, undoable: null });
  },
  dismissUndo: () => set({ undoable: null }),
}));

// ───────────────────────────────────────── "I like …" in Chat

const LEAD = String.raw`^(?:please\s+)?(?:remember(?:\s+that)?[\s,:]+)?i\s+`;
const LIKE = new RegExp(`${LEAD}(?:really\\s+|do\\s+)?(?:like|love|prefer|enjoy)\\s+(.+)$`, "i");
const DISLIKE = new RegExp(
  `${LEAD}(?:(?:really\\s+)?(?:don['’]t|do\\s+not)\\s+(?:like|love|enjoy|want)|hate|dislike|can['’]t\\s+stand|cannot\\s+stand|avoid)\\s+(.+)$`,
  "i",
);
const HABIT = new RegExp(`${LEAD}((?:usually|always|never|normally|often|tend\\s+to)\\s+.+)$`, "i");

/** Your words turned to face you ("my" → "your"), as Mepedia's lines are. */
const FACE: [RegExp, string][] = [
  [/\bI['’]m\b/g, "you’re"],
  [/\bI\b/g, "you"],
  [/\bmyself\b/gi, "yourself"],
  [/\bmy\b/gi, "your"],
  [/\bmine\b/gi, "yours"],
  [/\bme\b/gi, "you"],
];
const face = (t: string) => FACE.reduce((s, [re, to]) => s.replace(re, to), t);
const sentence = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * A way in what you said, if it is one: "I like window seats" → like "Window seats"; "I don't like
 * phone calls" → dislike "Phone calls"; "I usually wake up at 6:30" → habit "You usually wake up at
 * 6:30". "Remember that I like …" counts too (a preference belongs here, not in Mepedia).
 */
export function wayFrom(text: string): { kind: WayKind; text: string } | null {
  const t = text.trim().replace(/[.!\s]+$/, "");
  const dislike = t.match(DISLIKE);
  if (dislike) return { kind: "dislike", text: sentence(face(dislike[1].trim())) };
  const like = t.match(LIKE);
  if (like) return { kind: "like", text: sentence(face(like[1].trim())) };
  const habit = t.match(HABIT);
  if (habit) return { kind: "habit", text: `You ${face(habit[1].trim())}` };
  return null;
}

/** Sylo's reply when it keeps one: "Got it. I'll keep it in mind: you like window seats." */
export function wayReply(way: { kind: WayKind; text: string }): string {
  const lower = way.text.charAt(0).toLowerCase() + way.text.slice(1);
  if (way.kind === "like") return `Got it. I’ll keep it in mind: you like ${lower}.`;
  if (way.kind === "dislike") return `Got it. I’ll keep it in mind: you don’t like ${lower}.`;
  return `Got it. I’ll plan around it: ${lower}.`;
}
