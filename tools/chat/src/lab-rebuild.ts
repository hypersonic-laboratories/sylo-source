// Rebuilding a person's notes from a plan someone reviewed, through the lab device. A note rewritten keeps its id, who wrote it, when it was
// first kept and the sources it cites: it is removed and put back at once under the same id with the new words (rule 144). A note dropped is
// removed. A note added is the person's own (`note_add`), with its subjects. A page dropped is removed, for the page pass to write again from
// the notes, or to leave unwritten when they no longer make it. Removing a note cuts what cites it from every page, and a page left with
// nothing goes (the forget cascade), so a rewrite takes the pages that cite the note with it and the page pass writes them again; pages
// are dropped first, at the version the plan read, before a cut moves them on. The plan is `rebuild.json` in a folder `export` wrote, checked against your
// Sylo as it is now: what is already as the plan says is passed over, and a note or page changed since the plan was read is left alone and
// counted, so a plan runs twice to the same end and never writes over newer work. `--undo` plans putting back the notes an earlier export
// holds; `--draft` writes a first plan from an export, for a person or an agent to review. Only counts are printed: no word of a note.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { inThirdPerson } from "@sylo/mepedia/person-voice";
import { lookedUp } from "@sylo/mepedia/relevance";
import type { ListedNote, NoteSubject } from "@sylo/protocol/client/frames";
import { LabFailure } from "./lab-client.ts";
import { checkedExport, type LabIo, listFile, type Outcome, putFile, readNotes, readPages, recordOutcome, removeNotes, removePage } from "./lab-commands.ts";

/** The plan's file in an export folder. */
export const REBUILD_FILE = "rebuild.json";

export interface RebuildPlan {
  /** Notes whose words change, under the version the plan read: removed and put back under the same id, with the subjects given (none: as they were). */
  readonly rewrite: readonly { readonly note: number; readonly version: number; readonly text: string; readonly about?: readonly NoteSubject[] }[];
  readonly drop: readonly { readonly note: number; readonly version: number }[];
  readonly add: readonly { readonly text: string; readonly topic?: string; readonly about?: readonly NoteSubject[] }[];
  readonly dropPages: readonly { readonly address: string; readonly version: number }[];
  /** Entries already as the plan says, passed over. */
  readonly done: number;
  /** Entries whose note or page changed since the plan read it, left alone. */
  readonly changed: number;
}

type Entry = Readonly<Record<string, unknown>>;

const isVersion = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value > 0;

/** A plan entry's subjects, kept only when each is a name and a kind. */
function subjectsOf(value: unknown): readonly NoteSubject[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const subjects = value.filter(
    (each): each is NoteSubject => typeof each === "object" && each !== null && typeof each.name === "string" && typeof each.kind === "string",
  );
  return subjects.length === value.length ? subjects : undefined;
}

/** What `rebuild.json` in `dir` comes to against the notes and pages your Sylo keeps now. Nothing is sent. */
export async function planRebuild(io: LabIo, dir: string): Promise<RebuildPlan> {
  const path = checkedExport(io, dir);
  const file = listFile(join(path, REBUILD_FILE), REBUILD_FILE);
  const { notes: live } = await readNotes(io.client);
  const planned: Planned = { rewrite: [], drop: [], add: [], done: 0, changed: 0 };
  const pageEntries: Entry[] = [];
  for (const entry of file) {
    if (typeof entry.address === "string") {
      pageEntries.push(entry);
    } else {
      planEntry(entry, live, planned);
    }
  }
  const dropPages: RebuildPlan["dropPages"][number][] = [];
  if (pageEntries.length > 0) {
    const { pages } = await readPages(io.client);
    for (const entry of pageEntries) {
      const now = pages.find((page) => page.address === entry.address);
      if (now === undefined) {
        planned.done += 1;
      } else if (entry.drop !== true || !isVersion(entry.version) || now.version !== entry.version) {
        planned.changed += 1;
      } else {
        dropPages.push({ address: now.address, version: now.version });
      }
    }
  }
  return { ...planned, dropPages };
}

