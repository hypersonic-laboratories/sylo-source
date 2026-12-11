// What fills the prompt's home slots for one person: their brief in USER.md, everywhere your Sylo works, the keys-only index of their
// notes' subjects in MEMORY.md, and Lately, a few lines of what is going on this week, in the conversation's turns. Each is made again only
// when what it is made from changes: the brief when it is written or read back, the index when a note or a page is written or the setting for
// what is kept changes, Lately when a note, a to-do or a task changes, or the day turns. Never per message. All live in this object's
// instance alone, made while keys are held and gone with them. Lately is made by code from what is kept (`@sylo/loop/lately`): no model, no
// storage of its own.

import type { BriefRead } from "@sylo/loop/brief";
import { composedBriefLines, PERSON_SET_SECTIONS, renderBrief } from "@sylo/loop/brief";
import { eligibleNotes } from "@sylo/loop/brief-compose";
import type { Domain } from "@sylo/loop/domains";
import { type PlanFact, planFacts, planProfile } from "@sylo/loop/feed-plan";
import { type GeneralMemory, renderable, renderGeneralMemory } from "@sylo/loop/general-memory";
import { renderKnowHow } from "@sylo/loop/know-how";
import { type LatelyInput, latelyLines, latelyNotes, renderLately } from "@sylo/loop/lately";
import { type ProfileInput, renderPreload, renderProfile } from "@sylo/loop/profiles";
import {
  MESSAGE_PEOPLE,
  NAMED_PEOPLE,
  type NamedPeople,
  namesByRelation,
  type RecallBlock,
  type RecallIndex,
  type RecallPerson,
  recallBlock,
  recallIndex,
  TASK_CUTOFF,
  WHOLE_PEOPLE,
} from "@sylo/loop/recall";
import { type KeepingRead, MAX_NOTES, MAX_PAGES, type Note, type NoteStore, type Page, type PageStore } from "@sylo/loop/store";
import { type IndexedSubject, indexSubjects, notesHeld, renderIndex } from "@sylo/loop/subject-index";
import { type TasteSheet, tasteSheet } from "@sylo/loop/tastes";
import { TOLD_RECALL_NOTES, withToldNotes } from "@sylo/loop/told";
import type { PromptSlots } from "@sylo/loop/turns";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import type { KnowHowRecord } from "@sylo/protocol/client/know-how";
import { SealedStoreLocked } from "./sealed-store.ts";

export interface HomeHost {
  /** The person's brief as it is kept now. */
  readonly brief: () => Promise<BriefRead>;
  /** What your Sylo learned about working with the person, as it is kept now; undefined where none is kept. Absent where there is no such record. */
  readonly knowHow?: () => Promise<KnowHowRecord | undefined>;
  readonly notes: Pick<NoteStore, "list">;
  /** What changes whenever the notes do, and with whatever store the ids belong to: content-free. */
  readonly notesStamp: () => string;
  /** The person's pages, whose facts' kinds join their subjects' lines; none when absent. */
  readonly pages?: Pick<PageStore, "list">;
  /** What changes whenever a page does, whoever changed it: content-free. */
  readonly pagesStamp?: () => string;
  /** The setting for what is kept as last read; undefined while none was. */
  readonly keeping: () => KeepingRead | undefined;
  /** The person's local day at a time, `YYYY-MM-DD`; UTC when none is given. */
  readonly dayOf?: (at: number) => Promise<string>;
  readonly now?: () => number;
  /** How long between two turns the conversation still reads the index it read (`STEADY_MS` when absent). */
  readonly steadyMs?: number;
  /** The titles the person wrote on their open to-dos, and what changes whenever the list does; absent where there is no list. */
  readonly todos?: () => Promise<readonly string[]>;
  readonly todosStamp?: () => string;
  /** The titles of the tasks going in the background. In memory only: the stamp made of them is never kept or logged. */
  readonly tasks?: () => readonly string[];
  /**
   * How near the meaning of `message` is to each of the notes `ids` name, by id; undefined when it can't be worked out in the short time a turn
   * gives it (no embedding model, a slow answer, the day's room spent), and recall then goes by words alone. Never throws.
   */
  readonly meaning?: (message: string, ids: ReadonlySet<number>, waitMs?: number) => Promise<ReadonlyMap<number, number> | undefined>;
  /** The told notes (what your Sylo said) nearest a message in meaning, best first (`MemoryIndexDesk.toldNear`), for a message's recall. Never throws. */
  readonly toldNear?: (message: string, limit: number) => Promise<readonly Note[]>;
  /** Reads what `meaning` compares a message with, ahead of the first message that needs it. Never throws. */
  readonly warmMeaning?: () => void;
  /**
   * The people Personal Info keeps (the name they call them and who they are to them), so a message that names one by who they are ("my wife") recalls
   * them; undefined while it can't be read. Absent where there is none.
   */
  readonly people?: () => Promise<readonly RecallPerson[] | undefined>;
  /** The block of core memory the prompt carries now, where the account has it; undefined for none. Never throws. */
  readonly coreMemory?: () => Promise<string | undefined>;
  /**
   * Lab: whether the general memory is in effect. USER.md then keeps only the sections the person sets, the composed ones (who they are, how they like to be
   * talked to) are lines of its About them, and MEMORY.md's index is not made: its subjects are the People section. Absent, or false, everything is as it was.
   */
  readonly generalMemory?: () => boolean;
  /** Lab: the open reminders, routines and standing asks, worded for the Commitments section, each with a stable slot. Absent where there are none. */
  readonly commitments?: () => Promise<readonly { readonly slot: string; readonly line: string }[]>;
  /** Something failed that the person can't see, for the error tracker: never anything of a note or the brief. */
  readonly failed: (error: unknown) => void;
}

