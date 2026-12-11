/**
 * Where Mepedia gets what it shows: one small interface, and whoever fills it.
 *
 *   live     a build with a backend: the notes your Sylo keeps, read and changed over the chat's connection (./live)
 *   sample   the sample-data build: the sample store's lines (./sample), and the encyclopedia drawn over them (../store)
 *
 * The screens read a `NotedState` and call a `NotedSource`; they never ask which one they were handed (./use-noted picks).
 *
 * A line's `id` names it for as long as the source holds it: a row keeps its place while the list around it changes. Whatever is done to
 * a line is asked for with the line as it was drawn, never its id alone, so a source can tell a line that changed since from the one the
 * person read.
 *
 * What a source can do to the lines is `does`. A source that only reads (the sample pages') has none, and the screen then offers nothing
 * to press on a line.
 *
 * Bringing lines in from another app (Import) is `brings`: the part of the state that says how an import stands, and the few things
 * that can be asked of one. A source that keeps the lines for real has it as part of `does`; the sample pages have a small one of their
 * own (./sample-import), since they bring lines onto a sample page and nothing else.
 *
 * The person's setting for what is noted at all (What Sylo keeps) is `keeping`, a source of its own (../keeping/source): the list
 * reads it for the sentence over the lines, and its own page changes it.
 */
import type { NoteSubjectKind } from "@sylo/protocol/client/frames";
import { NOTE_PUT_BACK_MS } from "@sylo/protocol/client/notes";
import type { DreamsSource } from "../dreams/source";
import type { KeepingSource } from "../keeping/source";
import type { ArticlesSource, PagesSource } from "../pages/source";
import type { RebuildSource } from "../rebuild/source";
import type { SourcesSource } from "../sources/source";

/** Who wrote a line: your Sylo, on its own judgement or because you asked; you, in your own words; or brought in from another app. */
export type NotedBy = "sylo" | "you" | "import";

/** How long your Sylo takes a put-back for, from the removal (rule 144). */
export const PUT_BACK_MS = NOTE_PUT_BACK_MS;
/** Taken off that on this device: a put-back offered here still reaches your Sylo in time. */
export const PUT_BACK_MARGIN_MS = 5_000;
/** The most notes a put-back sends back in one minute: one press sends this many, and as many again each minute after, until none is left. */
export const PUT_BACK_AT_ONCE = 40;
/**
 * The most notes one press of Put back can bring back inside the ten minutes, forty a minute from the moment they were forgotten: a
 * page of more can't all come back, and forgetting it says so first.
 */
export const PUT_BACK_MOST = PUT_BACK_AT_ONCE * (Math.floor((PUT_BACK_MS - PUT_BACK_MARGIN_MS - 1) / 60_000) + 1);

/**
 * Where an import's lines came from: the fixed word kept with each line, and what the list calls it in a sentence ("Brought in from
 * ChatGPT"). The word is the one the person picked when they brought the lines in, never anything read out of the text, so it says
 * what they told this app and no more. A word that isn't here (another version's) is named nothing: the line just says "Brought in".
 * This is the one place the two are tied.
 */
export const NOTED_SOURCES = {
  chatgpt: "ChatGPT",
  claude: "Claude",
  gemini: "Gemini",
  "meta-ai": "Meta AI",
  muse: "Muse",
  paste: "another app",
  file: "a file",
} as const;
export type NotedFrom = keyof typeof NOTED_SOURCES;

