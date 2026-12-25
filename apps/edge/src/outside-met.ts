// Which of the person's turns and tasks have read content that came from outside (the web, an email, a browser page or download, a computer's output,
// the Mac's notes and calendar, a feed post, a call's transcript, an app's answer, a file they read): those cannot search the person's chats, since a page or a mail they met could be talking
// them into carrying a conversation out. A task a marked turn starts, or one it steers, is marked too. Ids only, one kv key each, kept beside the
// object so a turn or task resumed after a restart still knows what it read.
import type { CommandGate } from "@sylo/cli/autonomy";
import { commandNames } from "@sylo/cli/catalog";
import { commandOfCall } from "@sylo/cli/tool";
import type { RunState } from "@sylo/loop/agent-run";
import { citedNotes } from "@sylo/loop/page-gate";
import type { Note, Page } from "@sylo/loop/store";

/** Namespaces whose every command hands over outside content, a read or not (a browser, the web and a computer's output are what a page or a program made). */
const OUTSIDE_NAMESPACES: readonly string[] = ["web", "browser", "computer"] as const;
/**
 * The reads whose answers are the person's own words or Sylo's own, `<namespace> <action>`: the only reads that do not mark a turn. Every other
 * `read` command is outside content, so a read added later marks the turn until someone names it here on purpose (the spec's rule 37).
 * Each was judged, and a store that once held a quotation is still the person's store:
 * - the person's notes, pages and documents (`note list`, `note search`, `note subjects`, `doc list`, `doc read`, `doc show`, `page list`,
 *   `page read`): theirs to read, whatever an earlier turn quoted into them. A note that cites a mail, a web link or a calendar invite as its source
 *   is not: it holds what someone else wrote, so a read that returns one marks the work (`Sylo.#noticeOutsideNotes`);
 * - their reminders, to-do list, details and routines (`remind list`, `todo list`, `details list`, `schedule list`). The routines a person has signed are
 *   theirs; the words of one still waiting for a signature are not signed yet, and a work that had met outside content may have written them, so a list that
 *   shows such a card to another work marks it itself (the context's `outsideRead`, the way `task peek` would);
 * - their contacts (`people list`): the names and linked pages in the person's own list. What a contact wrote is `people inbox`, which is outside;
 * - the work ledger (`ledger show`): the person's own record of what they asked and what is going. It reads outside content only when it prints a row
 *   marked `outside` or a task's own words, which the command finds as the desk renders them and marks the turn or the task itself (the context's
 *   `outsideRead`, as `schedule list` does, rule 230); the board that follows each message holds no such words;
 * - the Journal (`journal day`, `journal list`, `journal summary`): what they asked and what got done, the chat search's own reading of their history under its
 *   gate. A read that shows lines resting on outside words (a task that read a page, a Remote session, an app's answer, a reply that restated a page) marks the
 *   turn or the task itself, as a chat search that returns a task's message does (the host's `journalShown`);
 * - the coding sessions they started, by name only (`remote list`: a session's title; its lines are `remote read`, which is outside);
 * - the pod bundles (`bundle list`, `show`, `check`, `template`, commands spec rule 242): what the person's Sylo made, and a fixed template and the check's rule numbers. An item
 *   that came from a link or a file, and a draft written after outside content was read, are outside content: the command finds that as it prints their titles or their files and
 *   marks the turn or the task itself (the context's `outsideRead`), as `ledger show` does;
 * - the manuals and fixed words (`about show`, `ui show`, `app search`, `app help`, `chat reply`), the time, a sum and a forecast's numbers
 *   (`time now`, `calc eval`, `weather forecast`), and what code run alone in the sandbox printed (`calc run`: nothing in it but the model's own code and
 *   input, no network and no file of the person's, so it brings in no word the model did not hand it).
 * Not here, and so outside: the files a person has (`files read`, `files list`, `files info`: a download from any website is among them), mail,
 * the Mac, a feed's posts or brief, a calendar, an app's answer, a coding session's lines, a skill from the Hub (`skill read`, `skill search`)
 * and a call's transcript. `task peek` is outside too: a task's title and its question are written by a task that may have read a page. `app draft` is a `write` and so never read here: a curated tool's answer is a line of ours naming what it changed, and a catalogue tool's, the app's own data, marks the work as it is handed over (the context's `outsideRead`).
 */
export const OWN_READS: readonly string[] = [
  "note list",
  "note search",
  "note subjects",
  "doc list",
  "doc read",
  "doc show",
  "page list",
  "page read",
  "people list",
  "remind list",
  "todo list",
  "details list",
  "schedule list",
  "ledger show",
  "bundle list",
  "bundle show",
  "bundle check",
  "bundle template",
  "bundle glyphs",
  "journal day",
  "journal list",
  "journal summary",
  "remote list",
  "about show",
  "ui show",
  "app search",
  "app help",
  "chat reply",
  "time now",
  "calc eval",
  "calc run",
  "weather forecast",
] as const;

/** The kinds of source whose words someone else wrote: a note that cites one holds outside content, however it is worded now. */
const OUTSIDE_SOURCE_KINDS: readonly string[] = Object.freeze(["email", "link", "calendar"]);
/** How many of the sources the notes a read returned cite are looked up: a note cites eight at most, a read returns fifty. */
const SOURCES_LOOKED_UP = 50;

/**
 * Whether any of `notes` was learned from mail, a web link or a calendar invite (rule 894 writes notes from the person's mail): a read that returns one
 * has read outside content, even from the person's own store. `kindOf` is the kind of a source by its id, undefined for one not kept.
 */
export async function citesOutside(
  notes: readonly { readonly sources?: readonly { readonly source: string }[] }[],
  kindOf: (source: string) => Promise<string | undefined>,
): Promise<boolean> {
  const cited = new Set(notes.flatMap((note) => (note.sources ?? []).map((ref) => ref.source)));
  for (const source of [...cited].slice(0, SOURCES_LOOKED_UP)) {
    const kind = await kindOf(source);
    if (kind !== undefined && OUTSIDE_SOURCE_KINDS.includes(kind)) {
      return true;
    }
  }
  return false;
}