type Planned = {
  rewrite: RebuildPlan["rewrite"][number][];
  drop: RebuildPlan["drop"][number][];
  add: RebuildPlan["add"][number][];
  done: number;
  changed: number;
};

/** A rewrite's subjects: none given keeps the note's, `[]` takes them all off. */
function rewriteSubjects(value: unknown): readonly NoteSubject[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const subjects = Array.isArray(value) && value.length === 0 ? [] : subjectsOf(value);
  if (subjects === undefined) {
    throw new LabFailure(`${REBUILD_FILE} holds a rewrite whose subjects are not each a name and a kind`);
  }
  return subjects;
}

const subjectKeys = (about: readonly NoteSubject[] | undefined): string =>
  (about ?? [])
    .map((subject) => `${subject.kind}:${subject.name}`)
    .sort()
    .join("|");

/** An addition's words, topic and subjects as the plan gives them. */
function additionOf(entry: Entry, text: string): RebuildPlan["add"][number] {
  const about = subjectsOf(entry.about);
  return { text, ...(typeof entry.topic === "string" && entry.topic !== "" ? { topic: entry.topic } : {}), ...(about === undefined ? {} : { about }) };
}

/** Whether a note is already as a rewrite says: its words, and its subjects when the rewrite names them. */
const isRewritten = (now: ListedNote | undefined, text: string, about: readonly NoteSubject[] | undefined): boolean =>
  now?.text === text && (about === undefined || subjectKeys(now.about) === subjectKeys(about));

/** An addition of the plan, done once a note with its words is kept. */
function planAddition(entry: Entry, text: string, live: readonly ListedNote[], planned: Planned): void {
  if (text === "") {
    throw new LabFailure(`${REBUILD_FILE} holds an entry with neither a note nor words`);
  }
  if (live.some((kept) => kept.text === text)) {
    planned.done += 1;
  } else {
    planned.add.push(additionOf(entry, text));
  }
}

/** One note entry of the plan: a rewrite (`note`, `version`, `text`), a drop (`note`, `version`, `drop`) or an addition (`text` alone). */
function planEntry(entry: Entry, live: readonly ListedNote[], planned: Planned): void {
  const { note, version } = entry;
  const text = typeof entry.text === "string" ? entry.text.trim() : "";
  if (note === undefined) {
    planAddition(entry, text, live, planned);
    return;
  }
  if (typeof note !== "number" || !isVersion(version) || (entry.drop !== true && text === "")) {
    throw new LabFailure(`${REBUILD_FILE} holds an entry that is neither a rewrite, a drop nor an addition`);
  }
  const now = live.find((kept) => kept.note === note);
  const about = entry.drop === true ? undefined : rewriteSubjects(entry.about);
  if (entry.drop === true ? now === undefined : isRewritten(now, text, about)) {
    planned.done += 1;
  } else if (now?.version !== version) {
    planned.changed += 1;
  } else if (entry.drop === true) {
    planned.drop.push({ note, version });
  } else {
    planned.rewrite.push({ note, version, text, ...(about === undefined ? {} : { about }) });
  }
}

type Applied = { pagesDropped: number; pagesGone: number; rewritten: number; dropped: number; added: number };

/**
 * Sends a plan: the pages first (one already gone is counted, not refused), then the rewrites, each its own removal and put-back, the drops
 * in one removal and the additions, stopping at the first refusal.
 */
export async function applyRebuild(io: LabIo, plan: RebuildPlan): Promise<Readonly<Applied> & { readonly refused?: string }> {
  const done: Applied = { pagesDropped: 0, pagesGone: 0, rewritten: 0, dropped: 0, added: 0 };
  const steps: (() => Promise<string | undefined>)[] = [
    ...plan.dropPages.map((page) => () => dropPage(io, page, done)),
    ...plan.rewrite.map((rewrite) => () => step(rewriteNote(io, rewrite), `note #${rewrite.note}`, () => (done.rewritten += 1))),
    ...(plan.drop.length === 0
      ? []
      : [
          () =>
            step(
              whenFree(() => removeNotes(io, plan.drop)),
              "the drops",
              () => (done.dropped = plan.drop.length),
            ),
        ]),
    ...plan.add.map((add) => () => step(addNote(io, add), "an addition", () => (done.added += 1))),
  ];
  for (const each of steps) {
    const refused = await each();
    if (refused !== undefined) {
      return { ...done, refused };
    }
  }
  return done;
}