/** Where the work runs: the conversation's turns get the index too, a background task the brief alone. */
export type HomePlace = "conversation" | "task";

interface LatelyMade {
  readonly all: readonly string[];
  readonly chat: readonly string[];
  /** `all` and the notes a turn wrote while answering a message, for the feed planner alone (`LatelyInput.turnNotes`). */
  readonly planner: readonly string[];
  /** The notes whose words `chat` holds. */
  readonly chatNotes: readonly LatelyInput["notes"][number][];
}

/**
 * The notes as one filling of the slots reads them: once for the index and Lately together, where each read them whole (a sealed store opens
 * every note for that). What was read is handed out again only while the notes' stamp is the one read before the list was, so no change is
 * hidden from either.
 */
type NotesOnce = () => Promise<readonly Note[]>;
type GeneralInput = ProfileInput & { readonly now: number; readonly today: string; readonly pages: readonly Page[] };

/** The fewest letters a message needs for its meaning to be compared with the notes'. */
const RECALL_MEANING_LETTERS = 12;
/** How long a task's recall waits for the embedding of its brief: a message's turn waits `RECALL_WAIT_MS`, as the person is waiting; a task is not waited on. */
export const TASK_RECALL_WAIT_MS = 1500;

/** The most code points of a message that recall reads. */
const RECALL_WORDS_POINTS = 2000;
/** How long an index made without the pages is kept: a batch's prefetch and its turn share it; after that the pages are tried again. */
const UNWEIGHED_KEPT_MS = 10_000;

/** A quote shorter than this is too plain to say which message it is ('yes'): it hides nothing. */
const HIDDEN_QUOTE_MIN = 8;

/** How long between two turns the conversation still reads the index it read (`steadyIndex`): about how long a provider keeps a prompt it has read. */
export const STEADY_MS = 5 * 60_000;

/** What an index says, as a set of parts (the names it lists, in memory only), so a later one can be told to add to it or to take something away. */
interface IndexCover {
  readonly leaveOut: string;
  readonly parts: ReadonlySet<string>;
}

/** How the index counts the notes that name a subject: in steps that only ever rise as notes are added, so a step is not something the index lost. */
const isNoteStep = (hold: string): boolean => hold === notesHeld(1) || hold === notesHeld(2) || hold === notesHeld(5);

/**
 * What an index says, subject by subject: the names, what is held about each (bar the count of notes, which only steps up) and the line about a person.
 * Written as the index is made, so a page rewritten with a new fact, or a note added, adds to it, and only what the index said and no longer says
 * (a subject gone, a kind of fact, a person's line) is something taken back.
 */
function saysOf(subjects: readonly IndexedSubject[], leaveOut: readonly string[]): IndexCover {
  return {
    leaveOut: JSON.stringify(leaveOut),
    parts: new Set(
      subjects.flatMap((subject) => [
        `s:${subject.name}:${subject.kind}`,
        ...subject.holds.filter((hold) => !isNoteStep(hold)).map((hold) => `h:${subject.name}:${hold}`),
        ...(subject.summary === undefined ? [] : [`m:${subject.name}:${subject.summary}`]),
      ]),
    ),
  };
}

/** Whether everything `held` was made from is still there, as it was: the later index has added to it and taken nothing away. */
function stillStands(held: IndexCover, later: IndexCover): boolean {
  return held.leaveOut === later.leaveOut && [...held.parts].every((part) => later.parts.has(part));
}

/** A note as a turn quoted it: its number and when its words last changed, as one string a set can hold. */
export function stampOf(note: Pick<Note, "id" | "at" | "changed">): string {
  return stampKey(note.id, note.changed ?? note.at);
}

export function stampKey(id: number, words: number): string {
  return `${id}:${words}`;
}