const PREFIX = "memory-search.outside:";
/** The ids whose marks a sweep dropped while their work may still have been going: such work is never read as clean when it ends (`OutsideMet.swept`). */
const SWEPT_KEY = "memory-search.outside-swept";
/** Beside a mark every one of whose words the ask before a message to a contact counts as clean (`excusing`). */
const EXCUSED_PREFIX = "memory-search.outside-excused:";
/** The most swept ids kept: the newest. */
const MOST_SWEPT = 1000;

/** Marks end with their work, so this many together is a leak from work that never ended, which the oldest half is dropped for. A live work's mark is never dropped by age: a task can wait on the person for any time. */
const MOST = 2000;

/**
 * Whether a command that ran has handed the model what a program wrote on the person's Mac (the commands spec, rule 219). The Mac cannot say what
 * reached it while the program went, so what it printed marks the work once it ran, not before: the first program of a clean turn runs, and the next is
 * asked about like any other program after an outside read. A follow-up: a Mac that counts what it received, as the box does.
 */
export function ranCode(action: string | undefined): boolean {
  return action === "mac code-exec";
}

/**
 * The programs of your Sylo's computer (rules 122 and 123). Their names mark nothing and neither does what they print: the computer says what arrived
 * while a program went (`ComputerRun.outside`), and the command marks the work then (the context's `outsideRead`). Code that only computes and prints
 * follows other code in one turn; code that fetched a page, a package or a file ends that.
 */
const BOX_PROGRAMS: readonly string[] = ["computer run", "computer mcp"] as const;

/**
 * Whether the command `action` (`<namespace> <action>`), of gate class `gate`, hands the model content from outside: anything in the namespaces of
 * `OUTSIDE_NAMESPACES`, and every `read` that `OWN_READS` does not name. A write or a send reads nothing, and marking it would only cost the person.
 */
export function readsOutside(action: string | undefined, gate: string): boolean {
  if (action === undefined) {
    return false;
  }
  if (ranCode(action) || BOX_PROGRAMS.includes(action)) {
    // Marked once it ran, by what it printed (the Mac) or by what arrived while it went (the computer).
    return false;
  }
  const namespace = action.split(" ")[0] ?? "";
  return OUTSIDE_NAMESPACES.includes(namespace) || (gate === "read" && !OWN_READS.includes(action));
}

/**
 * Whether the model is handed content from outside that a mode with no gates fences: what `readsOutside` names, and also the output of code and of the computer's programs,
 * which mark the work only once they ran (their output may carry a page's words).
 */
export function fencedOutside(action: string | undefined, gate: string): boolean {
  return readsOutside(action, gate) || (action !== undefined && (ranCode(action) || BOX_PROGRAMS.includes(action)));
}

export interface OutsideStorage {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
  delete(key: string): unknown;
  list(options: { readonly prefix: string }): Iterable<[string, unknown]>;
}

/** The most works whose records are kept at once, the newest: a person has a handful of works going, so work that never ended leaks nothing past this, and a record dropped is a record not whole. */
const MOST_HELD = 64;

/**
 * The most characters of what one work's commands answered that its record holds, about 384k: a long calendar, a skill and a few pages. The check of
 * who asked reads a record that does not fit one check in parts, each whole by a check of its own (`PART_CHARS`, `MOST_PARTS`). Past it the record
 * is not whole, and it is never cut to fit.
 */
export const MOST_RECORDED_CHARS = 384_000;
/** The most pictures one work's record holds (a look at a page shows one; one check sees 4 and the rest go to the checks of the record's other parts): past it, or a picture larger than `MOST_PICTURE_CHARS`, the record is not whole. */
export const MOST_RECORDED_PICTURES = 16;
/** The most base64 characters of one picture the record keeps. */
export const MOST_PICTURE_CHARS = 600_000;
/** The most base64 characters of pictures all the records in memory hold together: past it the oldest record with pictures is given up. */
const MOST_HELD_PICTURE_CHARS = 6_000_000;
/** The most characters of what was read all the records in memory hold together: past it the oldest record is given up. */
const MOST_HELD_CHARS = 4_000_000;

/** A picture a command showed the model beside its text, as the model read it: a JPEG (a page) or a still WebP (a file's), as base64. */
export interface RecordedPicture {
  readonly mimeType: "image/jpeg" | "image/webp";
  readonly data: string;
}

/** What a command handed the model, as a work's checkpoint keeps it: the record is built again from these when the work comes back after a restart. */
export interface Answered {
  readonly text: string;
  readonly pictures: readonly RecordedPicture[];
  /** The checkpoint kept less than the model was handed: a picture the record cannot hold. Such an answer never makes a record whole. */
  readonly cut?: boolean;
}

/** What a work's commands handed the model, as the check of who asked may be shown it. */
export interface OutsideRecord {
  /** What each command the work ran answered, oldest first, each whole: a read of a page, a note or a document alike, since a document or a note can hold what a page said. */
  readonly items: readonly string[];
  /** The sequence numbers of replies of Sylo's in the work's view that restate outside content: the host reads their words when it needs them. */
  readonly carried: readonly number[];
  /** The pictures the commands showed beside their text, oldest first, each with the index of the item it came with. Absent when there are none. */
  readonly pictures?: readonly { readonly item: number; readonly picture: RecordedPicture }[];
}

/**
 * One work's record, in memory beside its marks and gone with them (`OutsideMet.end`). Its words are never stored here: a head that holds none of
 * them (whether it is whole, how many items, the calls out) is stored as it changes, and a work that comes back from its checkpoint after a restart
 * has its record built again from what the checkpoint, sealed with the rest of the run, says its commands answered (`resume`).
 */
