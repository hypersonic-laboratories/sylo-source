// Starters: the first things your Sylo and the person do together, listed as the first to-dos of their Tasks (the to-dos section of the client
// protocol). This file is the catalog both sides read: every starter's id, the one it sits under, where it stands in the list, its source (the
// feature a server must have before it writes the starter) and the fact that completes it. Your Sylo seeds and completes from it and says
// which ids it offers; the app draws the list from it. It is data only: no frame, no protocol minor. The words (a starter's title, its
// description and its button) stay in the app, so a record holds nothing but an id.
//
// An id is content: it says what the person did. It goes nowhere but the person's own sealed list and their own connections, never into a log
// line, an error report, diagnostics or analytics. An id is stable forever: a list keeps a starter's id for good, so renaming one would
// orphan it. A starter is added, never renamed or removed; the pinned list in this file's test holds every id ever shipped.

/** The catalog's version. It goes up whenever a starter is added, so your Sylo looks over a list seeded earlier and adds what is new. */
export const STARTERS_CATALOG_VERSION = 1;

/** A starter's id: kebab-case, starting with a letter, at most 32 characters, as a sticker's. */
export const STARTER_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** The longest starter id, in characters. */
export const MAX_STARTER_ID = 32;

/**
 * What a server must have before it writes a starter. A starter whose source the server lacks is dormant: it isn't written and isn't
 * offered, so no row promises a feature that isn't there, and when a lane brings the feature, its starter is added with no app release.
 *
 * - `always`: every server has it.
 * - `providers:mail` and `providers:calendar`: a connector provider serves that namespace.
 * - `images`: your Sylo makes images.
 * - `feed`: your Sylo keeps the person a feed.
 * - `wallet`: the wallet keeps payment cards.
 */
export type StarterSource = "always" | "providers:mail" | "providers:calendar" | "images" | "feed" | "wallet";

/** The facts a server sees that complete a starter, by the name this catalog gives them. */
export const starterFacts = [
  "connected",
  "imported",
  "image_made",
  "feed_brief_set",
  "card_added",
  "routine_signed",
  "profile_named",
  "profile_look",
  "claimed",
  "autonomy_set",
] as const;
export type StarterFact = (typeof starterFacts)[number];

/** What completes a starter: a fact, and for `connected` the namespace the connected account must serve. */
export interface StarterCompletion {
  readonly fact: StarterFact;
  readonly namespace?: "mail" | "calendar";
}

/** One starter of the catalog. */
export interface Starter {
  readonly id: string;
  /** The starter it sits under, which is done when its children are (one level only). */
  readonly parent?: string;
  /** Where it stands among the others in its list: lower first. The seed's order, and the order of the children under a parent. */
  readonly priority: number;
  readonly source: StarterSource;
  /**
   * A child shown before its feature is there ("coming soon"): it is written whatever its source, can be ticked by hand, and holds its
   * parent back only once its source is there.
   */
  readonly soon?: true;
  /** What completes it; none for a parent, which is done when its children are. */
  readonly completedBy?: StarterCompletion;
}

const starter = (
  id: string,
  priority: number,
  source: StarterSource,
  more: { readonly parent?: string; readonly soon?: true; readonly completedBy?: StarterCompletion } = {},
): Starter => Object.freeze({ id, priority, source, ...more });

/**
 * Every starter, in the order the list shows them. Whether one is done is the real state of what it stands for, read when the list is written
 * and again as each fact arrives, never decided by the catalog: a name, a look, a claim of the recovery words, a chosen level, a connected
 * account, an imported note. The comment on each says what completes it; a hand tick or the message a button sends can too.
 */
export const STARTERS: readonly Starter[] = Object.freeze([
  starter("connect", 10, "always"), // Done when every child that holds it back is.
  starter("connect-email", 11, "providers:mail", { parent: "connect", completedBy: { fact: "connected", namespace: "mail" } }), // An account serving mail connected.
  starter("connect-calendar", 12, "providers:calendar", { parent: "connect", soon: true, completedBy: { fact: "connected", namespace: "calendar" } }), // One serving calendar.
  starter("import", 20, "always", { completedBy: { fact: "imported" } }), // An import brought at least one note.
  starter("setup", 30, "always"), // Finish setting up: done when both its children are.
  starter("kept-words", 31, "always", { parent: "setup", completedBy: { fact: "claimed" } }), // The recovery words were saved (claimed by the device that saw it).
  starter("autonomy", 32, "always", { parent: "setup", completedBy: { fact: "autonomy_set" } }), // The person chose how much their Sylo does on its own.
  starter("own-face", 40, "images", { completedBy: { fact: "image_made" } }), // Your Sylo made the person's own avatar.
  starter("feed", 50, "feed", { completedBy: { fact: "feed_brief_set" } }), // The person set what their feed is about.
  starter("card", 60, "wallet", { completedBy: { fact: "card_added" } }), // A payment card was added to the wallet.
  starter("brief", 70, "always", { completedBy: { fact: "routine_signed" } }), // The first routine signed.
  starter("named", 80, "always", { completedBy: { fact: "profile_named" } }), // Your Sylo was given a name.
  starter("hatched", 90, "always", { completedBy: { fact: "profile_look" } }), // Your Sylo's look was chosen.
]);

/**
 * The starters the person's Tasks draws, in the order it draws them: a flat list of four, each a task of its own. A list written before the app drew a flat list
 * still holds the catalog's parents and the rest (a record keeps every id it was written with, for good): they are kept and never drawn, and a starter
 * that used to be a subtask (`connect-email`, `kept-words`) is drawn as a task of its own. The app draws these, and the edge counts them, so the number a
 * reply says is the number Tasks shows.
 */
export const FLAT_STARTERS: readonly string[] = Object.freeze(["connect-email", "import", "kept-words", "brief"]);

/**
 * The titles of the flat four, as a row of the Tasks list says them: the app's words (a starter's description and button stay in the app), kept here so the
 * edge can name a first step the way the screen does, in the one list every side builds (./to-do.ts). Fixed copy, never the person's: a record still holds only an id.
 */
export const STARTER_TITLES: Readonly<Record<string, string>> = Object.freeze({
  "connect-email": "Connect your email",
  import: "Bring over your memory",
  "kept-words": "Save your Emergency Kit",
  brief: "Set up morning brief",
});

const BY_ID: ReadonlyMap<string, Starter> = new Map(STARTERS.map((each) => [each.id, each]));

/** The starter of id `id`, if the catalog has one. A list may hold ids this catalog doesn't know (a newer one's): keep them, never drop them. */
export function starterFor(id: string): Starter | undefined {
  return BY_ID.get(id);
}

/** The catalog's children of `parent`, in their order. */
export function childrenOfStarter(parent: string): readonly Starter[] {
  return STARTERS.filter((each) => each.parent === parent);
}
