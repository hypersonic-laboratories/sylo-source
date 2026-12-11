// Filing: one pass over notes that name no subject that says who or what each is about. Two passes use it: the person's own over an
// import's lines (client protocol, the op `notes_label`), and your Sylo's own over the notes it kept in a turn or a run that it named no
// subject for (rule 151), once that work has ended. The loop decides what of the model's answer is kept (`@sylo/loop/import-labels`); this
// reads the lines, calls the model for each chunk outside any step, and writes what is kept through the store's own edit inside one, so the
// one spelling and kind a subject, versions, the outbox and history hold, and a note changed meanwhile is passed over. Neither files a note
// under the person themself: once they said what they'd like to be called, the call is told their name, and a proposal that is it ("Hamed"
// or "Hamed's" in "Hamed's wife is Sara") is dropped whatever the model answered, so the note lands on You. Nothing here keeps
// or logs a line, a name or the model's answer: the report holds counts, codes, durations and spend.
import {
  groundedAbout,
  LABEL_MAX_TOKENS,
  type LabelLine,
  type LabelRequest,
  labelChunks,
  labelRequest,
  MAX_LABEL_LINES,
  orgMerges,
  ownOrgsOf,
  personAliases,
  readLabelAnswer,
  selfNamesIn,
} from "@sylo/loop/import-labels";
import { type KeepingRead, MAX_NOTES, type Note, type NoteAuthor, NoteRefused, type NoteStore, subjectKey } from "@sylo/loop/store";
import { leftOutBy } from "@sylo/protocol/client/keeping";
import type { ModelProblemKind } from "@sylo/protocol/client/model";
import type { ModelErrorCode } from "./model/errors.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

/**
 * Why a call answered no text, in codes and whole numbers only: nothing a provider or a person wrote. `unconfigured` is no model to call at all. Additive:
 * every caller that reads only `text` and `answered` ignores it; a Hub app's AI call reads it to tell the app what happened (`hub-apps/ai.ts`).
 */
export interface AnswerFailure {
  readonly code: ModelErrorCode | "unconfigured";
  /** The HTTP status of the answer that ended the call, when it had one. */
  readonly status?: number;
  /** How long the provider asked to wait, in ms, when it said. */
  readonly retryAfterMs?: number;
  /** For a call on the person's own model: why theirs did not answer (client protocol, rule 923). */
  readonly problem?: ModelProblemKind;
  /** The provider's content filter ended the reply (its finish reason, not its words). */
  readonly refusedContent?: true;
}

/** What one call answered: the text of a reply that ended as it should, or none for any other ending, and what it cost as reported. */
export interface LabelAnswer {
  readonly text?: string;
  readonly costUsd: number;
  /**
   * Present (and true) when the model did answer, though the reply ended otherwise than it should (cut off at `maxTokens`): an answer about the
   * request, unlike a call that failed, timed out or was refused before it left, which answers neither text nor this.
   */
  readonly answered?: true;
  /** With `answered`: the text a reply cut off at `maxTokens` had written, for a caller that reads what is whole in it; never the answer itself. */
  readonly partial?: string;
  /** How many requests the answer took where it took more than one (a failed try and its retry): booked against the call allowances. */
  readonly calls?: number;
  /** The endpoint that served the answer, as OpenRouter names it (a slug, no person's data): so an unreadable rate can be read by endpoint. Absent where none was reported. */
  readonly provider?: string;
  /** With no `text` and no `answered`: why the call failed. */
  readonly failure?: AnswerFailure;
}

/** Whether the account's guard sent nothing for a call because the account's day is used up: no call and no failure, the work waits for the next day. */
export function daySpent(answer: LabelAnswer): boolean {
  return answer.text === undefined && answer.failure?.code === "day_limit";
}

/** One earlier turn of a conversation a call continues. */
export interface LabelTurn {
  readonly role: "user" | "assistant";
  readonly content: string;
}

/**
 * One structured call of the model: the fixed instruction and the fenced data in, a reply's text out. It never throws for a failed call. A
 * `signal` that aborts cuts the call off, which answers no text.
 */