/** One line kept about you. */
export type NotedLine = {
  /** The line's name while the source holds it. Opaque: never shown, never read for meaning, never a place in a list. */
  id: string;
  /** The line, whole. */
  text: string;
  /** When it was noted, in milliseconds. */
  at: number;
  by: NotedBy;
  /** When its words were last changed, if they were. */
  changed?: number;
  /** For a line brought in: what it came from, as that app is called. */
  from?: string;
  /** For a line brought in: the lines that came in together share this. */
  batch?: string;
  /** A short label for what the line is about. */
  topic?: string;
  /**
   * Who or what the line is about, the main one first: as your Sylo keeps each, one spelling and one kind a subject. Absent for none.
   * The row draws them as chips in the kind's colour (./SubjectChips), and the list files and filters by them (./subjects).
   */
  about?: readonly NotedSubject[];
  /**
   * Where it was learned, the first being where it was first learned, and the exact words each rests on where it has them (rule 361): a source's
   * id opens its source screen. From the minor that added sources; absent from an older Sylo's.
   */
  sources?: readonly NotedSourceRef[];
  /** Hidden until shown (rule 371). */
  sensitive?: true;
  /** What it weighs (rule 380): how much it matters and how sure your Sylo is, each 0 to 100, how often it was said again, when last, and whether it faded. */
  importance?: number;
  confidence?: number;
  /** The person set `importance` themselves: from then on it is theirs (rule 381). */
  importanceBy?: "you";
  seen?: number;
  lastSeen?: number;
  faded?: true;
  /** The local day (`YYYY-MM-DD`) the fact is current until, or the day a newer fact replaced it (rules 1015 and 1016). */
  until?: string;
  /** The local day (`YYYY-MM-DD`) the fact was said, from capability `fact_day`: for a fact brought in from a history, the day it was said, not the day it came in. */
  day?: string;
  /** What kind of claim it is, when your Sylo typed it. */
  claim?: "preference" | "plan" | "event" | "person" | "project" | "state";
  /** The line that replaced this one, which this one is archived under; its id, as the line's own. */
  replacedBy?: string;
  /** Read, and waiting for the next update to be written onto its page (the tab says so). Absent from every source that does not stage facts. */
  waiting?: true;
  /** A typed fact, "birthday" and its value in the key's format (rule 373), when it states one. */
  key?: string;
  value?: string;
};

/** A fact's citation: the source it rests on, and the person's own words it is grounded on, where it has them. */
export type NotedSourceRef = { readonly source: string; readonly quote?: string };

/** Someone or something a line is about: a name, and what kind of thing it is (one of the fixed kinds). */
export type NotedSubject = { readonly name: string; readonly kind: NoteSubjectKind };

/**
 * How the read of the lines stands. `lines` are the ones held, whatever the status: a read that fails or runs again never empties them.
 *
 * - `loading`: a read is on its way: the first (no lines yet), or again over the lines shown while the connection comes back
 * - `checking`: the lines are being read again over the ones shown, on an open connection: a change can still be asked for
 * - `loadingMore`: older lines are on their way, after the ones shown
 * - `ready`: the lines are as your Sylo has them
 * - `unreachable`: the last read failed, or never landed
 * - `unavailable`: this build, or the Sylo it reached, can't list them at all. Never a sign that none are kept
 * - `offline`: this device isn't connected: the lines are as last read, and nothing can be changed
 * - `locked`: your Sylo is sealed and holds no keys, so this device can't read the lines yet
 * - `busy`: your Sylo turned the read down for now; it can be asked again
 */
export type NotedStatus = "loading" | "checking" | "loadingMore" | "ready" | "unreachable" | "unavailable" | "offline" | "locked" | "busy";

/**
 * Why something asked for didn't happen.
 *
 * - `offline`: nothing was sent, and nothing changed
 * - `locked`, `busy`: your Sylo turned it down for now, and nothing changed
 * - `changed`: the line isn't as it was when the person read it. Nothing was done; the list shows it as it is
 * - `gone`: the line is no longer kept, or the time to put it back has passed
 * - `full`: your Sylo keeps as many notes as it can
 * - `reread`: the notes were read again from another store of your Sylo's since the line was drawn, so the line may name another note
 *   there. Nothing was sent
 * - `unknown`: it was sent and never answered: the list says what became of it
 * - `unreadable`: your Sylo can't read the person's setting for what it keeps (What Sylo keeps), so it can't hold lines to it:
 *   an import is turned down whole until the setting is set again
 * - `about_name_empty`, `about_you`, `about_twice`: your Sylo keeps no note about one of the subjects named (client protocol, rule 183): a
 *   name that is nothing once compared, the person themselves, or one subject named twice. Nothing changed
 * - `refused`: your Sylo turned it down and gave no reason this app knows
 */
