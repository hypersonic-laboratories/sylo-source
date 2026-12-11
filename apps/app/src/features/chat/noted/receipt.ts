/**
 * The receipt under a reply for what happened to a note in it: one small interface, and whoever fills it.
 *
 *   live     a build with a backend: what your Sylo noted, changed or forgot in that reply, as its connection said it (./live), in the
 *            words ./words works out, with a way back that is real: Remove, Undo, Put back
 *   sample   the sample-data build: the sample chat's "Added to Mepedia · Undo · View" (./sample), from the sample stores
 *
 * The capsule (../KeptCapsule) draws a `ReceiptView` and calls a `ReceiptActs`; it never asks which one it was handed (./use-receipts
 * picks).
 *
 * A live receipt travels with its reply as plain data (`NotedReceipt`, on the chat's row), worked out again whenever anything it says
 * could have changed. A note's words are on it only while this device may show them: while they are the note's own, as far as this
 * device has heard, or while they are held for a put-back (ten minutes at most). What a receipt can do is on it only while it can.
 * Who or what the note is about goes with its words, and only with them; a subject's chip opens its page in Mepedia (./subjects).
 */
import type { NoteSubjectKind } from "@sylo/protocol/client/frames";
import type { NotedHeld, NotedSubject, NotedWhy } from "@/features/mepedia/noted/source";

/** What your Sylo did to the note in that reply. */
export type NotedWhat = "added" | "changed" | "forgot";

/** A way back offered on a receipt. */
export type NotedAct = "remove" | "undo" | "put_back";

/**
 * How a receipt stands.
 *
 * - `made`: as your Sylo left it: the note kept, kept as changed, or forgotten
 * - `removing`, `undoing`, `putting`: this device asked, and your Sylo hasn't answered
 * - `removed`: the person took the note out from here
 * - `undone`: the person changed it back from here
 * - `back`: a forgotten or removed note was put back, from here or from Mepedia
 * - `changed_since`, `gone_since`: the note was changed or forgotten after this, somewhere else: this receipt says so and shows no
 *   words of an earlier reading
 * - `reread`: the notes were read again from another store of your Sylo's, so the note's id may name another note there
 * - `unsure`: something this device asked for was never answered
 */
export type NotedStanding = "made" | "removing" | "undoing" | "putting" | "removed" | "undone" | "back" | "changed_since" | "gone_since" | "reread" | "unsure";

/** One receipt, as the chat's row carries it. Plain data: two that read the same are the same. */
export type NotedReceipt = {
  /** Its name while the app runs. Opaque. */
  id: string;
  what: NotedWhat;
  standing: NotedStanding;
  /** The note's words, whole, where this device may show them now. */
  text?: string;
  /**
   * The note is sensitive (rule 371): its words are drawn hidden until the person shows them, and never read out. `note` is the key the
   * shown set holds it under, the id Mepedia's lines have, so showing it here shows it there.
   */
  sensitive?: { readonly note: string };
  /** The one thing that can be pressed now, if anything can. */
  can?: NotedAct;
  /** Why something on its way hasn't landed yet. */
  held?: NotedHeld;
  /** What became of the last thing asked from here that wasn't done. */
  failed?: { act: NotedAct; why: NotedWhy };
  /**
   * Who or what the note is about, the main one first, with its words and for as long as they show (never without them): each with
   * whether this device knows its page stands. A kept note's subjects always have one (the note names them); a note out of your Sylo's
   * notes leaves a page only where another note this device holds names it too.
   */
  about?: readonly ReceiptSubject[];
  /**
   * A change your Sylo made to the note's subjects alone: who or what it came to be about, and what it was taken off (by name while
   * the words before are held for Undo, then only how many: those names go when the words before do).
   */
  filing?: { added: readonly NotedSubject[]; taken: readonly NotedSubject[] | number };
};

/** The mark at the capsule's head. */
export type ReceiptMark = "plus" | "pencil" | "minus" | "check" | "list" | "box";

/** One subject on a receipt: its name and kind as your Sylo keeps them, and whether this device knows its page stands. */
export type ReceiptSubject = NotedSubject & { readonly page: boolean };

/** A subject drawn on a capsule: a chip in its kind's colour and glyph that opens the subject's page, where it stands. */
export type ReceiptChip = {
  /** Its name on the capsule. Opaque. */
  key: string;
  name: string;
  kind: NoteSubjectKind;
  /** The note's main subject, ringed where there are others to tell it from. */
  main: boolean;
  /** Pressing it opens the subject's page: false where no page is known to stand (a forgotten note's subject that nothing else names). */
  opens: boolean;
  /** For a screen reader, on one that opens ("Open Ana, person"), with what it does. */
  label: string;
  hint: string;
};

/** One thing to press on a receipt. */
export type ReceiptAct = {
  /** What it does, for whoever carries it out: a way back (live), or the sample chat's `undo` and `view`. */
  key: NotedAct | "view";
  label: string;
  hint: string;
};

/** What the capsule draws. */
export type ReceiptView = {
  mark: ReceiptMark;
  /** Settled and quiet (a note taken out), or standing. */
  quiet: boolean;
  /** What happened, in a word or two. */
  title: string;
  /** The note's words, whole. The capsule folds a long one behind "Show all", and never drops any of it. Absent while a sensitive note is hidden. */
  text?: string;
  /** A sensitive note's words are hidden: the capsule says so in their place and offers Show; `note` is what showing it names. */
  hidden?: { note: string };
  /** What became of it, or why something didn't happen: a sentence. */
  line?: string;
  /** Something on its way: said in place of the actions, and nothing takes a press. */
  pending?: string;
  acts: readonly ReceiptAct[];
  /** The whole capsule is one button that opens what it is about (a detail in Personal Info), marked by a chevron at its end: no `acts`. */
  opens?: { hint: string };
  /** Who or what the note is about, under its words (at most three, the main one first). None where its words don't show. */
  chips?: readonly ReceiptChip[];
  /** What a screen reader hears for the whole receipt. */
  label: string;
  /** Names what the receipt says now: a press counts only once this has shown for a rest (../cards/rest). */
  reading: string;
};

/** Carries out what was pressed. */
export type ReceiptActs = (key: ReceiptAct["key"]) => void;

/** Opens the page of a subject pressed on a receipt. */
export type ReceiptOpens = (chip: ReceiptChip) => void;