export type LabelModel = (
  request: LabelRequest & {
    readonly maxTokens: number;
    readonly signal?: AbortSignal;
    /** The turns that come before `user`, oldest first: a conversation the call continues (a Hub app's `chat`). Most calls have none. */
    readonly before?: readonly LabelTurn[];
  },
) => Promise<LabelAnswer>;

/** What a filing came to, as its `note_result` says it. */
export type LabelResult =
  | { readonly outcome: "done"; readonly count: number; readonly subjects: number; readonly inUse: number; readonly missed: number }
  | { readonly outcome: "refused"; readonly code: "no_keys" | "stale" | "unavailable" | "label_failed" };

/** How a filing went, content-free, for the log. */
export interface LabelReport {
  /** The batch's lines it set out to file, and the ones it held back as matching a left-out topic, which went nowhere. */
  readonly lines: number;
  readonly leftOut: number;
  readonly calls: number;
  readonly failedCalls: number;
  /** Proposals thrown away by the checks: an unknown kind, a name the store refuses, the person, not written in its line, left out. */
  readonly dropped: number;
  /** Notes changed since they were read, passed over. */
  readonly skipped: number;
  /** Notes this filing filed: `done`'s `count` is the batch's notes that name a subject, whoever filed them. */
  readonly filed: number;
  readonly costUsd: number;
  /** Whether it stopped because the keys went, with lines still to file: what is left waits for the keys, not for a new filing. */
  readonly locked: boolean;
  /**
   * The ids of the lines it read and never sent, as it stopped before their chunk's call for the account's day or the keys: what waits for a
   * later pass. None once the store has another marker, whose ids name other notes.
   */
  readonly unsent: readonly number[];
}

export interface LabelDeps {
  readonly notes: NoteStore;
  readonly keeping: () => Promise<KeepingRead>;
  /** The marker of the store the note ids belong to now (rule 138): ids read under one name no note under another. */
  readonly marker: () => string;
  /** Runs `task` in the order frames are handled: every read and write of the notes here goes through it, and no model call does. */
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  /** Tells every connection of the notes just filed, each with what it was before, inside the step that filed them. */
  readonly tell: (filed: readonly Filed[]) => Promise<void>;
  /** Undefined where no model is configured. */
  readonly model: LabelModel | undefined;
  /**
   * The person's own name, what they'd like to be called, as the profile holds it now; undefined while none is held (or no keys are), when
   * a filing goes as it always did. Read once for the call's request, and again as each chunk is written, so a name set meanwhile holds.
   */
  readonly personName?: () => string | undefined;
  /** The other names the person has given, from their Personal Info: each (and its first word) is the person, never a second one. None while they can't be read. */
  readonly ownNames?: () => Promise<readonly string[]>;
  /** Whether the person stopped the work this filing is for (an import's run): no further call is made then. */
  readonly halted?: () => boolean;
  /** Whether the keys are held: once they go, no further call is made (its answer could not be written) and the filing stops locked. */
  readonly ready?: () => boolean;
  /** A call that threw, for the error tracker: what it throws holds nothing of the request. */
  readonly failed: (error: unknown) => void;
  readonly now: () => number;
}

/** A note one filing filed: as it is now, and as it was before, for a frame that carries the words before (rule 142). */
export interface Filed {
  readonly note: Note;
  readonly was: Note;
}

/**
 * A note your Sylo kept naming no subject, to be filed once its work has ended: its id and the version it was kept at, under the store's
 * marker it was kept under. It is filed only while it is still that note at that version and names no subject, so a note the person or your
 * Sylo changed since, its subjects or its words, is never filed over.
 */
export interface KeptNote {
  readonly id: number;
  readonly version: number;
  readonly store: string;
}

/** Which notes a filing reads: an import's batch, or the notes your Sylo kept. */
type Selection = { readonly batch: string } | { readonly kept: readonly KeptNote[] };