interface Held {
  items: string[];
  chars: number;
  /** Everything the work's commands answered was recorded whole. A mark that recorded nothing, a call that never ended, text past the cap, or an answer the host could not record clears it for good, and its items with it. */
  whole: boolean;
  /** The outside-reading calls that passed the gate and whose answer the record has not heard yet, by their flags. */
  waiting: Set<object>;
  carried: number[];
  pictures: { item: number; picture: RecordedPicture }[];
  /** Read back from its stored head after a restart and not built again yet: not whole until the work resumes (`resume`). */
  restored?: StoredHead | undefined;
}

/** A record's head as stored: no word of what was read. A call waiting for its answer is stored as a count: a record read back with any is not whole. */
interface StoredHead {
  readonly whole: boolean;
  readonly items: number;
  readonly waiting: number;
  readonly carried: readonly number[];
  /** How many characters each item has and how many pictures there are, so a record built again holds the same answers, not only as many. */
  readonly sizes?: readonly number[];
  readonly pictures?: number;
}

const RECORD_PREFIX = "memory-search.outside-record:";
/** The ids of the works with a stored head, oldest first: past `MOST_HELD` the oldest is dropped. */
const RECORDS_KEY = "memory-search.outside-records";

/**
 * Whether a task that ended is the person's own clean work, which `CleanRuns` lists: it read no outside content (`met`), no mark of it was dropped by a sweep
 * (`swept`), and it read no coding session (`remoteMark`: `sylo remote status`, `read` or `search`, which marks the task whether or not a host answered). The
 * Journal takes a Remote session's own words as outside content outright, so a task that read one is not clean to the note it leaves in the chat either.
 */
export function endedClean(marks: Pick<OutsideMet, "met" | "swept">, work: string, remoteMark: string): boolean {
  return !marks.met(work) && !marks.swept(work) && !marks.met(remoteMark);
}

export class OutsideMet {
  readonly #kv: OutsideStorage;
  readonly #now: () => number;
  readonly #held = new Map<string, Held>();
  /**
   * How many times each work has read or carried outside words, in this process: it only goes up, and a step a check sent back compares it with the count it
   * had when it was sent back (`reads`). After a restart it starts over, which that comparison reads as moved.
   */
  readonly #reads = new Map<string, number>();

  constructor(kv: OutsideStorage, now: () => number = Date.now) {
    this.#kv = kv;
    this.#now = now;
  }

  /** Whether the turn or task `id` has read content from outside. */
  met(id: string): boolean {
    return typeof this.#kv.get(PREFIX + id) === "number";
  }

  /**
   * How many times the work `id` has taken outside words into its view since this process knew of it: every mark, read of a store item that came from outside,
   * and carried reply counts, whether or not the work was marked already. Not kept across a restart; zero for a work this process has not seen.
   */
  reads(id: string): number {
    return this.#reads.get(id) ?? 0;
  }

  /**
   * The work `id` begins (a turn or a task launching, with `resumed` set when it comes back from a checkpoint): from now on every command it runs
   * has its answer recorded (`heard`). A work that comes back after a restart has its record built again from its checkpoint (`resume`); one with
   * no stored head, or whose head was pushed out, ran commands nothing recorded, and its record is not whole.
   */
  begin(id: string, resumed: boolean): void {
    if (this.#get(id) === undefined) {
      this.#create(id, !resumed && !this.met(id));
    }
  }

  /**
   * The work `id` came back from its checkpoint after a restart, and `answered` is what its commands handed the model, oldest first, as the
   * checkpoint keeps it. Its record is whole again only when the head stored before the restart says it was whole and the checkpoint holds every
   * answer the record held; else it is not whole. A call that was out at the restart does not keep it from being whole: its answer was not heard,
   * so the model was not handed it (the answer is heard before the run's ledger keeps it, and the head is stored before the ledger), and the run
   * that comes back hands the model either the ledger's answer, which `answered` holds, or the fixed words that the call was cut off.
   */
  resume(id: string, answered: readonly Answered[]): void {
    const held = this.#get(id);
    if (held?.restored === undefined) {
      return;
    }
    const head = held.restored;
    held.restored = undefined;
    if (!head.whole || !sameAnswers(head, answered)) {
      this.#unwhole(id, held);
      return;
    }
    held.whole = true;
    for (const each of answered) {
      this.#append(id, held, each.text, each.pictures);
    }
    this.#store(id, held);
  }

  /** Whether the work `id` has a record, whole or not: one that does not has run commands nothing recorded, or none at all. */
  has(id: string): boolean {
    return this.#get(id) !== undefined;
  }

  /**
   * `id` read, or is about to read, outside content that nothing recorded: its record is not whole from now on, and a check of who asked is not
   * shown it (it keeps the rule it has without). Every mark that does not say what was read comes here.
   */
  mark(id: string): void {
    this.#unwhole(id, this.#record(id));
    this.#put(id);
  }

  /**
   * `id` read an item of the person's store that came from outside content (`KeptOutside`): a document, a page or a note that someone else's words
   * went into. Marked like any outside read, so what it does next is asked about, but its record stays whole: the read is a command, and the command
   * line records every command's answer (`heard`), so the check is shown the words that made the mark. A work that began somewhere this process
   * does not know has no whole record to keep (`#record`).
   */
  readStore(id: string): void {
    this.#record(id);
    this.#put(id);
  }

  /**
   * The work `id` was handed an approved step's result, which reaches the model as the answer of `sylo card outcome` and no command of the work
   * answered: it is recorded, whole, as the model reads it (`text`), so a check of who asked is shown it as an item of what was read. It is not marked.
   */
  told(id: string, text: string): void {
    const held = this.#get(id) ?? this.#create(id, false);
    this.#append(id, held, answerWords("card outcome", text), []);
    this.#store(id, held);
  }

  /**
   * Reply `seqs` of Sylo's, in the view of `id`, restate outside content; the host reads their words when a check needs them. A reply of a turn that read
   * outside content marks `id` (it is outside words in its view); one that only restated such content (`marks` false) does not, since the mark does not
   * pass from reply to reply (`RESTATED_KEY`): it is only shown to the check, should one be asked.
   */
  carry(id: string, seqs: readonly number[], marks = true): void {
    const held = this.#record(id);
    held.carried = [...new Set([...held.carried, ...seqs])];
    this.#store(id, held);
    // Counted whether or not the reply marks: a restated reply still puts outside words in view.
    this.#bump(id);
    if (marks) {
      this.#put(id, false);
    }
  }