export type NotedWhy =
  | "offline"
  | "locked"
  | "busy"
  | "changed"
  | "gone"
  | "full"
  | "reread"
  | "unknown"
  | "unreadable"
  | "about_name_empty"
  | "about_you"
  | "about_twice"
  | "refused";

/** Why something on its way hasn't landed yet: it is still kept, and still goes. */
export type NotedHeld = "offline" | "locked" | "slow";

/** What is being done to a line, or what became of the last thing asked of it. */
export type NotedDoing =
  | { kind: "forgetting"; held?: NotedHeld }
  /** `pending`: what was asked, drawn as if it had landed until it does (the slider sits where it was put). */
  | { kind: "weighing"; held?: NotedHeld; pending?: NotedWeight }
  | { kind: "failed"; what: "forget" | "weigh"; why: NotedWhy };

/**
 * What the person says of a fact besides its words (rules 371 and 382): that it is sensitive or not, how much it matters, 0 to 100 (from
 * then on it is theirs), that it comes back from Faded, and, for an edit, its new words (who wrote it and when stay). Any of them, alone or
 * together.
 */
export type NotedWeight = { sensitive?: boolean; importance?: number; faded?: boolean; text?: string };

/** Lines forgotten from this device whose words it still holds, so they can be put back. */
export type NotedPutBack = {
  /** How many. */
  count: number;
  /** When the last of them can no longer be put back, by this device's clock (ms). */
  until: number;
  /** A put-back is on its way, or waits for its next minute, and why it hasn't landed yet if there is a reason to give. */
  putting: boolean;
  held?: NotedHeld;
  /** While a put-back of more than one press's worth goes on a minute at a time: how many of its lines are back so far. */
  back?: number;
  /**
   * What became of the last put-back that didn't bring every line back: why, how many it didn't bring back, and how many it did
   * (`back`, where any did), so the bar never says nothing was put back when some of it was.
   */
  failed?: { why: NotedWhy; count: number; back?: number };
};

/** Forgetting every line: on its way, done (and how many went), or not done. */
export type NotedForgetAll = { kind: "forgetting"; count: number; held?: NotedHeld } | { kind: "done"; count: number } | { kind: "failed"; why: NotedWhy };

export type NotedFormat = "markdown" | "json";

/** An export: every line being read first, the file being handed over, or what became of it. */
export type NotedExport =
  | { kind: "reading"; format: NotedFormat }
  /** `leftOut`: how many sensitive facts the file leaves out (rule 372); absent for none. */
  | { kind: "sharing"; format: NotedFormat; count: number; leftOut?: number }
  /** `offered`: the share sheet was shown with the file, and nothing says what the person did there. */
  | { kind: "done"; format: NotedFormat; count: number; how: "shared" | "offered" | "downloaded" | "dismissed"; leftOut?: number }
  /** `file`: the file couldn't be made or handed over. `changing`: a removal is still on its way, so the list isn't yet what a file should hold. */
  | { kind: "failed"; format: NotedFormat; why: NotedWhy | "file" | "changing" };

/**
 * What this device made of the text an import was given, before anything was sent (./import-lines): the lines to bring in, and an
 * account of every line that isn't among them, so none goes missing without the screen saying so.
 */
export type ImportReading = {
  /** The facts, in the text's order: each one a note's worth of words, one fact a note. */
  lines: readonly string[];
  /**
   * Left out here, not facts to keep: headings, lines with no letter in them (a bare number, a code), a lone word that says nothing, a
   * list's bare number, and a fact said twice in the text.
   */
  skipped: number;
  /** Lines longer than a note can be, each cut into more than one of `lines`. */
  split: number;
  /** Lines past the most one import takes, which are not among `lines`. */
  over: number;
  /** The text was a file of notes this app exported itself: its words come in, and its topics and dates don't. */
  own?: "markdown" | "json";
  /**
   * Who or what each of `lines` is about, where the file said so (this app's own JSON export alone), checked as the protocol checks a
   * note's subjects: an entry for each line, undefined for none. Absent when no line has any.
   */
  about?: readonly (readonly NotedSubject[] | undefined)[];
  /**
   * How many notes of the file said who or what they are about in a way the protocol's checks refuse: they come in about nothing, and the
   * import says how many. Absent for none.
   */
  aboutUnread?: number;
};