/** The left-out topics of a setting, or undefined while it can't be read: nothing is sent or written then. */
function topicsOf(read: KeepingRead): readonly string[] | undefined {
  if (read.state === "unavailable") {
    return undefined;
  }
  return read.state === "set" ? read.keeping.leaveOut : [];
}

/**
 * Files the notes `batch` brought in that name no subject: at most `MAX_LABEL_LINES` of them, in order of id, one call a chunk, each chunk's
 * proposals checked against the setting as it is when they are written. A call that fails, or whose answer is thrown away, misses its
 * lines; a call the account's day refuses ends the filing, its lines and the rest missed. Only when every line was missed is the result a
 * refusal, since then nothing changed.
 */
export async function labelBatch(deps: LabelDeps, batch: string): Promise<{ readonly result: LabelResult; readonly report: LabelReport }> {
  const filing = new Filing(deps, { batch });
  const result = await filing.run();
  return { result, report: filing.report() };
}

/**
 * Files the notes your Sylo kept naming no subject (`kept`), as `labelBatch` files an import's: those still kept at the
 * version and under the marker each names, still naming no subject, and kept by no import, at most `MAX_LABEL_LINES` of them in order of
 * id. Each note filed is your Sylo's change (author `sylo`). `done`'s `count` and `subjects` are what this filing filed.
 */
export async function fileKept(deps: LabelDeps, kept: readonly KeptNote[]): Promise<{ readonly result: LabelResult; readonly report: LabelReport }> {
  const filing = new Filing(deps, { kept });
  const result = await filing.run();
  return { result, report: filing.report() };
}

type InUse = Awaited<ReturnType<NoteStore["subjects"]>>;

/**
 * Why a filing stopped before its last chunk: the account's guard refused a call as its day is used up (`day_limit`), the person stopped the
 * work it is for, the keys went, a call threw, or the store has another marker than the one the batch was read under.
 */
type Ended = "spent" | "halted" | "locked" | "thrown" | "moved";

/** The refusal of a filing that filed nothing, every line missed, by why it stopped. */
function refusalOf(ended: Ended | undefined): "no_keys" | "stale" | "label_failed" {
  switch (ended) {
    case "locked":
      return "no_keys";
    case "moved":
      return "stale";
    default:
      return "label_failed";
  }
}

/** One filing as it goes: what it filed and missed, and its counts. */
class Filing {
  readonly #deps: LabelDeps;
  readonly #selection: Selection;
  readonly #counts = { lines: 0, leftOut: 0, calls: 0, failedCalls: 0, dropped: 0, skipped: 0, costUsd: 0 };
  readonly #filed: Filed[] = [];
  #missed = 0;
  #ended: Ended | undefined;
  /** The ids of lines read whose chunk was never sent. */
  readonly #unsent: number[] = [];
  /** The marker the batch was read under: once the store has another, nothing more is written. */
  #store = "";
  /** The person's name as it was when the batch was read, for the calls' requests. */
  #personName: string | undefined;
  /** The organisations the notes already kept call the person's own, as keys: a longer form of the person's name beside one is them (`personAliases`). */
  #ownOrgs: ReadonlySet<string> = new Set();
  /** What the notes already kept say the person goes by (a handle, their address, their site), as keys: none of them is a second person or a place. */
  #selfNames: ReadonlySet<string> = new Set();
  /** The other names the person gave in their Personal Info, as given: each is the person in any case and in the possessive, never a second one. */
  #ownNames: readonly string[] = [];
  /** The organisations the notes already kept name, so one the lines name in another form is filed under the same name. */
  #knownOrgs: readonly string[] = [];

  constructor(deps: LabelDeps, selection: Selection) {
    this.#deps = deps;
    this.#selection = selection;
  }