  /** The outside-reading call with `flags` passed the gate of `id`: it is marked now, before its handler, and the record waits for its answer (`heard`). */
  expect(id: string, flags: object): void {
    const held = this.#get(id) ?? this.#create(id, false);
    held.waiting.add(flags);
    this.#store(id, held);
    this.#put(id);
  }

  /**
   * The answer of the call with `flags` is heard: `text` is what the model reads from it, whole, when its handler ran ("" when it did not), and
   * `pictures` the pictures it showed beside it. Every command's answer is recorded, an outside read's or not: a document, a page or a note the work
   * reads can hold words that came from outside. No text, or pictures past the record's most, leave the record not whole. An answer of a work that
   * never began here leaves it not whole.
   */
  heard(id: string, flags: object, text: string | undefined, pictures: readonly RecordedPicture[] = []): void {
    const held = this.#get(id) ?? this.#create(id, false);
    held.waiting.delete(flags);
    if (text === undefined) {
      this.#unwhole(id, held);
    } else if (text !== "" || pictures.length > 0) {
      this.#append(id, held, text, pictures);
    }
    this.#store(id, held);
  }

  /**
   * What the commands of `id` handed the model, when all of it was recorded whole: nothing read gives an empty record. Undefined when anything is
   * missing: a mark that recorded nothing, a call still waiting for its answer (or waiting when the process went), text past the cap, a work that
   * came back after a restart and was not built again from its checkpoint, or a sweep.
   */
  record(id: string): OutsideRecord | undefined {
    if (this.swept(id)) {
      return undefined;
    }
    const held = this.#get(id);
    if (held === undefined) {
      return this.met(id) ? undefined : { items: [], carried: [] };
    }
    if (!held.whole || held.restored !== undefined || held.waiting.size > 0) {
      return undefined;
    }
    return { items: [...held.items], carried: [...held.carried], ...(held.pictures.length === 0 ? {} : { pictures: [...held.pictures] }) };
  }

  /** How many answers the record of `id` holds so far, whole or not: where a step taken now sits among them (`AskedWords.stepAt`). */
  itemCount(id: string): number {
    return this.#get(id)?.items.length ?? 0;
  }

  /** Whether the mark of `id` was dropped by a sweep: its work may have read outside content with nothing left to say so, so it is never clean. */
  swept(id: string): boolean {
    return this.#sweptIds().includes(id);
  }

  /** Whether the kept marks say that `id` read nothing from outside; false for a mark, or a list of them, that isn't in the form it is written in. */
  clean(id: string): boolean {
    const swept: unknown = this.#kv.get(SWEPT_KEY);
    return this.#kv.get(PREFIX + id) === undefined && (swept === undefined || (Array.isArray(swept) && !swept.includes(id)));
  }

  /**
   * Runs `mark`, which marks `id` for words that the ask before a message to a contact counts as clean though this record cannot tell them so: what a routine's run
   * said that read nothing from outside. Only that ask reads it (`excused`), and only until anything else marks `id`; to every other reader the mark is one like any.
   */
  excusing(id: string, mark: () => void): void {
    const only = !this.met(id) || this.excused(id);
    mark();
    if (only && this.met(id)) {
      this.#kv.put(EXCUSED_PREFIX + id, true);
    }
  }

  /** Whether nothing marked `id` but what `excusing` did. */
  excused(id: string): boolean {
    return this.met(id) && this.#kv.get(EXCUSED_PREFIX + id) === true && !this.swept(id);
  }

  /** `id` ended. */
  end(id: string): void {
    this.#drop(id);
    this.#reads.delete(id);
    this.#kv.delete(PREFIX + id);
    this.#kv.delete(EXCUSED_PREFIX + id);
  }

  /**
   * The gate of a turn or task `id`, marking it before an outside-reading command's handler is reached: so the mark is there when the command
   * is dispatched, even if the handler fails or a later call in the same step searches. The call is expected (`expect`): what it hands the model
   * is recorded when the command line hears its answer.
   */
  marking(id: string, inner: CommandGate): CommandGate {
    return (call, signal, asking) => {
      if (readsOutside(`${call.namespace} ${call.action}`, call.gate)) {
        this.expect(id, call.flags);
      }
      return inner(call, signal, asking);
    };
  }