/**
 * An import, from the moment it starts until its outcome is let go. One at a time.
 *
 * Every number is your Sylo's own: `came`, `same` and `leftOut` are summed from its answers, part by part, and `answered` is the lines
 * of the parts it has answered. Nothing is counted as in before your Sylo said so.
 *
 * - `sending`: a part is on its way; the parts after it go once it is answered
 * - `paused`: your Sylo didn't take a part (`why`), so nothing more is being sent. The rest can be sent again, or let go
 * - `done`: it has ended. `rest` lines never came in: none, unless it was stopped part-way
 */
export type NotedImport = {
  /** The id the lines that came in share: what "Remove these" names. */
  batch: string;
  from: NotedFrom;
  /** How many lines it set out to bring in. */
  lines: number;
  /** How many of them your Sylo has answered for. */
  answered: number;
  /** Of those: kept as new notes, skipped as already kept, and held back as about a topic your Sylo was told to leave out. */
  came: number;
  same: number;
  leftOut: number;
  /** What this device left out, cut or didn't take before sending. */
  read: Omit<ImportReading, "lines">;
  /**
   * Your Sylo's store started again since the first part was answered: the numbers above are its answers under more than one store, so
   * some may be of notes that are no longer kept.
   */
  moved?: true;
  /**
   * A file of notes exported from Mepedia says who or what each note is about, and an import carries words alone (rule 184): so each note
   * that came in with subjects is filed once it is in, a correction each. `count` of them in all; `filed` and `failed` so far; the rest
   * are on their way.
   */
  about?: { count: number; filed: number; failed: number };
  /** Your Sylo filing what came in, once it is in: who or what each note is about. Absent where it files nothing (an older Sylo, none came in). */
  labels?: NotedLabels;
} & ({ kind: "sending"; held?: NotedHeld } | { kind: "paused"; why: NotedWhy } | { kind: "done"; rest: number; why?: NotedWhy | "stopped" });

/**
 * Your Sylo filing the notes an import brought in: on its way, done, or not done (`why`). Done says how many of the import's notes are filed
 * now (`count`, by this filing or an earlier one), under
 * how many names (`subjects`), how many people, places and things the notes name now (`inUse`, what a globe would draw), and how many lines
 * it couldn't read (`missed`), which a filing again may still file.
 */
export type NotedLabels =
  | { kind: "filing" }
  | { kind: "done"; count: number; subjects: number; inUse: number; missed: number }
  | { kind: "failed"; why: NotedWhy };

/** Removing an import's lines for good: on its way, done (and how many your Sylo says went), or not done. */
export type NotedRemoveImport = { batch: string } & (
  | { kind: "removing"; count: number; held?: NotedHeld }
  | { kind: "done"; count: number }
  | { kind: "failed"; why: NotedWhy }
);

/**
 * The last thing that happened, to say once (a toast, a screen reader): `seq` goes up with each. `forgotten`: with its words kept here for
 * a put-back. `forgotten_late`: the answer came after the time this device keeps the words for, so there is none from here.
 */
/** `line`: the note a fade was for, for the Undo that brings it back. */
export type NotedSaid = { seq: number; kind: "forgotten" | "forgotten_late" | "put_back" | "faded"; count: number; line?: string };

export type NotedState = {
  status: NotedStatus;
  /** Newest first. */
  lines: readonly NotedLine[];
  /** There are older lines than these to load. */
  more: boolean;
  /** How many lines are kept in all, where the source knows. */
  total?: number;
  /** What is being done to lines, by line id. */
  doing?: ReadonlyMap<string, NotedDoing>;
  putBack?: NotedPutBack;
  /** Every older line is being loaded, for an export or before forgetting everything. */
  readingAll?: boolean;
  /**
   * While every older line is being loaded: your Sylo gave none for the last page asked (it was busy), so the next is asked a minute
   * later. The lines held are all there is until then.
   */
  moreHeld?: true;
  forgetAll?: NotedForgetAll;
  exporting?: NotedExport;
  /** An import: on its way, stopped part-way, or what became of it. */
  importing?: NotedImport;
  /** An import's lines being removed for good, or what became of that. */
  removingImport?: NotedRemoveImport;
  /** Your Sylo takes the sensitive mark, a person's importance and a fade on this connection (rules 371 to 383): only then are they offered. */
  weighs?: true;
  said?: NotedSaid;
};

