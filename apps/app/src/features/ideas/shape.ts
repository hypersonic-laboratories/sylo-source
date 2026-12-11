/**
 * What the Ideas screen draws and what it can do, whichever build it is in: ./live.ts gives it from your Sylo, ./sample.ts from samples. The
 * screen asks nothing about the build; it draws an `IdeasSource`.
 */
import type { TopicIconKey } from "../../ui/topic-icons";

/** The fixed set of sections, in the order the pills show them (after All). */
export type IdeaSection = "money" | "time" | "shopping" | "people" | "health" | "projects";

/** Where an idea came from, as its source tag says it. `start` is a getting-started idea: it rests on nothing of the person's yet. */
export type IdeaOrigin = "email" | "notes" | "chat" | "tasks" | "start";

/** One thing the idea would produce: a name and a line about it. */
export type IdeaDeliverable = { name: string; line: string };

/** An idea as the list draws it. Its words are plain text, held exactly as they came. */
export type Idea = {
  id: string;
  section: IdeaSection;
  icon: TopicIconKey;
  /** The offer, in the first person, naming one outcome: "I can draft your reply to Kunwar tonight". */
  title: string;
  body: string;
  origin: IdeaOrigin;
  /** When it was made, in ms. */
  at: number;
  /** Why it was suggested, in the first person. */
  why: string;
  /** What it rests on, one line each ("From your email: Kunwar, Thursday"). */
  basis: readonly string[];
  /** What would be made: one to three. */
  does: readonly IdeaDeliverable[];
  /** A thumbs up from the person, when they gave one. */
  rating?: "up";
};

/** Where the list stands: `loading` before the first read, `new` for a person with little to go on, `empty` with nothing in it, `offline` with the last list read. */
export type IdeasPhase = "loading" | "ready" | "new" | "empty" | "offline";

export type IdeasSource = {
  phase: IdeasPhase;
  /** Best first. Only what is on the list: an idea taken up or turned down is not here. */
  ideas: readonly Idea[];
  /** When the list was last read from your Sylo, while offline. */
  readAt: number | null;
  /** Your Sylo is writing new ideas now. */
  writing: boolean;
  /** When your Sylo may next look for new ideas, in ms, once it has said. */
  nextAt: number | null;
  /** The last change that can be taken back: its words (said once, politely), Undo, and letting go of it. */
  undo: { words: string; run: () => void; dismiss: () => void } | null;
  /** A thumbs up ("More like this"), or off again. The idea stays on the list. `say`: answer a new thumbs up with a line and Undo (the hold menu, which has no thumb to show it). */
  like: (id: string, say?: boolean) => void;
  /** A thumbs down ("Not interested"): the idea leaves the list, and Undo brings it back. */
  dismiss: (id: string) => void;
  /** Let's do it: the idea leaves the list with Undo, as it goes to Chat (./act.ts). */
  take: (id: string) => void;
  /** Reads the list again (Try again). */
  retry: () => void;
};