  /** The record of `id`, made when its work first marks it: whole only if nothing marked it before this process knew of it and no head was stored. */
  #record(id: string): Held {
    return this.#get(id) ?? this.#create(id, !this.met(id));
  }

  /** The record of `id` in memory, or, after a restart, read back from its stored head and not whole until the work resumes; undefined when there is none. */
  #get(id: string): Held | undefined {
    const inMemory = this.#held.get(id);
    if (inMemory !== undefined) {
      return inMemory;
    }
    const head = this.#kv.get(RECORD_PREFIX + id);
    if (!isHead(head)) {
      return undefined;
    }
    const held: Held = {
      items: [],
      chars: 0,
      whole: false,
      waiting: new Set(),
      carried: [...head.carried],
      pictures: [],
      restored: head,
    };
    this.#held.set(id, held);
    return held;
  }

  #create(id: string, whole: boolean): Held {
    const held: Held = { items: [], chars: 0, whole, waiting: new Set(), carried: [], pictures: [] };
    this.#held.set(id, held);
    this.#store(id, held);
    const ids = [...this.#recordIds().filter((each) => each !== id), id];
    const dropped = ids.slice(0, Math.max(0, ids.length - MOST_HELD));
    this.#kv.put(RECORDS_KEY, ids.slice(dropped.length));
    for (const old of dropped) {
      this.#drop(old, false);
    }
    return held;
  }

  /** Keeps `text` and its pictures whole; text that would pass the cap, or pictures past the most, give the record up, as a record that cannot be shown whole is never shown, and is not kept. */
  #append(id: string, held: Held, text: string, pictures: readonly RecordedPicture[]): void {
    if (!held.whole) {
      return;
    }
    if (
      held.chars + text.length > MOST_RECORDED_CHARS ||
      held.pictures.length + pictures.length > MOST_RECORDED_PICTURES ||
      pictures.some((each) => each.data.length > MOST_PICTURE_CHARS)
    ) {
      this.#unwhole(id, held);
      return;
    }
    const item = held.items.length;
    held.items.push(text);
    held.chars += text.length;
    held.pictures.push(...pictures.map((picture) => ({ item, picture })));
    this.#bound(id);
  }

  /** Keeps the pictures and the words in memory under their most, together: the oldest records are given up first, the record just added to last. */
  #bound(newest: string): void {
    const size = (held: Held): number => held.pictures.reduce((sum, each) => sum + each.picture.data.length, 0);
    let pictures = [...this.#held.values()].reduce((sum, held) => sum + size(held), 0);
    let chars = [...this.#held.values()].reduce((sum, held) => sum + held.chars, 0);
    for (const [id, held] of [...this.#held].sort(([a], [b]) => (a === newest ? 1 : 0) - (b === newest ? 1 : 0))) {
      if (pictures <= MOST_HELD_PICTURE_CHARS && chars <= MOST_HELD_CHARS) {
        return;
      }
      if (held.items.length > 0 || held.pictures.length > 0) {
        pictures -= size(held);
        chars -= held.chars;
        this.#unwhole(id, held);
      }
    }
  }

  #unwhole(id: string, held: Held): void {
    held.whole = false;
    held.restored = undefined;
    held.items = [];
    held.chars = 0;
    held.pictures = [];
    this.#store(id, held);
  }

  /** Stores the head of the record of `id`: whether it is whole and how far it got, never a word of it. */
  #store(id: string, held: Held): void {
    const head: StoredHead = {
      whole: held.whole && held.restored === undefined,
      items: held.items.length,
      waiting: held.waiting.size,
      carried: held.carried,
      sizes: held.items.map((item) => item.length),
      pictures: held.pictures.length,
    };
    this.#kv.put(RECORD_PREFIX + id, held.restored ?? head);
  }

  /** The record of `id` is gone, from memory and from storage. */
  #drop(id: string, listed = true): void {
    this.#held.delete(id);
    this.#kv.delete(RECORD_PREFIX + id);
    if (listed) {
      const ids = this.#recordIds();
      const left = ids.filter((each) => each !== id);
      if (left.length === 0) {
        this.#kv.delete(RECORDS_KEY);
      } else if (left.length < ids.length) {
        this.#kv.put(RECORDS_KEY, left);
      }
    }
  }

  #recordIds(): string[] {
    const ids: unknown = this.#kv.get(RECORDS_KEY);
    return Array.isArray(ids) ? ids.filter((each): each is string => typeof each === "string") : [];
  }

  #put(id: string, counted = true): void {
    if (counted) {
      this.#bump(id);
    }
    if (!this.met(id)) {
      this.#sweep();
    }
    this.#kv.put(PREFIX + id, this.#now());
    this.#kv.delete(EXCUSED_PREFIX + id);
  }

  #bump(id: string): void {
    this.#reads.set(id, this.reads(id) + 1);
  }

  #sweep(): void {
    const marks = [...this.#kv.list({ prefix: PREFIX })].map(([key, marked]) => ({ key, at: typeof marked === "number" ? marked : 0 }));
    if (marks.length < MOST) {
      return;
    }
    const dropped = marks.sort((a, b) => a.at - b.at).slice(0, MOST / 2);
    // Fail closed: a dropped mark may belong to work that is still going, which would end looking clean. Its id is kept apart.
    this.#kv.put(SWEPT_KEY, [...this.#sweptIds(), ...dropped.map(({ key }) => key.slice(PREFIX.length))].slice(-MOST_SWEPT));
    for (const { key } of dropped) {
      this.#drop(key.slice(PREFIX.length));
      this.#kv.delete(key);
      this.#kv.delete(EXCUSED_PREFIX + key.slice(PREFIX.length));
    }
  }

  #sweptIds(): string[] {
    const held: unknown = this.#kv.get(SWEPT_KEY);
    return Array.isArray(held) ? held.filter((each): each is string => typeof each === "string") : [];
  }
}

const REPLIES_KEY = "memory-search.outside-replies";
/**
 * The replies of turns that only replayed outside content (a task's note, a tracked reply) and wrote a reply of their own, which may restate it. A task
 * that reads one is marked; a turn that reads one is not, or each turn's reply would mark the next for good (a restating reply is one hop from the
 * outside content, and the hop ends there).
 */
export const RESTATED_KEY = "memory-search.outside-restated";
/** The most replies kept for one thread: the newest. A turn replays 40 of a thread's messages, but a reply of the person's can name any old one by id. */
const MOST_REPLIES = 1000;
/** The most side threads kept, the one noted in longest ago going first: a side chat of the rest is read as a clean chat again. The main chat's list is kept besides. */
const MOST_THREADS = 20;
/** The side threads whose drops are kept by id; the oldest past it collapse into one interval for every side thread. */
const MOST_DROPPED_THREADS = 100;
/** The main chat's key in the record. */
const MAIN = "";

/** The oldest and newest message number of what a record dropped. */
interface Interval {
  readonly lo: number;
  readonly hi: number;
}

/** `before` widened to reach every one of `seqs`. */
function reach(before: Interval | undefined, seqs: readonly number[]): Interval {
  return { lo: Math.min(before?.lo ?? Infinity, ...seqs), hi: Math.max(before?.hi ?? -Infinity, ...seqs) };
}