/** A page of the plan removed, or counted as gone when nothing at its address is kept any more. */
async function dropPage(io: LabIo, page: RebuildPlan["dropPages"][number], done: Applied): Promise<string | undefined> {
  const { pages } = await readPages(io.client);
  if (!pages.some((kept) => kept.address === page.address)) {
    done.pagesGone += 1;
    return undefined;
  }
  return step(removePage(io, page.address, page.version), `page ${page.address}`, () => (done.pagesDropped += 1));
}

/** One step's outcome: counted when done, else why it was refused, naming the step and never a word of a note. */
async function step(outcome: Promise<Outcome>, what: string, count: () => unknown): Promise<string | undefined> {
  const got = await outcome;
  if (got.outcome !== "done") {
    return `${what}: ${got.code ?? got.outcome}`;
  }
  count();
  return undefined;
}

/** A note added as the person's own, with its subjects. */
async function addNote(io: LabIo, add: RebuildPlan["add"][number]): Promise<Outcome> {
  return whenFree(async () => {
    const opId = crypto.randomUUID();
    io.client.apply(io.client.session.addNote(opId, add.text, add.topic, {}, add.about));
    return recordOutcome(io, "note.add", "note", undefined, await noteAnswer(io, opId));
  });
}

/** How long a change your Sylo refused as `busy` (its minute's note ops used, rule 198) waits before it is sent again, at most `BUSY_TRIES` times. */
export const rebuildPace = { busyWaitMs: 20_000 };
const BUSY_TRIES = 4;

/** Sends a change again, a fresh op each time, while your Sylo answers `busy`; a removal that went through is never sent twice. */
async function whenFree(send: () => Promise<Outcome>): Promise<Outcome> {
  let got = await send();
  for (let tries = 1; tries < BUSY_TRIES && got.outcome === "refused" && got.code === "busy"; tries += 1) {
    await new Promise((done) => setTimeout(done, rebuildPace.busyWaitMs));
    got = await send();
  }
  return got;
}

async function noteAnswer(io: LabIo, opId: string): Promise<Outcome> {
  const answered = await io.client.until("your Sylo's answer", () => io.client.of("note_result").find((event) => event.opId === opId));
  return { outcome: answered.outcome, ...(answered.code === undefined ? {} : { code: answered.code }) };
}

/**
 * A note's words changed and nothing else: it is removed and, at once, put back under its id with the new words, its topic, subjects and
 * sensitive mark as they were, so who wrote it, when it was first kept and the sources it cites stay. A put-back refused leaves the note
 * removed for the ten minutes it can still come back; the export the plan was read from holds its words.
 */
async function rewriteNote(io: LabIo, rewrite: RebuildPlan["rewrite"][number]): Promise<Outcome> {
  const { store, notes } = await readNotes(io.client);
  const held = notes.find((note) => note.note === rewrite.note);
  if (held === undefined || store === undefined || held.version !== rewrite.version) {
    return { outcome: "refused", code: "changed" };
  }
  const removed = await whenFree(() => removeNotes(io, [rewrite]));
  if (removed.outcome !== "done") {
    return removed;
  }
  const about = rewrite.about ?? held.about ?? [];
  const words = {
    text: rewrite.text,
    ...(held.topic === undefined ? {} : { topic: held.topic }),
    ...(about.length === 0 ? {} : { about }),
    ...(held.sensitive === true ? { sensitive: true as const } : {}),
  };
  return whenFree(async () => {
    const opId = crypto.randomUUID();
    io.client.apply(io.client.session.restoreNote(opId, store, held.note, words));
    return recordOutcome(io, "note.rewrite", "note", String(held.note), await noteAnswer(io, opId));
  });
}