  /** Who a note filed here is filed by: an import's author for the person's filing of it, your Sylo for its own notes. */
  get #author(): NoteAuthor {
    return "batch" in this.#selection ? "import" : "sylo";
  }

  /** Whether `note` is one this filing reads, as it is kept now: one that names no subject, of the batch or still as your Sylo kept it. */
  #waits(note: Note): boolean {
    // A sensitive fact's words never go to the model provider (rule 372): it is filed under no subject, and is not counted among the lines.
    if (note.about !== undefined || note.sensitive === true) {
      return false;
    }
    const selection = this.#selection;
    if ("batch" in selection) {
      return note.batch === selection.batch;
    }
    return note.batch === undefined && selection.kept.some((kept) => kept.id === note.id && kept.version === note.version && kept.store === this.#store);
  }

  report(): LabelReport {
    const ended = this.#ended;
    // Lines not sent for the account's day or the keys wait for a later pass.
    const waits = ended === "spent" || ended === "locked";
    return { ...this.#counts, filed: this.#filed.length, locked: ended === "locked", unsent: waits ? [...this.#unsent] : [] };
  }

  async run(): Promise<LabelResult> {
    const read = await this.#read();
    if ("outcome" in read) {
      return read;
    }
    const { lines, inUse } = read;
    this.#counts.lines = lines.length;
    const { model } = this.#deps;
    if (lines.length === 0) {
      // Nothing to file: what the batch came to is what was just read, in the same step.
      return { outcome: "done", ...read.counted, missed: 0 };
    }
    if (model === undefined) {
      return { outcome: "refused", code: "label_failed" };
    }
    const chunks = labelChunks(lines);
    let ended: Ended | undefined;
    for (const [at, chunk] of chunks.entries()) {
      ended = await this.#chunk(model, chunk, inUse);
      if (ended !== undefined) {
        const rest = chunks.slice(at + 1).flat();
        this.#missed += rest.length;
        this.#unsent.push(...rest.map((line) => line.id));
        break;
      }
    }
    this.#ended = ended;
    if (this.#filed.length === 0 && this.#missed === lines.length) {
      return { outcome: "refused", code: refusalOf(ended) };
    }
    return this.#done();
  }

  /** The batch's lines to file, and the subjects in use, read in one step; a refusal when the setting or the keys aren't there. */
  async #read(): Promise<LabelResult | { readonly lines: LabelLine[]; readonly inUse: InUse; readonly counted: Counted }> {
    const { notes, keeping, serialize } = this.#deps;
    try {
      return await serialize(async () => {
        this.#store = this.#deps.marker();
        this.#personName = this.#deps.personName?.();
        const topics = topicsOf(await keeping());
        if (topics === undefined) {
          return { outcome: "refused", code: "unavailable" } as const;
        }
        const listed = await notes.list({ limit: MAX_NOTES });
        this.#ownOrgs = new Set(
          listed.flatMap((note) => (note.about === undefined ? [] : ownOrgsOf({ text: note.text, proposed: note.about }, this.#personName))),
        );
        const given = (await this.#deps.ownNames?.()) ?? [];
        this.#ownNames = given;
        this.#selfNames = new Set([...listed.flatMap((note) => selfNamesIn(note.text)), ...given.map((name) => subjectKey(name)).filter((key) => key !== "")]);
        this.#knownOrgs = [...new Set(listed.flatMap((note) => (note.about ?? []).filter((subject) => subject.kind === "org").map((subject) => subject.name)))];
        const waiting = listed.filter((note) => this.#waits(note)).sort((one, other) => one.id - other.id);
        // A line that matches a left-out topic goes nowhere, the model included.
        const kept = waiting.filter((note) => !leftOutBy(topics, [note.text]));
        this.#counts.leftOut = waiting.length - kept.length;
        const lines = kept.slice(0, MAX_LABEL_LINES).map(({ id, version, text }) => ({ id, version, text }));
        const inUse = await notes.subjects();
        return { lines, inUse, counted: this.#counted(listed, inUse.length) };
      });
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return { outcome: "refused", code: "no_keys" };
      }
      throw error;
    }
  }

  /**
   * One chunk: its call, then what is kept of it written. Why the filing stops here, if it does (`Ended`): no further call is made then,
   * and what earlier chunks filed stands.
   */
  async #chunk(model: LabelModel, chunk: readonly LabelLine[], inUse: InUse): Promise<Ended | undefined> {
    const counts = this.#counts;
    const unsent = (why: Ended): Ended => {
      this.#missed += chunk.length;
      this.#unsent.push(...chunk.map((line) => line.id));
      return why;
    };
    // A call made without keys is paid for and its answer can't be written.
    if (this.#deps.ready?.() === false) {
      return unsent("locked");
    }
    if (this.#deps.halted?.() === true) {
      return unsent("halted");
    }
    let answer: Awaited<ReturnType<LabelModel>>;
    try {
      answer = await model({
        ...labelRequest(
          chunk.map((line) => line.text),
          inUse,
          this.#personName,
        ),
        maxTokens: LABEL_MAX_TOKENS,
      });
    } catch (error) {
      counts.calls += 1;
      counts.failedCalls += 1;
      this.#missed += chunk.length;
      this.#deps.failed(error);
      return "thrown";
    }
    // The account's guard sent nothing, as its day is used up: no call and no failure; this chunk and the rest wait.
    if (daySpent(answer)) {
      return unsent("spent");
    }
    counts.calls += 1;
    counts.costUsd += Number.isFinite(answer.costUsd) && answer.costUsd > 0 ? answer.costUsd : 0;
    const proposed = answer.text === undefined ? undefined : readLabelAnswer(answer.text, chunk.length);
    if (proposed === undefined) {
      counts.failedCalls += 1;
      this.#missed += chunk.length;
      return undefined;
    }
    try {
      const step = await this.#deps.serialize(() =>
        fileChunk(this.#deps, this.#store, this.#author, chunk, proposed, {
          ownOrgs: this.#ownOrgs,
          selfNames: this.#selfNames,
          ownNames: this.#ownNames,
          knownOrgs: this.#knownOrgs,
        }),
      );
      if (step === "unavailable") {
        this.#missed += chunk.length;
        return undefined;
      }
      if (step === "moved") {
        this.#missed += chunk.length;
        return "moved";
      }
      this.#filed.push(...step.filed);
      counts.dropped += step.dropped;
      counts.skipped += step.skipped;
      return undefined;
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
      this.#missed += chunk.length;
      return "locked";
    }
  }

  /**
   * What it came to: the batch as it stands once the filing has ended, the notes of it that name a subject and how many subjects those
   * name, whether this filing or an earlier one filed them; so a filing sent again after a restart that lost its answer (the notes filed,
   * the op not yet remembered) says what the first would have, never none. Without keys at the end, what this filing filed is counted,
   * and the subjects in use go uncounted (0), never as a refusal of what changed.
   */
  async #done(): Promise<LabelResult> {
    const { notes, serialize } = this.#deps;
    const selection = this.#selection;
    let counted: Counted = this.#ownCount(0);
    try {
      // Your Sylo's own filing counts what it filed itself: only the subjects in use are read again, not every note.
      counted = await serialize(async () =>
        "batch" in selection
          ? countedOf(await notes.list({ limit: MAX_NOTES }), selection.batch, (await notes.subjects()).length)
          : this.#ownCount((await notes.subjects()).length),
      );
    } catch (error) {
      if (!(error instanceof SealedStoreLocked)) {
        throw error;
      }
    }
    return { outcome: "done", ...counted, missed: this.#missed };
  }

  /** What the filing came to, from the notes as `listed`: an import's batch as it stands, or what your Sylo's own filing filed. */
  #counted(listed: readonly Note[], inUse: number): Counted {
    const selection = this.#selection;
    return "batch" in selection ? countedOf(listed, selection.batch, inUse) : this.#ownCount(inUse);
  }

  /** What this filing filed itself, with the subjects in use as given. */
  #ownCount(inUse: number): Counted {
    const filed = this.#filed.map(({ note }) => note);
    return { count: filed.length, subjects: subjectsOf(filed), inUse };
  }
}