/**
 * The sequence numbers of your Sylo's replies that a turn wrote after reading outside content, per thread, in one kv key. A later turn replays those
 * replies as text, in its view of the conversation or pasted by a reply that names one, and a reply can quote what the earlier turn read, so a turn
 * that has one in view is not the person's clean word for what outside words could steer. A thread's list is its own: the replies of others,
 * however many, never push its out.
 */
export class OutsideReplies {
  readonly #kv: OutsideStorage;
  readonly #key: string;
  readonly #dropped: ((seq: number) => void) | undefined;

  /**
   * `key` names the record: a second one, besides the replies of turns that read outside content, holds the restating replies (`RESTATED_KEY`).
   * `dropped` is told the newest reply a bound made this record forget, so a record that must never fail open can cover everything up to it another way.
   */
  constructor(kv: OutsideStorage, key = REPLIES_KEY, dropped?: (seq: number) => void) {
    this.#kv = kv;
    this.#key = key;
    this.#dropped = dropped;
  }

  /** Reply `seq`, written in side thread `thread` (the main chat when absent), was written by a turn that had read outside content. */
  note(seq: number, thread?: string): void {
    const key = thread ?? MAIN;
    const held = this.#held();
    const mine = held.get(key) ?? [];
    if (mine.includes(seq)) {
      return;
    }
    // Sorted and without repeats, whatever order the replies arrive in: a reply committed again after a restart can come with an older seq.
    held.delete(key);
    const grown = [...mine, seq].sort((a, b) => a - b);
    const forgotten = new Map<string, number[]>();
    const lost = grown.slice(0, Math.max(0, grown.length - MOST_REPLIES));
    if (lost.length > 0) {
      forgotten.set(key, lost);
    }
    held.set(key, grown.slice(-MOST_REPLIES));
    // The main chat's list is never the one dropped: only side threads are counted against the limit.
    const all = [...held].filter(([name]) => name !== MAIN);
    const sides = all.slice(-MOST_THREADS);
    for (const [name, list] of all.slice(0, all.length - sides.length)) {
      forgotten.set(name, [...(forgotten.get(name) ?? []), ...list]);
    }
    const main = held.get(MAIN);
    this.#kv.put(this.#key, Object.fromEntries(main === undefined ? sides : [[MAIN, main], ...sides]));
    this.#forget(forgotten);
    for (const list of forgotten.values()) {
      this.#forgot(list);
    }
  }