export class HomeDesk {
  readonly #host: HomeHost;
  /** The brief as USER.md holds it, once made: undefined until then, and again once the brief changes. */
  #user: { readonly general: boolean; readonly text: string | undefined } | undefined;
  /** What was learned as AGENTS.md and TOOLS.md hold it, once made: until what is learned changes, or the topics left out do. */
  #learned: { readonly leaveOut: string; readonly agents: string | undefined; readonly tools: string | undefined } | undefined;
  /** The index as MEMORY.md holds it, with what it was made from. */
  #memory: { readonly stamp: string; readonly text: string | undefined; readonly cover?: IndexCover } | undefined;
  /**
   * The index the conversation's prompt has been reading while its provider's cache was warm (`steadyIndex`): a new note does not change it until the
   * conversation has been idle for `STEADY_MS`, so one more note does not make the provider read the whole history again.
   */
  #steady: { readonly at: number; readonly text: string; readonly cover: IndexCover } | undefined;
  /**
   * Lately's lines with what they were made from: `all` for the feed planner and a future ideas gather, and `chat` for the prompt's slot, which
   * leaves out the tasks going because the prompt already lists them.
   */
  #lately: { readonly stamp: string; readonly lines: LatelyMade } | undefined;
  /** The latest read of the notes any filling of the slots made, so recall in the same turn does not read them again while the stamp is the same. */
  #listed: { readonly stamp: string; readonly notes: Promise<readonly Note[]> } | undefined;
  /** Lab: what the general memory, a profile and a pre-load of one turn are made from, read once while the notes, pages, setting and day stay the same. */
  #general: { readonly stamp: string; readonly input: GeneralInput } | undefined;
  /**
   * The notes recall matches a message to, made again when the notes or the topics left out change. `until` is set on an index made without the pages (they could
   * not be read): it is kept only that long, so the prefetched index and the turn's recall are one index (one embedding request), and the next message tries the pages again.
   */
  #recalling: { readonly stamp: string; readonly index: RecallIndex; readonly until?: number } | undefined;
  /**
   * One more each time everything made is dropped, and, for the brief, each time it changes: what a read still out when either moved on
   * finds is handed to the work that asked and never kept, so no change, no read-back and no drop of the keys is hidden by a read begun
   * before it.
   */
  #dropped = 0;
  #briefMoved = 0;
  #knowMoved = 0;
  /**
   * The meaning of the words a batch waits with, begun while the batch stays open (`prefetch`), for the recall of exactly those words against the
   * index it was begun on. Used once, and dropped with the keys.
   */
  #early:
    | {
        readonly message: string;
        readonly made: Promise<{ readonly index: RecallIndex; readonly meaning: Promise<ReadonlyMap<number, number> | undefined> } | undefined>;
      }
    | undefined;
  /** The meaning scores the last message's recall made, by its words, for that turn's taste sheet (`tastes`). In memory only, dropped with the keys. */
  #scored: { readonly message: string; readonly meaning: ReadonlyMap<number, number> | undefined } | undefined;
  /** The warming under way (`warm`), and whether it was asked for again meanwhile. */
  #warming: Promise<void> | undefined;
  /** The index being made, so a recall that asks for it meanwhile shares the read. */
  #indexing: { readonly stamp: string; readonly index: Promise<RecallIndex> } | undefined;
  #warmAgain = false;

  constructor(host: HomeHost) {
    this.#host = host;
  }

  /**
   * What fills the slots for work that starts now in `place`. Never throws: without keys, or when one can't be made, that slot is left to
   * its seed, and a failure other than the keys' is reported.
   */
  async slots(place: HomePlace): Promise<PromptSlots> {
    const general = this.#host.generalMemory?.() === true;
    const user = await this.#guarded(() => this.#brief(general));
    const notes = this.#notesOnce();
    // Lab's general memory carries the subject index as its People section: the prefix keeps neither it nor the composed brief sections.
    const memory = place === "conversation" && !general ? this.#steadyIndex(await this.#guarded(() => this.#index(notes))) : undefined;
    const lately = place === "conversation" ? await this.#guarded(async () => renderLately((await this.#latelyLines(notes))?.chat ?? [])) : undefined;
    const learned = await this.#learnedSlots();
    // Core memory, where the account has it: read as the conversation got going (the desk keeps it steady), in a conversation's prompt and a task's.
    const core = await this.#host.coreMemory?.();
    return {
      ...(core === undefined ? {} : { core }),
      ...(user === undefined ? {} : { user }),
      ...(memory === undefined ? {} : { memory }),
      ...(lately === undefined ? {} : { lately }),
      ...(learned?.agents === undefined ? {} : { agents: learned.agents }),
      ...(learned?.tools === undefined ? {} : { tools: learned.tools }),
    };
  }