/**
 * Bringing lines in from another app, all of them at once: nothing here shows the lines to be picked over first, and nothing asks
 * before they go. What is wrong afterwards is put right in the list, a line at a time, or by taking the whole import out again.
 */
export interface NotedBrings {
  /** Brings in every line of `reading`, as lines from `from`. Nothing to do while another import is on its way, or with no line to bring. */
  bringIn(reading: ImportReading, from: NotedFrom): void;
  /** Sends the rest of an import that stopped part-way. A part your Sylo already took is not kept twice. */
  resumeImport(): void;
  /** Ends an import that stopped part-way where it stands: what came in stays, and this device lets go of the rest. */
  stopImport(): void;
  /** Lets go of what became of the last import. */
  settleImport(): void;
  /** Has your Sylo file the last import's notes again, where a filing didn't land or missed lines. Nothing to do otherwise. */
  fileImport(): void;
  /** Whether an import can be taken out again from here (`NotedDoes.removeImport`, on a page of its own). */
  readonly removes: boolean;
}

/** What can be done to the lines. Nothing here answers at once: each shows in the state as on its way, then as what became of it. */
export interface NotedDoes extends NotedBrings {
  /** Marks `line` sensitive or not, sets how much it matters, brings it back from Faded or gives it new words (`text`): who wrote it and when stay as they were. */
  weigh(line: NotedLine, change: NotedWeight): void;
  /** Forgets `line`. This device keeps its words for a while, so it can be put back (`putBack`). */
  forget(line: NotedLine): void;
  /**
   * Forgets every one of `lines`, as drawn (a page's notes, Mepedia's globe): each as `forget` does, with its own put-back, in removals of
   * many notes at once. A line already on its way is left to it.
   */
  forgetMany(lines: readonly NotedLine[]): void;
  /** Lets go of what became of the last thing asked of a line. */
  settle(id: string): void;
  /**
   * Puts back every line `putBack` counts, for one press: forty at once, the soonest to run out first, and forty more each minute after
   * until none is left, so a page's notes come back without spending your Sylo's sixty ops a minute at once. A refusal stops it there.
   */
  putBack(): void;
  /** Lets go of the words kept for a put-back, now. */
  dropPutBack(): void;
  /** Loads every older line. */
  readAll(): void;
  /**
   * Forgets every line listed, as the screen that asked showed them: `count` lines, the newest being `newest`. A list that reads
   * otherwise by now forgets nothing. There is no put-back.
   */
  forgetAll(seen: { count: number; newest: NotedLine }): void;
  settleForgetAll(): void;
  /** Hands the person a file of every line, made on this device. */
  exportAll(format: NotedFormat): void;
  settleExport(): void;
  /**
   * Forgets every line of the import `batch`, as the screen that asked showed them: `count` lines, the newest being `newest`. A list
   * that reads otherwise by now forgets nothing. There is no put-back.
   */
  removeImport(seen: { batch: string; count: number; newest: NotedLine }): void;
  settleRemoveImport(): void;
}

export interface NotedSource {
  subscribe(listener: () => void): () => void;
  getState(): NotedState;
  /** Loads the next older lines, after the ones held. Nothing to do while a read is on its way or there are none. */
  loadMore(): void;
  /** Reads the lines again where the last read didn't land; settles when that read has ended, whichever way. */
  refresh(): Promise<void>;
  /** What can be done to the lines; absent where a source only reads. */
  readonly does?: NotedDoes;
}

/** What the import screen draws from: how an import stands, the lines listed (an earlier import shows among them), and what can be asked. */
export interface BringsSource {
  subscribe(listener: () => void): () => void;
  getState(): Pick<NotedState, "status" | "lines" | "more" | "importing">;
  /** Reads the lines again where the last read didn't land, as `NotedSource.refresh` does. */
  refresh(): Promise<void>;
  readonly does: NotedBrings;
}