/**
 * One chunk's proposals written, in one step: the setting read in it, each line held to it again (a line now matching a left-out topic is
 * filed under nothing), each proposal checked, and what is kept written by the store's own edit.
 */
async function fileChunk(
  deps: LabelDeps,
  store: string,
  author: NoteAuthor,
  chunk: readonly LabelLine[],
  proposed: ReadonlyMap<number, readonly { readonly name: string; readonly kind: string }[]>,
  earlier: {
    readonly ownOrgs: ReadonlySet<string>;
    readonly selfNames: ReadonlySet<string>;
    readonly ownNames: readonly string[];
    readonly knownOrgs: readonly string[];
  },
): Promise<{ readonly filed: Filed[]; readonly dropped: number; readonly skipped: number } | "unavailable" | "moved"> {
  // The ids were read under another store's marker: a history read back since may have put other notes under them.
  if (deps.marker() !== store) {
    return "moved";
  }
  const topics = topicsOf(await deps.keeping());
  if (topics === undefined) {
    return "unavailable";
  }
  const filed: Filed[] = [];
  let dropped = 0;
  let skipped = 0;
  const now = deps.now();
  // The person's name as it is when the chunk is written: a proposal that is it is dropped.
  const personName = deps.personName?.();
  const lines = chunk.map((line, at) => ({ text: line.text, proposed: proposed.get(at + 1) ?? [] }));
  const aliases = personAliases(personName, lines, earlier.ownOrgs, earlier.selfNames);
  const merges = orgMerges(earlier.knownOrgs, lines);
  for (const [at, line] of chunk.entries()) {
    const step = await fileLine(deps, author, line, proposed.get(at + 1) ?? [], topics, now, personName, aliases, merges, earlier.ownNames);
    dropped += step.dropped;
    skipped += step.skipped ? 1 : 0;
    if (step.filed !== undefined) {
      filed.push(step.filed);
    }
  }
  if (filed.length > 0) {
    await deps.tell(filed);
  }
  return { filed, dropped, skipped };
}

