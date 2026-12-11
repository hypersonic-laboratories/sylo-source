/**
 * What the designed Tasks draw from, whoever fills it: the list, the words around it and what a person can do with each thing. A
 * signed-in build fills it from your Sylo's background runs (./live.ts); the sample-data build fills it from its samples (./sample.ts).
 * The designed components take one of these and never ask which build they are in (./source.ts picks, once).
 *
 *   const source = useThingsSource();
 *   source.things                 // what is on the list
 *   source.acts(thing)            // what its page offers, each with its words, whether it is on its way, and what a press does
 */
import type { Thing } from "./types";

/** One thing a person can do with a thing. */
export type ThingAct = {
  /** Its name among the thing's acts (the screen reader's own menu names them by it). */
  id: "cancel" | "chat" | "close" | "open-chat" | "reply" | "stop";
  label: string;
  /** What a press does, for a screen reader. */
  hint: string;
  /** Asked, and not answered yet: it shows its words dimmed and takes no press. */
  busy?: boolean;
  /**
   * It can't be taken back. The page lets a press count only once the button has stood still under the finger (features/chat/cards/rest.ts),
   * so one that slid there as the page changed is never pressed by accident.
   */
  final?: boolean;
  /** A page draws it as the quieter button, never the main one (the only act of a reminder). */
  quiet?: boolean;
  run: () => void;
};

/** The words around the list, in the build's own voice. */
export type ThingsWords = {
  /** What a thing Sylo is in the middle of is called on its page ("In progress", "On it"). */
  on: string;
  /** A line under the Done heading about what it holds; null for none. */
  doneNote: string | null;
  /** With nothing on the list. */
  emptyTitle: string;
  emptyLede: string;
  /** A line under a thing's Activity heading about what the record holds; null for none. */
  activityNote: string | null;
  /** The small print that closes the list (`empty`: with nothing on it); null for none. */
  footnote: (empty: boolean) => string | null;
  /** The small print that closes a thing's page; null for none. */
  pageNote: string | null;
};

/**
 * Where a button was pressed: the page's address, whether the to-do is a dialog over the list there, and whether a detail is docked beside the page
 * (./press-from.ts). `row`: the press is the list row's own, which opens that to-do's work in the place of the detail beside it.
 */
export type PressFrom = { readonly path: string; readonly dialog: boolean; readonly docked?: boolean; readonly row?: boolean };

/** What a person can do with a to-do (./todo-source.ts); a build with no to-dos has none. */
export type TodoActs = {
  /** Ticks it, or un-ticks it, by hand. */
  tick: (thing: Thing, done: boolean) => void;
  /** Its one button: where it goes (./starter-targets.ts), from the page it was pressed on. A parent's is its first subtask still to do. */
  press: (thing: Thing, from?: PressFrom) => void;
  /** Moves a To Do row to a new place among the others, by the order the list shows. */
  move: (keys: readonly string[]) => void;
  /** Gives it a name of its own, or (`undefined`) takes the name back. */
  rename: (thing: Thing, name: string | undefined) => void;
  /** Whether a to-do can be renamed here (a signed-in build whose Sylo is older than renaming can't). */
  canRename: () => boolean;
};

export type ThingsSource = {
  things: readonly Thing[];
  /** The To Do section's order, when your Sylo keeps one (./order.ts); without it To Do runs by what is due soonest. */
  order?: readonly string[];
  /** The to-dos' acts; null where this build has no to-dos. */
  todo?: TodoActs | null;
  /** The list's first read is on its way: its bones show, never an empty list. */
  loading: boolean;
  /** The list can't be read right now, in words; null while it can. What was last read still shows under it. */
  unavailable: string | null;
  words: ThingsWords;
  /** The one act a thing that needs you offers on its card; null when there is no way to it from here. */
  answer: (thing: Thing) => ThingAct | null;
  /** A thing's own chat, put on screen; null for a thing with none, or one whose chat isn't in your list. */
  openChat: (thing: Thing) => ThingAct | null;
  /** The acts on a thing's page, the main one first. None for a thing that is over. */
  acts: (thing: Thing) => readonly ThingAct[];
  /** What became of the last thing asked of it, in words (a stop that wasn't sent, a run that finished first); null for nothing to say. */
  said: (thing: Thing) => string | null;
  /** The last change that can be taken back, for the toast; null where nothing can. */
  undo: { thingId: string; message: string; run: () => void; dismiss: () => void } | null;
};