  /**
   * What your Sylo learned about working with the person, in the two slots that hold it (AGENTS.md and TOOLS.md, 640 tokens in all). None while the
   * setting for what is kept can't be read or Remember is off, and a line under a topic the person leaves out is left out. Made again only when what is
   * learned changes or the topics do. Never throws.
   */
  async #learnedSlots(): Promise<{ readonly agents: string | undefined; readonly tools: string | undefined } | undefined> {
    if (this.#host.knowHow === undefined) {
      return undefined;
    }
    try {
      const keeping = this.#host.keeping();
      if (keeping === undefined || keeping.state === "unavailable" || (keeping.state === "set" && !keeping.keeping.remember)) {
        return undefined;
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const key = JSON.stringify(leaveOut);
      if (this.#learned?.leaveOut === key) {
        return this.#learned;
      }
      const [dropped, moved] = [this.#dropped, this.#knowMoved];
      const record = await this.#host.knowHow();
      const rendered =
        record === undefined ? {} : renderKnowHow({ ...record, lines: record.lines.filter((line) => !leftOutBy(leaveOut, [line.text])) }, Date.now());
      const made = { leaveOut: key, agents: rendered.agents, tools: rendered.tools };
      if (dropped === this.#dropped && moved === this.#knowMoved) {
        this.#learned = made;
      }
      return made;
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /** What was learned changed (a reflection wrote, or the person had a line forgotten): AGENTS.md and TOOLS.md are made again for the next work that starts. */
  knowHowChanged(): void {
    this.#learned = undefined;
    this.#knowMoved += 1;
  }

  /**
   * The lines of Lately, for the feed planner and the idea round: the same lines the chat prompt's slot holds, made again only when
   * they change. None without keys, or while the setting for what is kept can't be read. Never throws.
   */
  async lately(): Promise<readonly string[]> {
    return (await this.#guardedLines(() => this.#latelyLines()))?.all ?? [];
  }

  /**
   * Lately's lines for the feed planner: `lately()` and the notes a turn wrote while answering a message of the person's, which a new person's first
   * edition would otherwise wait for the sweep to see. The planner has no tools, and its queries are checked. None without keys. Never throws.
   */
  async latelyForPlanner(): Promise<readonly string[]> {
    return (await this.#guardedLines(() => this.#latelyLines()))?.planner ?? [];
  }

  /**
   * Who the person is and what matters most to them, for the feed planner alone: the identity lines of their brief and their heaviest facts, each
   * checked as Lately's lines are (`planProfile`, `planFacts`). None while the setting for what is kept can't be read (nothing says which topics are
   * left out), or without keys. Never throws.
   */
  async standingForPlanner(): Promise<{ readonly profile: readonly string[]; readonly facts: readonly PlanFact[]; readonly leaveOut?: readonly string[] }> {
    try {
      const keeping = this.#host.keeping();
      if (keeping === undefined || keeping.state === "unavailable") {
        return { profile: [], facts: [] };
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const read = await this.#host.brief();
      const entries = read.state === "set" ? read.brief.entries : [];
      return {
        profile: planProfile(entries, leaveOut),
        facts: planFacts(await this.#notesOnce()(), leaveOut, this.#host.now?.() ?? Date.now()),
        leaveOut,
      };
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return { profile: [], facts: [] };
    }
  }

  /**
   * What shows a message of the person's is where a sensitive note came from: the seq a turn kept it for, and the lower-cased quote the sweep kept
   * it by. The feed planner is shown none of those messages, whatever else they say. Undefined where it cannot be known (no keys, a failed read):
   * the caller then shows nothing. Never throws.
   */
  async hiddenFromPlanner(): Promise<{ readonly seqs: ReadonlySet<number>; readonly quotes: readonly string[] } | undefined> {
    try {
      const notes = (await this.#host.notes.list({ limit: MAX_NOTES })).filter((note) => note.sensitive === true);
      const quotes = notes.flatMap((note) =>
        (note.sources ?? []).flatMap((ref) => (ref.quote === undefined || ref.quote.trim().length < HIDDEN_QUOTE_MIN ? [] : [ref.quote.trim().toLowerCase()])),
      );
      return { seqs: new Set(notes.flatMap((note) => (note.seq === undefined ? [] : [note.seq]))), quotes };
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /**
   * The notes, read once for whoever asks within one filling of the slots: the stamp is read before the list, and a later ask gets that list
   * only while the stamp is still the one read before it.
   */
  #notesOnce(): NotesOnce {
    let read: { readonly stamp: string; readonly notes: Promise<readonly Note[]> } | undefined;
    return () => {
      const stamp = this.#host.notesStamp();
      if (read?.stamp !== stamp) {
        const notes = this.#host.notes.list({ limit: MAX_NOTES });
        const made = { stamp, notes };
        read = made;
        this.#listed = made;
        // A list that failed is asked for again by the next that needs it, as each read its own before.
        notes.catch(() => {
          if (read === made) {
            read = undefined;
          }
          if (this.#listed === made) {
            this.#listed = undefined;
          }
        });
      }
      return read.notes;
    };
  }

  /** The notes whose words the conversation prompt's Lately slot holds now, so a caller can tell where they were learned. Never throws. */
  async latelyNotes(): Promise<LatelyMade["chatNotes"]> {
    return (await this.#guardedLines(() => this.#latelyLines()))?.chatNotes ?? [];
  }

  /**
   * The kept notes among `ids`, as a recall block names them, told notes included (`withToldNotes` adds theirs), so what reads them is marked by them as by any
   * note: an import's told note is outside. Never throws.
   */
  async notesOf(ids: readonly number[]): Promise<readonly Note[]> {
    try {
      const wanted = new Set(ids);
      const found = (await this.#notesOnce()()).filter((note) => wanted.has(note.id));
      if (found.length === wanted.size) {
        return found;
      }
      // Ids the person's notes don't hold may be told notes, which no read lists unless it asks.
      const told = (await this.#host.notes.list({ limit: MAX_NOTES, withTold: true })).filter((note) => note.told !== undefined && wanted.has(note.id));
      return [...found, ...told];
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return [];
    }
  }

  /**
   * Which of the notes a turn quoted (by number, with the stamp of their words) may still be shown as they were: each is kept now, its words are the ones
   * quoted, and it is one recall would still put in front of the model (not archived, sensitive or about a topic they leave out). Read from the notes
   * as they are now, never from a cache: a replay of what a forgotten, edited or newly sensitive note said has no way past it. Undefined while that can't be
   * judged (the keys are not held, or the setting for what is kept can't be read): nothing then stands. Never throws.
   */
  async standing(quoted: readonly (readonly [number, number])[]): Promise<ReadonlySet<string> | undefined> {
    try {
      const keeping = this.#host.keeping();
      if (keeping === undefined || keeping.state === "unavailable") {
        return undefined;
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const wanted = new Set(quoted.map(([id]) => id));
      // Told notes too: recall quotes the ones it offered (`withToldNotes`), and a quoted note that is still kept still stands.
      const notes = await this.#host.notes.list({ limit: MAX_NOTES, withTold: true });
      const held = eligibleNotes({ notes, leaveOut }, { imported: true, replaced: true, theirTurn: true });
      return new Set(held.filter(({ note }) => wanted.has(note.id)).map(({ note }) => stampOf(note)));
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /**
   * What the notes call to mind for the words of a message of the person's, to put after it: the notes those words point at, in a block, by their
   * words and, where the embedding answers within a moment, by their meaning. None without keys, while the setting for what is kept can't be read (nothing says which topics are left out), when no note speaks to
   * the words, or when a read fails (reported unless it is the keys). Never throws.
   */
  async recall(
    words: string,
    work: { readonly task: true; readonly owns: boolean; readonly named?: boolean } | undefined = undefined,
  ): Promise<RecallBlock | undefined> {
    try {
      const ready = await this.#recallReady();
      if (ready === undefined) {
        return undefined;
      }
      const { index, now } = ready;
      const message = Array.from(words).slice(0, RECALL_WORDS_POINTS).join("");
      // Small talk ("thanks", "ok") has no meaning worth a call to compare.
      // A task's brief is asked for apart from the messages: it leaves a waiting batch's early meaning alone, waits longer for the embedding (a task starts in
      // the background, so nothing visible waits on it), and takes notes standing nearer the lower `TASK_CUTOFF`, so a preference for that kind of errand reaches it; where `work.named` (the person's own brief, no skill) the people it names have their own notes read whole (`NAMED_PEOPLE`).
      const meaning = this.#hasMeaning(message)
        ? await (work === undefined ? this.#meaning(message, index) : this.#meaningOf(message, index, TASK_RECALL_WAIT_MS))
        : undefined;
      // A message, and a task the person's own brief names people in, read the people it names whole, Personal Info's by who they are ("my wife") too.
      const named = work === undefined || work.named === true;
      const people = named && namesByRelation(message) ? await this.#people() : undefined;
      // A message is offered the told notes nearest it in meaning, past a higher bar than a fact's, after the person's own (`#toldFor`).
      const told = await this.#toldFor(message, work);
      const block = recallBlock({
        index,
        message,
        now,
        ...(meaning === undefined ? {} : { meaning }),
        ...(people === undefined ? {} : { people }),
        dated: true,
        ...(work === undefined
          ? { namedPeople: this.#messagePeople(), forMessage: true }
          : { cutoff: TASK_CUTOFF, saysSensitive: work.owns, ...(work.named === true ? { namedPeople: NAMED_PEOPLE } : {}) }),
      });
      return withToldNotes(block, told);
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /**
   * The told notes a message is offered: the nearest in meaning, past a higher bar than a fact's (`TOLD_RECALL_COSINE`), never for a task's brief. By meaning and not
   * by its words, so a message in any language that asks after what was said is offered them.
   */
  async #toldFor(message: string, work: object | undefined): Promise<readonly Note[]> {
    // Small talk ("thanks", "ok") has no meaning worth comparing, as for the facts.
    return work === undefined && this.#hasMeaning(message) ? ((await this.#host.toldNear?.(message, TOLD_RECALL_NOTES)) ?? []) : [];
  }

  /**
   * Lab: the taste sheet for a fits turn (`tasteSheet`), from the notes as they are now, the domains the intake plan named and the meaning scores the
   * recall of exactly these words made: no embedding is asked for here, so a turn whose recall had none picks by domain alone. None without keys, while the setting for what is
   * kept can't be read, or when no note bears on it. Never throws.
   */
  async tastes(words: string, domains: readonly Domain[]): Promise<TasteSheet | undefined> {
    try {
      const keeping = this.#host.keeping();
      if (keeping === undefined || keeping.state === "unavailable") {
        return undefined;
      }
      const message = Array.from(words).slice(0, RECALL_WORDS_POINTS).join("");
      const scored = this.#scored?.message === message ? this.#scored.meaning : undefined;
      const now = this.#host.now?.() ?? Date.now();
      return tasteSheet({
        notes: await this.#notesOnce()(),
        domains,
        meaning: scored ?? new Map(),
        leaveOut: keeping.state === "set" ? keeping.keeping.leaveOut : [],
        today: (await this.#host.dayOf?.(now)) ?? new Date(now).toISOString().slice(0, 10),
      });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /** How many people a message's recall reads whole: lab's general memory reads up to two pages whole, the default mode four lines each. */
  #messagePeople(): NamedPeople {
    return this.#host.generalMemory?.() === true ? WHOLE_PEOPLE : MESSAGE_PEOPLE;
  }

  /** The people Personal Info keeps, or undefined while they can't be read (recall then names people by their notes alone). Never throws. */
  async #people(): Promise<readonly RecallPerson[] | undefined> {
    try {
      return await this.#host.people?.();
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /** Small talk ("thanks", "ok") has no meaning worth a call to compare. */
  #hasMeaning(message: string): boolean {
    return (message.match(/\p{L}/gu)?.length ?? 0) >= RECALL_MEANING_LETTERS;
  }

  /** How near the meaning of `message` is to the notes of `index`: the answer begun while its batch was open when it is the same words on the same index (waited for, not asked a second time). */
  async #meaning(message: string, index: RecallIndex): Promise<ReadonlyMap<number, number> | undefined> {
    const early = this.#early;
    this.#early = undefined;
    const made = early?.message === message ? await early.made : undefined;
    const meaning = await (made?.index === index ? made.meaning : this.#meaningOf(message, index));
    // A message's scores are kept for its taste sheet (lab's standing tastes), which asks no embedding of its own (`tastes`).
    this.#scored = { message, meaning };
    return meaning;
  }

  /**
   * The words of a batch the person has sent and that a turn will start on once the batch closes: the index and the meaning of the words are made
   * now, while the batch stays open, so the turn's recall finds them (or waits for them, rather than asking again). Returns at once and never
   * throws; what it makes is used only by a recall of exactly these words, once.
   */
  prefetch(words: string): void {
    const message = Array.from(words).slice(0, RECALL_WORDS_POINTS).join("");
    if (!this.#hasMeaning(message) || this.#early?.message === message) {
      return;
    }
    const dropped = this.#dropped;
    const made = this.#recallReady().then(
      (ready) => (ready === undefined || dropped !== this.#dropped ? undefined : { index: ready.index, meaning: this.#meaningOf(message, ready.index) }),
      (error: unknown) => {
        if (!(error instanceof SealedStoreLocked)) {
          this.#host.failed(error);
        }
        return undefined;
      },
    );
    this.#early = { message, made };
  }

  /** The index recall matches a message to, as of now; undefined while the setting for what is kept can't be read. */
  async #recallReady(): Promise<{ readonly index: RecallIndex; readonly now: number } | undefined> {
    const keeping = this.#host.keeping();
    if (keeping === undefined || keeping.state === "unavailable") {
      return undefined;
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const now = this.#host.now?.() ?? Date.now();
    const today = (await this.#host.dayOf?.(now)) ?? new Date(now).toISOString().slice(0, 10);
    return { index: await this.#recallIndex(leaveOut, now, today), now };
  }

  /**
   * Makes now what the next turn would otherwise make as it starts: the slots (the brief, the index, Lately), the index recall matches a message
   * to, and what its meaning is compared with. A turn that finds them made starts at once; one that starts while they are being made shares that
   * read (`#listed`). One at a time, and asked again while it runs, it goes round once more, so a change that lands mid-way is not missed. Held
   * like everything made, in this object's memory while the keys are, and dropped with them. Never throws.
   */
  warm(): Promise<void> {
    if (this.#warming !== undefined) {
      this.#warmAgain = true;
      return this.#warming;
    }
    const warming = (async () => {
      try {
        do {
          this.#warmAgain = false;
          await this.slots("conversation");
          await this.#recallReady();
          this.#host.warmMeaning?.();
        } while (this.#askedAgain());
      } catch (error) {
        // The keys went (nothing to make) or a read failed: the next turn makes what it needs, as it did before this.
        if (!(error instanceof SealedStoreLocked)) {
          this.#host.failed(error);
        }
      }
    })().finally(() => {
      this.#warming = undefined;
    });
    this.#warming = warming;
    return warming;
  }

  /** Whether a warming was asked for while one ran; a method, so the loop reads it afresh. */
  #askedAgain(): boolean {
    return this.#warmAgain;
  }

  async #meaningOf(message: string, index: RecallIndex, waitMs?: number): Promise<ReadonlyMap<number, number> | undefined> {
    try {
      return await this.#host.meaning?.(message, new Set(index.docs.map(({ note }) => note.id)), waitMs);
    } catch (error) {
      this.#host.failed(error);
      return undefined;
    }
  }

  /** The index of the notes recall draws on; the stamp is read before the notes, so a note written while they are read is seen by the next message. One being made is shared by whoever asks for the same stamp meanwhile. */
  #recallIndex(leaveOut: readonly string[], now: number, today: string): Promise<RecallIndex> {
    // The day is in the stamp: a short fact is left out from the day after its last, with no note changing.
    // The pages are in it too: how much the person set a page to matter moves what comes first (`@sylo/loop/page-matters`).
    const stamp = `${this.#host.notesStamp()}\n${this.#host.pagesStamp?.() ?? ""}\n${JSON.stringify(leaveOut)}\n${today}`;
    if (this.#recalling?.stamp === stamp && (this.#recalling.until === undefined || now < this.#recalling.until)) {
      return Promise.resolve(this.#recalling.index);
    }
    if (this.#indexing?.stamp === stamp) {
      return this.#indexing.index;
    }
    const dropped = this.#dropped;
    const listed = this.#listed?.stamp === this.#host.notesStamp() ? this.#listed.notes : this.#host.notes.list({ limit: MAX_NOTES });
    const making = { stamp, index: this.#makeIndex(listed, { now, today, leaveOut }, stamp, dropped) };
    this.#indexing = making;
    const done = (): void => {
      if (this.#indexing === making) {
        this.#indexing = undefined;
      }
    };
    making.index.then(done, done);
    return making.index;
  }

  async #makeIndex(
    listed: Promise<readonly Note[]>,
    at: { readonly now: number; readonly today: string; readonly leaveOut: readonly string[] },
    stamp: string,
    dropped: number,
  ): Promise<RecallIndex> {
    // the pages are read while the notes are, not after them
    const [notes, pages] = await Promise.all([listed, this.#weighedPages()]);
    const index = recallIndex({
      notes,
      ...at,
      ...(pages === undefined ? {} : { pages }),
      withoutReplaced: true,
    });
    if (dropped === this.#dropped) {
      this.#recalling = { stamp, index, ...(pages === undefined ? { until: at.now + UNWEIGHED_KEPT_MS } : {}) };
    }
    return index;
  }

  /** The person's pages, for the weight they gave them; undefined where they can't be read just now, and recall is as it was: the weight only reorders. */
  async #weighedPages(): Promise<readonly Page[] | undefined> {
    try {
      return (await this.#host.pages?.list({ limit: MAX_PAGES })) ?? [];
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
      this.#host.failed(error);
      return undefined;
    }
  }

  /** The brief changed: USER.md is made again for the next work that starts. */
  briefChanged(): void {
    this.#user = undefined;
    this.#briefMoved += 1;
  }

  /** Whether anything made from the person's data is held now: content-free, for checks that it goes with the keys. */
  holds(): boolean {
    return (
      this.#user !== undefined ||
      this.#learned !== undefined ||
      this.#memory !== undefined ||
      this.#steady !== undefined ||
      this.#lately !== undefined ||
      this.#recalling !== undefined ||
      this.#listed !== undefined ||
      this.#general !== undefined ||
      this.#early !== undefined
    );
  }

  /** The keys went, or a history was read back: everything made is dropped. */
  forget(): void {
    this.#user = undefined;
    this.#learned = undefined;
    this.#memory = undefined;
    this.#steady = undefined;
    this.#lately = undefined;
    this.#recalling = undefined;
    this.#listed = undefined;
    this.#general = undefined;
    this.#early = undefined;
    this.#scored = undefined;
    this.#indexing = undefined;
    this.#dropped += 1;
  }

  async #brief(general = false): Promise<string | undefined> {
    if (this.#user !== undefined && this.#user.general === general) {
      return this.#user.text;
    }
    const [dropped, moved] = [this.#dropped, this.#briefMoved];
    const text = renderBrief(await this.#host.brief(), general ? PERSON_SET_SECTIONS : undefined);
    if (dropped === this.#dropped && moved === this.#briefMoved) {
      this.#user = { general, text };
    }
    return text;
  }

  /**
   * What the general memory is made from: the notes as they are, the setting's left-out topics, the person's day. Undefined while the setting can't be read (nothing says which
   * topics are left out) or the keys are not held. Never throws.
   */
  async #generalInput(): Promise<GeneralInput | undefined> {
    try {
      const keeping = this.#host.keeping();
      if (keeping === undefined || keeping.state === "unavailable") {
        return undefined;
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const now = this.#host.now?.() ?? Date.now();
      const today = (await this.#host.dayOf?.(now)) ?? new Date(now).toISOString().slice(0, 10);
      // The stamps are read before the lists: a note written while they are read moves them, and the next ask reads again.
      const stamp = `${this.#host.notesStamp()}\n${this.#host.pagesStamp?.() ?? ""}\n${JSON.stringify(leaveOut)}\n${today}`;
      if (this.#general?.stamp === stamp) {
        return { ...this.#general.input, now };
      }
      const dropped = this.#dropped;
      const notes = await this.#notesOnce()();
      const pages = (await this.#host.pages?.list({ limit: MAX_PAGES })) ?? [];
      const input = { notes, pages, leaveOut, now, today };
      if (dropped === this.#dropped) {
        this.#general = { stamp, input };
      }
      return input;
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /** Lab: the general memory rendered from the notes now: no model, no network, never throws. */
  async generalMemory(): Promise<GeneralMemory | undefined> {
    const input = await this.#generalInput();
    if (input === undefined) {
      return undefined;
    }
    try {
      const brief = composedBriefLines(await this.#host.brief());
      const commitments = (await this.#host.commitments?.()) ?? [];
      return renderGeneralMemory({
        ...input,
        brief,
        commitments,
        people: indexSubjects(input.notes, input.leaveOut, input.pages, (cited) => renderable(cited as Note, input.leaveOut, "fact")),
      });
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  /** Lab: a domain, person or group read whole, as `sylo note profile` prints it; undefined while the notes can't be read. Never throws. */
  async profile(target: string, history: boolean): Promise<string | undefined> {
    const input = await this.#generalInput();
    return input === undefined ? undefined : renderProfile(input, target, history, input.today, true);
  }

  /** Lab: the profiles of `domains` as one block within `maxTokens`, for a guide's pre-load. Never throws. */
  async preload(
    domains: readonly Domain[],
    maxTokens: number,
  ): Promise<{ readonly text: string; readonly tokens: number; readonly shown: readonly Domain[] } | undefined> {
    const input = await this.#generalInput();
    return input === undefined ? undefined : renderPreload(input, domains, input.today, maxTokens);
  }

  /**
   * The index as the prompt reads it. A conversation's prompt is cached by the provider from its first byte, and the index sits near its start, so a
   * note written mid-conversation (one more subject, a fact added to one) would make the provider read the whole prompt and history again. While the
   * conversation is warm (a turn within `STEADY_MS` of the one before) it keeps reading the index it read, as long as everything that index was made
   * from still stands: every subject it listed, every kind of fact it held about one and each person's line, and the same topics left out. A note or page
   * added or rewritten with more adds to the index, and it waits; a subject, a fact or a line taken away (a note forgotten, deleted, edited or newly sensitive), a topic left out,
   * and the keys going (`forget`) all bring the new index in at once; so does a pause longer than
   * the cache lives, which costs nothing, as the cache is cold. What the conversation wrote in the meantime is in its own history.
   */
  #steadyIndex(fresh: string | undefined): string | undefined {
    const made = this.#memory;
    if (fresh === undefined || made?.text !== fresh || made.cover === undefined) {
      this.#steady = undefined;
      return fresh;
    }
    const now = this.#host.now?.() ?? Date.now();
    const held = this.#steady;
    if (held !== undefined && now - held.at <= (this.#host.steadyMs ?? STEADY_MS) && stillStands(held.cover, made.cover)) {
      this.#steady = { ...held, at: now };
      return held.text;
    }
    this.#steady = { at: now, text: fresh, cover: made.cover };
    return fresh;
  }

  /**
   * The index, made again when the notes, the pages or the topics left out moved on. While the setting can't be read, or hasn't been, there is no
   * index: nothing says which subjects it leaves out, so none is listed on a guess. The stamp is read before the notes, so a note written
   * while they are read moves it on and the next work makes the index again.
   */
  async #index(notesOnce: NotesOnce = this.#notesOnce()): Promise<string | undefined> {
    const keeping = this.#host.keeping();
    if (keeping === undefined || keeping.state === "unavailable") {
      return undefined;
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const stamp = `${this.#host.notesStamp()}\n${this.#host.pagesStamp?.() ?? ""}\n${JSON.stringify(leaveOut)}`;
    if (this.#memory?.stamp === stamp) {
      return this.#memory.text;
    }
    const dropped = this.#dropped;
    const keep = (made: { readonly stamp: string; readonly text: string | undefined; readonly cover?: IndexCover }): void => {
      if (dropped === this.#dropped) {
        this.#memory = made;
      }
    };
    try {
      const notes = await notesOnce();
      const pages = (await this.#host.pages?.list({ limit: MAX_PAGES })) ?? [];
      const subjects = indexSubjects(notes, leaveOut, pages);
      const text = renderIndex(subjects);
      keep({ stamp, text, cover: saysOf(subjects, leaveOut) });
      return text;
    } catch (error) {
      // Kept as none until the next change, so notes that can't be read cost one try per change and not one per turn.
      if (!(error instanceof SealedStoreLocked)) {
        keep({ stamp, text: undefined });
      }
      throw error;
    }
  }

  /**
   * Lately's lines, made again when a note, a to-do, a task, the setting for what is kept or the day moved on. The stamp is read before the
   * notes, so a note written while they are read moves it on and the next work makes the lines again. Without the setting nothing says which
   * topics are left out, so there are none, as for the index.
   */
  async #latelyLines(notesOnce: NotesOnce = this.#notesOnce()): Promise<LatelyMade | undefined> {
    const keeping = this.#host.keeping();
    if (keeping === undefined || keeping.state === "unavailable") {
      return undefined;
    }
    const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
    const now = this.#host.now?.() ?? Date.now();
    const today = (await this.#host.dayOf?.(now)) ?? new Date(now).toISOString().slice(0, 10);
    const tasks = this.#host.tasks?.() ?? [];
    const stamp = [this.#host.notesStamp(), this.#host.todosStamp?.() ?? "", JSON.stringify(tasks), today, JSON.stringify(leaveOut)].join("\n");
    if (this.#lately?.stamp === stamp) {
      return this.#lately.lines;
    }
    const dropped = this.#dropped;
    try {
      const input = await this.#latelyInput(leaveOut, now, today, tasks, notesOnce);
      const lines: LatelyMade = {
        all: latelyLines(input),
        // The prompt lists the tasks going, and the person's To Do is read from `sylo todo list`, never from a line here: the items alone, without their
        // reminders and first steps, answered "what is on my to-do list?" for the whole of it (owner-asks-6, -7).
        chat: latelyLines({ ...input, tasks: [], todos: [] }),
        planner: latelyLines({ ...input, turnNotes: true }),
        chatNotes: latelyNotes(input),
      };
      if (dropped === this.#dropped) {
        this.#lately = { stamp, lines };
      }
      return lines;
    } catch (error) {
      if (!(error instanceof SealedStoreLocked) && dropped === this.#dropped) {
        // Kept as none until the next change, as the index is.
        this.#lately = { stamp, lines: { all: [], chat: [], planner: [], chatNotes: [] } };
      }
      throw error;
    }
  }

  /** What Lately is made from, read from the store now. */
  async #latelyInput(
    leaveOut: readonly string[],
    now: number,
    today: string,
    tasks: readonly string[],
    notesOnce: NotesOnce = this.#notesOnce(),
  ): Promise<LatelyInput> {
    return {
      notes: await notesOnce(),
      todos: (await this.#host.todos?.()) ?? [],
      tasks,
      today,
      now,
      leaveOut,
    };
  }

  /**
   * What the idea round may read of the person's life: the notes and lists Lately is made from, with the topics they leave out, and Lately's own
   * lines. Read fresh each time and never kept here. None without keys, or while the setting for what is kept can't be read: nothing says which
   * topics are left out, so nothing is offered on a guess. Never throws.
   */
  async ideaInput(): Promise<{ readonly input: LatelyInput; readonly remember: boolean } | undefined> {
    try {
      const keeping = this.#host.keeping();
      if (keeping === undefined || keeping.state === "unavailable") {
        return undefined;
      }
      const leaveOut = keeping.state === "set" ? keeping.keeping.leaveOut : [];
      const now = this.#host.now?.() ?? Date.now();
      const today = (await this.#host.dayOf?.(now)) ?? new Date(now).toISOString().slice(0, 10);
      const input = await this.#latelyInput(leaveOut, now, today, this.#host.tasks?.() ?? []);
      // With remembering off nothing of the conversation is kept on the person's account: no chat line stands in an idea (the chats are not read).
      return { input, remember: keeping.state === "set" ? keeping.keeping.remember : true };
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  async #guardedLines(make: () => Promise<LatelyMade | undefined>): Promise<LatelyMade | undefined> {
    try {
      return await make();
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  async #guarded(make: () => Promise<string | undefined>): Promise<string | undefined> {
    try {
      return await make();
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }
}