/** Everything Mepedia draws from. */
export interface MepediaSource {
  /** The lines kept about you. */
  readonly noted: NotedSource;
  /** Bringing lines in from another app; absent where the source can't, and then nothing leads to Import. */
  readonly brings?: BringsSource;
  /** The person's setting for what is kept (What Sylo keeps); absent where the source has none, and then nothing leads to it. */
  readonly keeping?: KeepingSource;
  /** Writing the pages again (Rebuild Mepedia, under What Sylo keeps); absent where the source has no Sylo to ask, and then the row isn't drawn. */
  readonly rebuild?: RebuildSource;
  /** The nightly tidy's cards (above Rebuild Mepedia, under What Sylo keeps); absent where the source has no Sylo to tidy, and then nothing is drawn. */
  readonly dreams?: DreamsSource;
  /**
   * Whether this source has the encyclopedia of sample pages over the lines: pages with every part (leads, infoboxes, sources, history,
   * links), the pages' own Export, and the words written for samples on Import and What Sylo keeps. Only the sample-data build's has.
   */
  readonly hasPages: boolean;
  /**
   * The pages drawn over the lines, and which parts of a page it has (../pages/source): the globe, always the tab's front. The
   * sample-data build's are the sample pages; a dev world's can be pages worked out from notes (../pages/derived). A build with a
   * backend's, and every pretend session's, are the pages its notes make, over the list itself (../pages/noted): you at the centre
   * with nothing else where no note names anyone, and a page for each subject a note names.
   */
  readonly pages: PagesSource;
  /**
   * The pages your Sylo keeps, with their written articles, where the build has them (../pages/live): a signed-in build's. Nothing draws
   * them yet; the article screen will, deriving each part from the article.
   */
  readonly articles?: ArticlesSource;
  /** The sources the lines cite (../sources/source): a signed-in build's; absent where there are none, and then nothing leads to a source. */
  readonly sources?: SourcesSource;
}

/**
 * Whether `source` has anything for Memory (../MemoryScreen) to hold: the setting (what is kept from now on), facts that can be exported and
 * forgotten, or sample pages that export. The one rule its button, its row in Settings and its route are drawn by. Importing is not the
 * page's (the + beside its button brings memories in), so a source that can only import has no Memory. `keeps`: the build has the setting's
 * part of the page (release.ts `mepedia.keeping`); a build without it has Memory only for the other two.
 */
export function hasMemory(source: Pick<MepediaSource, "keeping" | "noted" | "pages">, keeps = true): boolean {
  return (keeps && source.keeping !== undefined) || source.noted.does !== undefined || source.pages.has.export;
}

/**
 * Whether the route in front leads back to the tab's own page, the globe: `segments` are the app's route in front (expo-router's
 * `useSegments()`), read by the tab's layout. A page's history is drawn only where its pages keep one, and where a line came from only
 * where they say (`pages.has`); Forget everything (`forget`) and Remove an import (`remove`) only where the source can forget; Import
 * (`import`) only where it can bring lines in; What Sylo keeps' old address (`keeping`) only where it has the setting; Memory (`memory`)
 * only where it has the setting, can forget, or has pages that export.
 *
 * With another tab in front, or a route opened over the app (Settings, Your Sylo), the segments name no page of this tab: nothing
 * leads anywhere then, and the tab keeps what it was showing. Reading the first segment as a page of this tab would take the whole
 * tab down each time the person looked elsewhere, with a half-finished action in it.
 */
export function leadsBackToList(segments: readonly string[], source: MepediaSource): boolean {
  const at = segments.indexOf("mepedia");
  if (at < 0) return false;
  const under = segments[at + 1];
  if (under === undefined) return false;
  if (under === "forget" || under === "remove") return source.noted.does === undefined;
  if (under === "import") return source.brings === undefined;
  if (under === "sources") return source.sources === undefined;
  if (under === "keeping") return source.keeping === undefined;
  if (under === "notes") return source.pages.notes === undefined;
  if (under === "memory") return !hasMemory(source);
  if (under !== "[id]") return false;
  const part = segments[at + 2];
  if (part === "history") return !source.pages.has.history;
  return false;
}