/** One line filed, or not: the note filed, the proposals dropped, and whether the note had changed since it was read. */
async function fileLine(
  deps: LabelDeps,
  author: NoteAuthor,
  line: LabelLine,
  proposed: readonly { readonly name: string; readonly kind: string }[],
  topics: readonly string[],
  now: number,
  personName: string | undefined,
  aliases: ReadonlySet<string>,
  merges: ReadonlyMap<string, string>,
  ownNames: readonly string[],
): Promise<{ readonly filed?: Filed; readonly dropped: number; readonly skipped: boolean }> {
  // A line that matches a topic left out since it was read is filed under nothing, whatever names are proposed for it.
  if (leftOutBy(topics, [line.text])) {
    return { dropped: proposed.length, skipped: false };
  }
  const { about, dropped } = groundedAbout(line.text, proposed, topics, personName, aliases, merges, ownNames);
  if (about.length === 0) {
    return { dropped, skipped: false };
  }
  let edit: Awaited<ReturnType<NoteStore["edit"]>>;
  try {
    // Subjects alone: the words, who wrote them and when stay as they are. An import's author, as the import is the person's action; your
    // Sylo's for the notes it kept itself.
    edit = await deps.notes.edit(line.id, line.version, { about }, now, author);
  } catch (error) {
    if (!(error instanceof NoteRefused)) {
      throw error;
    }
    return { dropped: dropped + about.length, skipped: false };
  }
  if (edit.outcome !== "done") {
    return { dropped, skipped: true };
  }
  return { ...(edit.was === undefined ? {} : { filed: { note: edit.note, was: edit.was } }), dropped, skipped: false };
}

/** What a batch came to: its notes that name a subject, how many subjects they name, and how many the notes kept name. */
interface Counted {
  readonly count: number;
  readonly subjects: number;
  readonly inUse: number;
}

function countedOf(listed: readonly Note[], batch: string, inUse: number): Counted {
  const filed = listed.filter((note) => note.batch === batch && note.about !== undefined);
  return { count: filed.length, subjects: subjectsOf(filed), inUse };
}

/** How many subjects `filed` are under, as kept. */
function subjectsOf(filed: readonly Note[]): number {
  return new Set(filed.flatMap((note) => (note.about ?? []).map((subject) => subjectKey(subject.name)))).size;
}