/**
 * The plan that puts back the notes the export in `dir` holds (one taken before a rebuild): each note your Sylo still keeps under its id with
 * other words or subjects is rewritten to them, each it no longer keeps is added again, as the person's, and each the folder's plan added is
 * removed. A note the person made since is left; pages follow the notes.
 */
export async function planUndo(io: LabIo, dir: string): Promise<RebuildPlan> {
  const path = checkedExport(io, dir);
  const before = listFile(join(path, "notes.json"), "notes.json");
  const { notes: live } = await readNotes(io.client);
  const planned: Planned = { rewrite: [], drop: [], add: [], done: 0, changed: 0 };
  for (const note of before) {
    if (typeof note.note === "number" && typeof note.text === "string") {
      undoEntry(note, note.note, note.text, live, planned);
    }
  }
  planned.drop.push(...addedBy(path, before, live));
  return { ...planned, dropPages: [] };
}

/**
 * The notes the rebuild planned in this folder added, as they are kept now: each the export did not hold whose words are an addition of
 * the folder's `rebuild.json`. A note the person made since is not one of them, and is left.
 */
function addedBy(path: string, before: readonly Entry[], live: readonly ListedNote[]): { readonly note: number; readonly version: number }[] {
  if (!existsSync(join(path, REBUILD_FILE))) {
    return [];
  }
  const added = new Set(
    listFile(join(path, REBUILD_FILE), REBUILD_FILE).flatMap((entry) =>
      entry.note === undefined && typeof entry.text === "string" ? [entry.text.trim()] : [],
    ),
  );
  const held = new Set(before.map((note) => note.note));
  return live.filter((note) => !held.has(note.note) && added.has(note.text)).map(({ note, version }) => ({ note, version }));
}

/** One note of the earlier export against the notes kept now: as it was, its words to put back under its id, or to add again. */
function undoEntry(note: Entry, id: number, text: string, live: readonly ListedNote[], planned: Planned): void {
  const now = live.find((kept) => kept.note === id);
  const about = subjectsOf(note.about) ?? [];
  if ((now?.text === text && subjectKeys(now.about) === subjectKeys(about)) || (now === undefined && live.some((kept) => kept.text === text))) {
    planned.done += 1;
  } else if (now !== undefined) {
    planned.rewrite.push({ note: now.note, version: now.version, text, about });
  } else {
    planned.add.push(additionOf(note, text));
  }
}

/** Why a note is listed for a person to decide on: more than one sentence, or words an errand's results are written in. */
function reviewOf(text: string): string | undefined {
  const sentences = text.split(/(?<=[.!?])\s+(?=\p{Lu})/u).filter((sentence) => sentence.trim() !== "");
  if (sentences.length > 1) {
    return "more than one fact";
  }
  return lookedUp(text) ? "reads as an errand's results" : undefined;
}

/**
 * Writes a first `rebuild.json` into the export in `dir`: each note your Sylo or an import wrote that speaks to the person, rewritten to say
 * it of them by `name`, and each note to decide on listed with why, unchanged, for whoever reviews the plan to split, rewrite or drop. The
 * person's own notes are never in it. Answers counts.
 */
export function draftRebuild(io: LabIo, dir: string, name: string): { readonly rewrite: number; readonly review: number } {
  const path = checkedExport(io, dir);
  const notes = listFile(join(path, "notes.json"), "notes.json");
  const entries: Entry[] = [];
  let review = 0;
  for (const note of notes) {
    if (typeof note.note !== "number" || typeof note.text !== "string" || typeof note.version !== "number" || note.by === "you") {
      continue;
    }
    const why = reviewOf(note.text);
    const text = inThirdPerson(note.text, name);
    if (why !== undefined) {
      review += 1;
      entries.push({ note: note.note, version: note.version, text, review: why });
    } else if (text !== note.text) {
      entries.push({ note: note.note, version: note.version, text });
    }
  }
  putFile(join(resolve(path), REBUILD_FILE), `${JSON.stringify(entries, null, 2)}\n`);
  return { rewrite: entries.length - review, review };
}