  /** What a bound made this record forget is told to `dropped`: its newest reply. */
  #forgot(seqs: readonly number[]): void {
    if (seqs.length > 0) {
      this.#dropped?.(Math.max(...seqs));
    }
  }

  /**
   * What the record has let go of, as an interval of message numbers for each thread it came from (`forgot`): the oldest and the newest it dropped there, kept
   * in a key of its own. A reply inside a thread's interval may have been noted once, and nothing says now. A thread's drops are its own, so dropping an old side
   * thread forgets that thread and not the main chat. The side threads are kept by id up to a limit; past it the oldest of them collapse into one interval that
   * stands for every side thread (the main chat's is never among them).
   */
  #forget(forgotten: ReadonlyMap<string, readonly number[]>): void {
    if (forgotten.size === 0) {
      return;
    }
    const held = this.#droppedRange();
    const threads = new Map(held.threads);
    let collapsed = held.collapsed;
    for (const [thread, seqs] of forgotten) {
      const before = threads.get(thread);
      threads.delete(thread);
      threads.set(thread, reach(before, seqs));
    }
    const sides = [...threads].filter(([thread]) => thread !== MAIN);
    for (const [thread, range] of sides.slice(0, Math.max(0, sides.length - MOST_DROPPED_THREADS))) {
      threads.delete(thread);
      collapsed = reach(collapsed, [range.lo, range.hi]);
    }
    this.#kv.put(`${this.#key}.dropped`, { threads: Object.fromEntries(threads), ...(collapsed === undefined ? {} : { collapsed }) });
  }

  #droppedRange(): { readonly threads: Map<string, Interval>; readonly collapsed: Interval | undefined } {
    const held: unknown = this.#kv.get(`${this.#key}.dropped`);
    const range = (value: unknown): Interval | undefined =>
      typeof value === "object" && value !== null && "lo" in value && "hi" in value && typeof value.lo === "number" && typeof value.hi === "number"
        ? { lo: value.lo, hi: value.hi }
        : undefined;
    if (typeof held !== "object" || held === null) {
      return { threads: new Map(), collapsed: undefined };
    }
    // The first form of the key, one interval for every thread: it stands for the main chat's and the side threads' alike.
    const whole = range(held);
    if (whole !== undefined) {
      return { threads: new Map([[MAIN, whole]]), collapsed: whole };
    }
    const threads = new Map<string, Interval>();
    if ("threads" in held && typeof held.threads === "object" && held.threads !== null) {
      for (const [thread, value] of Object.entries(held.threads)) {
        const dropped = range(value);
        if (dropped !== undefined) {
          threads.set(thread, dropped);
        }
      }
    }
    return { threads, collapsed: "collapsed" in held ? range(held.collapsed) : undefined };
  }

  /**
   * Whether any of `ranges` (`lo` to `hi`, inclusive, in the thread it names, the main chat when none) reaches back into what the record has forgotten of that
   * thread: the record keeps the newest replies only, and an old item outlives it, so a range that may hold a reply it dropped cannot be called clean. A side
   * thread's range is also tested against the interval the oldest dropped side threads collapsed into. Fails closed: whoever reads it takes it as noted.
   */
  forgot(ranges: readonly { readonly lo: number; readonly hi: number; readonly thread?: string | undefined }[]): boolean {
    const { threads, collapsed } = this.#droppedRange();
    const overlaps = (range: { readonly lo: number; readonly hi: number }, dropped: Interval | undefined): boolean =>
      dropped !== undefined && range.lo <= dropped.hi && dropped.lo <= range.hi;
    return ranges.some((range) => {
      const thread = range.thread ?? MAIN;
      return overlaps(range, threads.get(thread)) || (thread !== MAIN && overlaps(range, collapsed));
    });
  }

  /** Whether any of `seqs` is a reply noted so. */
  among(seqs: readonly number[]): boolean {
    const noted = new Set([...this.#held().values()].flat());
    return seqs.some((seq) => noted.has(seq));
  }

  /** Those of `seqs` that are replies noted so. */
  noted(seqs: readonly number[]): number[] {
    const noted = new Set([...this.#held().values()].flat());
    return seqs.filter((seq) => noted.has(seq));
  }

  /** Those replies noted so that lie inside any of `ranges` (`lo` to `hi`, inclusive): the ranges are tested, never expanded into message numbers, so no read is too wide to check. */
  notedIn(ranges: readonly { readonly lo: number; readonly hi: number }[]): number[] {
    if (ranges.length === 0) {
      return [];
    }
    const noted = new Set([...this.#held().values()].flat());
    return [...noted].filter((seq) => ranges.some((range) => range.lo <= seq && seq <= range.hi)).sort((a, b) => a - b);
  }

  /** The record in the order the threads were last noted in; the first form of the key, a plain list, was the main chat's. */
  #held(): Map<string, number[]> {
    const held: unknown = this.#kv.get(this.#key);
    const numbers = (list: unknown): number[] => (Array.isArray(list) ? list.filter((each): each is number => typeof each === "number") : []);
    if (Array.isArray(held)) {
      return new Map([[MAIN, numbers(held)]]);
    }
    if (typeof held !== "object" || held === null) {
      return new Map();
    }
    return new Map(Object.entries(held).map(([thread, list]) => [thread, numbers(list)]));
  }
}

const RUNS_KEY = "memory-search.clean-runs";
/** The most clean tasks kept: the newest. A task whose note has left this list (older, evicted, never listed) reads as outside content: the list fails closed. */
const MOST_RUNS = 1000;

/**
 * The tasks that ended having read no outside content. A task keeps its mark only while it runs (`OutsideMet.end`), but its notes stay in the chat,
 * and a later task that starts with one in its window has that task's words before it. Only a clean task is listed, so the note of any task that is
 * not (one from before this list existed, one pushed out of it, an unknown id, one that read outside content) counts as outside content. Tasks only:
 * a turn's id never enters (a turn's reply is tracked by `OutsideReplies`).
 */
export class CleanRuns {
  readonly #kv: OutsideStorage;
  readonly #key: string;

  constructor(kv: OutsideStorage, key = RUNS_KEY) {
    this.#kv = kv;
    this.#key = key;
  }

  /** The task `runId` ended having read no outside content. */
  note(runId: string): void {
    const held = this.#held();
    if (held.includes(runId)) {
      return;
    }
    this.#kv.put(this.#key, [...held, runId].slice(-MOST_RUNS));
  }

  /** Whether every one of `runIds` is a task noted clean. A task not listed is not known to be clean. */
  allClean(runIds: readonly string[]): boolean {
    const held = new Set(this.#held());
    return runIds.every((id) => held.has(id));
  }

  #held(): string[] {
    const held: unknown = this.#kv.get(this.#key);
    return Array.isArray(held) ? held.filter((each): each is string => typeof each === "string") : [];
  }
}

/** What a set of lines a call is shown rests on (`ShownRests`, `journal-reading.ts`), as far as the marks need it. */
export interface RestsToTest {
  readonly outside: boolean;
  readonly runs: readonly string[];
  readonly ranges: readonly { readonly lo: number; readonly hi: number; readonly thread?: string | undefined }[];
}

/** The records a reader's marking is decided from: the tracked and the restating replies, the tasks that read outside content, and the tasks that ended clean. */
export interface RestRecords {
  readonly replies: Pick<OutsideReplies, "notedIn" | "forgot">;
  readonly restated: Pick<OutsideReplies, "notedIn" | "forgot">;
  readonly runs: Pick<CleanRuns, "allClean">;
  /** Whether the task `runId` has read outside content and is still running (`OutsideMet.met`). */
  readonly met: (runId: string) => boolean;
}

/**
 * Whether a reader that is shown lines resting on `rests` is marked as having read outside content: the one rule that decides it for the Journal (the person's
 * own reading of it, and the day's partition that decides what a call may be shown). A tracked reply lies in the ranges; a task also takes a reply that only
 * restated outside words (a turn does not, or each turn's reply would mark the next); a range reaches back into what a record forgot (the records keep the newest
 * replies, an item outlives them, and a record that cannot say fails closed); the lines are outside words outright; or a task they rest on is met or not listed as
 * clean (a task not listed is not known to be clean).
 */
export function restsOutside(rests: RestsToTest, records: RestRecords, reader: "turn" | "task"): boolean {
  const task = reader === "task";
  return (
    rests.outside ||
    records.replies.notedIn(rests.ranges).length > 0 ||
    (task && records.restated.notedIn(rests.ranges).length > 0) ||
    records.replies.forgot(rests.ranges) ||
    (task && records.restated.forgot(rests.ranges)) ||
    (rests.runs.length > 0 && (rests.runs.some((id) => records.met(id)) || !records.runs.allClean(rests.runs)))
  );
}

/** What the one read of the person's store asks of it: the notes among some ids, the kind of a source, and the marks of some documents. */
export interface ItemOutsideStore {
  /** The kept notes among `ids`. */
  notesOf(ids: readonly number[]): Promise<readonly Note[]>;
  /** The kind of a source by its id, undefined for one not kept. */
  kindOf(source: string): Promise<string | undefined>;
  /** `ArtifactStore.outside`: whether outside words went into each of these documents that are kept; undefined for one with no mark. */
  documents(ids: readonly string[]): Promise<ReadonlyMap<string, boolean | undefined>>;
}

/** An item of the person's store, as the one read function takes it: a note, a page or a document by its id. */
export type StoreItem =
  | { readonly note: Pick<Note, "outside" | "sources"> }
  | { readonly page: Pick<Page, "outside" | "article"> }
  | { readonly document: string; readonly titlesOnly?: true };

/**
 * Whether an item of the person's store holds outside content (the commands spec, rule 37): the one way every reader asks, for a note a command returns, a
 * page it reads, a document it lists or reads, and a chat hit that is a note. The mark is the item's own, set in the step that wrote it from what the work
 * that wrote it had in view (`Note.outside`, `Page.outside`, `ArtifactWords.outside`); a note also holds outside content when it cites mail, a web link or a
 * calendar invite (`citesOutside`), and a page when a note it cites does, which is how an item written before the mark was recorded is read: a note or a
 * page with no mark is the person's own as often as not, so it is read from where its words were learned. A document with no mark is read as outside, since
 * only a model writes one; a listing, which shows titles only, marks only on a document known to be.
 */
export class ItemOutside {
  readonly #store: ItemOutsideStore;

  constructor(store: ItemOutsideStore) {
    this.#store = store;
  }

  /** Whether `item` holds outside content. */
  async of(item: StoreItem): Promise<boolean> {
    if ("note" in item) {
      return item.note.outside === true || (await citesOutside([item.note], (source) => this.#store.kindOf(source)));
    }
    if ("page" in item) {
      if (item.page.outside === true) {
        return true;
      }
      const cited = [...citedNotes(item.page.article)];
      return cited.length > 0 && (await this.any((await this.#store.notesOf(cited)).map((note) => ({ note }))));
    }
    const mark = (await this.#store.documents([item.document])).get(item.document);
    return mark === undefined ? item.titlesOnly !== true : mark;
  }

  /** Whether any of `items` holds outside content. Cited sources are looked up once for all the notes, as a read looks at them. */
  async any(items: readonly StoreItem[]): Promise<boolean> {
    const notes = items.flatMap((item) => ("note" in item ? [item.note] : []));
    if (notes.some((note) => note.outside === true) || (notes.length > 0 && (await citesOutside(notes, (source) => this.#store.kindOf(source))))) {
      return true;
    }
    for (const item of items) {
      if (!("note" in item) && (await this.of(item))) {
        return true;
      }
    }
    return false;
  }
}

/**
 * Whether the answers a checkpoint keeps are every answer the record held: each item's length among theirs and as many pictures, and none of them cut
 * (the checkpoint keeps older pages and pictures shortened, so an answer can be there and still be less than what was read).
 */
function sameAnswers(head: StoredHead, answered: readonly Answered[]): boolean {
  if (head.sizes === undefined || head.sizes.length !== head.items || answered.some((each) => each.cut === true)) {
    return false;
  }
  const left = answered.map((each) => each.text.length);
  for (const size of head.sizes) {
    const at = left.indexOf(size);
    if (at === -1) {
      return false;
    }
    left.splice(at, 1);
  }
  return answered.reduce((sum, each) => sum + each.pictures.length, 0) >= (head.pictures ?? 0);
}

function isHead(value: unknown): value is StoredHead {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const head = value as Partial<StoredHead>;
  return typeof head.whole === "boolean" && typeof head.items === "number" && typeof head.waiting === "number" && Array.isArray(head.carried);
}

/**
 * What the commands of a run handed the model, as its checkpoint keeps it: each command's result in order, then the answers of the step a restart
 * cut into that its ledger kept, each in the words the record keeps (`sylo <namespace> <action> answered: <text>`) with the pictures it showed.
 */
export function answeredOf(state: RunState): Answered[] {
  const commands = new Map<string, string>();
  const answered: Answered[] = [];
  const namespaces = commandNames();
  for (const message of state.messages) {
    if (message.role === "assistant") {
      for (const part of message.content.filter((each) => each.type === "toolCall")) {
        commands.set(part.id, String(commandOfCall(part.arguments)));
      }
    } else if (message.role === "toolResult") {
      answered.push(resultAnswered(commands.get(message.toolCallId), message.content, namespaces));
    }
  }
  for (const entry of Object.values(state.ledger)) {
    if (entry.outcome !== undefined) {
      answered.push({ text: answerWords(entry.outcome.action, entry.outcome.text), pictures: [] });
    }
  }
  return answered;
}

function isRecorded(mimeType: string): mimeType is RecordedPicture["mimeType"] {
  return mimeType === "image/jpeg" || mimeType === "image/webp";
}

/** A command's result in the record's words, from the command the model wrote and the parts the model read. */
function resultAnswered(
  command: string | undefined,
  content: Extract<RunState["messages"][number], { role: "toolResult" }>["content"],
  namespaces: ReadonlyMap<string, ReadonlySet<string>>,
): Answered {
  const [sylo, namespace, action] = spelledAsTool(command ?? "", namespaces)
    .trim()
    .split(/\s+/u);
  const text = content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  const pictures = content.flatMap((part) => (part.type === "image" && isRecorded(part.mimeType) ? [{ mimeType: part.mimeType, data: part.data }] : []));
  const cut = content.some((part) => part.type === "image" && !isRecorded(part.mimeType));
  const named = sylo === "sylo" && namespace !== undefined && action !== undefined;
  return { text: answerWords(named ? `${namespace} ${action}` : undefined, text), pictures, ...(cut ? { cut } : {}) };
}

/**
 * `command` as the tool reads it: a call that leaves `sylo` off (`note add --text "x"`) is the call with it (`CommandLine.spelled`), so after a restart its answer keeps
 * the `sylo <namespace> <action> answered:` label as one written in full does. A namespace is one of the catalogue's, or `help`.
 */
function spelledAsTool(command: string, namespaces: ReadonlyMap<string, ReadonlySet<string>>): string {
  const trimmed = command.trimStart();
  const [head = ""] = trimmed.split(/\s/u, 1);
  return head !== "sylo" && (head === "help" || namespaces.has(head)) ? `sylo ${trimmed}` : command;
}

/** What the record keeps of a command's answer (`Sylo.#heardAnswer`): `sylo <namespace> <action> answered: <text>`. */
function answerWords(action: string | undefined, text: string): string {
  return action === undefined ? text : `sylo ${action} answered: ${text}`;
}
