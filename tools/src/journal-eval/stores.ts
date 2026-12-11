// Turns the made-up fortnight (`world.ts`) into what a turn of the conversation reaches, source by source, behind the real command handlers: the notes
// and the earlier chats through the memory search stand-in (`memory.ts`), the background runs, the to-do list, the routines and the coding sessions through
// the same interfaces the edge fills (`packages/cli/src/context.ts`). Each stand-in answers as the edge's does for what a person can reach: runs list only
// what is going and what ended in the last hour, a coding computer lists its sessions of the last seven days, and the to-do list holds only what is on it now.
import type {
  BackgroundRuns,
  CodingHit,
  CodingHost,
  CodingPage,
  CodingSession,
  Note,
  RemoteSessions,
  RoutineView,
  RunView,
  SyloContext,
  TodoBook,
} from "@sylo/cli/context";
import { NO_ROUTINES } from "@sylo/cli/context";
import { fakeContext, memoryDetails, memoryNotes } from "@sylo/cli/testing";
import { memoryJournalSource } from "@sylo/loop/journal-memory";
import { journalBook } from "@sylo/loop/journal-reads";
import type { PromptTask } from "@sylo/loop/prompt";
import type { ToDo } from "@sylo/protocol/client/to-do";
import type { Embedder } from "../ingest-eval/model.ts";
import { journalFrom, ownTurn, readFixture } from "./journal.ts";
import { FakeMemory, type Said } from "./memory.ts";
import { transcript } from "./transcript.ts";
import { at, DETAILS, NOW, WORLD, type World, ZONE } from "./world.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A coding computer lists the sessions of the last seven days (`sylo remote list --ended`). */
const SESSIONS_KEPT = 7 * DAY;
/** A peek at the runs going also shows those that ended in the last hour. */
const RUNS_RECENT = HOUR;

export interface Rig {
  readonly ctx: SyloContext;
  /** The conversation prompt lists the tasks going. */
  readonly tasks: readonly PromptTask[];
  readonly notes: readonly Note[];
  readonly messages: readonly Said[];
  readonly memory: FakeMemory;
  /** What the Journal's reads showed during the run, for the report. */
  readonly journalReads: { sensitive: number; sources: number };
}

function view(run: World["runs"][number]): RunView {
  return {
    id: run.id,
    title: run.title,
    status: run.status === "waiting" ? "waiting" : run.status,
    startedAt: run.startedAt,
    ...(run.endedAt === undefined ? {} : { endedAt: run.endedAt }),
    ...(run.question === undefined ? {} : { question: run.question }),
  };
}

function runsOf(world: World): BackgroundRuns {
  const refuse = (): Promise<never> => Promise.reject(new Error("a question about the past steers and stops nothing"));
  return {
    // A helper started for a question ends the front turn, as it does in the product (`handOff`): the helper's work is not part of this measure, so it only exists.
    start: async (run) => ({ id: `t-handed-off`, title: run.title, status: "running", startedAt: NOW }),
    steer: refuse,
    cancel: refuse,
    ask: refuse,
    step: refuse,
    finish: refuse,
    peek: async (id) => {
      if (id !== undefined) {
        const found = world.runs.find((run) => run.id === id);
        if (found === undefined) {
          throw new Error("No task has that id.");
        }
        return [view(found)];
      }
      return world.runs.filter((run) => run.endedAt === undefined || run.endedAt >= NOW - RUNS_RECENT).map(view);
    },
  };
}

function todosOf(world: World): TodoBook {
  const items = world.todos.map((item) => ({ ...item }));
  const read = (): ToDo => {
    const open = items.filter((item) => item.doneAt === undefined).toSorted((a, b) => b.addedAt - a.addedAt);
    const done = items.filter((item) => item.doneAt !== undefined).toSorted((a, b) => (b.doneAt ?? 0) - (a.doneAt ?? 0));
    return {
      rows: open.map((item) => ({ kind: "item" as const, id: item.id, title: item.title })),
      done: done.map((item) => ({ kind: "item" as const, id: item.id, title: item.title, ...(item.doneAt === undefined ? {} : { doneAt: item.doneAt }) })),
      count: open.length,
    };
  };
  return {
    add: async (title) => {
      items.push({ id: `d${items.length + 1}`, title, addedAt: NOW });
      return "added";
    },
    toDo: async () => read(),
    tick: async () => "done",
    remove: async () => "done",
  };
}

function routinesOf(world: World): SyloContext["routines"] {
  return {
    ...NO_ROUTINES,
    list: async () =>
      world.routines.map(
        (routine): RoutineView => ({
          id: routine.id,
          title: routine.title,
          instructions: routine.instructions,
          schedule: { tz: ZONE, at: [routine.minutes], days: [routine.day] },
          scopes: ["core"],
          state: "active",
          next: at("2026-11-09", "08:00"),
          exp: NOW + 300 * DAY,
        }),
      ),
  };
}

function remoteOf(world: World): RemoteSessions {
  const host: CodingHost = { hostId: "h-studio", label: world.hostLabel, online: true, runsCode: true, lastUsed: false };
  const listed = (): CodingSession[] =>
    world.sessions
      .filter((session) => session.lastAt >= NOW - SESSIONS_KEPT)
      .toSorted((a, b) => b.lastAt - a.lastAt)
      .map((session) => ({
        id: session.id,
        whose: "theirs" as const,
        hostId: host.hostId,
        folder: session.folder,
        title: session.title,
        state: session.state,
        online: true,
        at: session.lastAt,
        cursor: session.lines.length,
        asking: [],
      }));
  const refuse = (): Promise<never> => Promise.reject(new Error("a question about the past starts, steers and stops nothing"));
  return {
    persons: true,
    theirWords: async () => [],
    hosts: async () => [host],
    program: async () => ({ outcome: "done", text: "Claude Code is ready.\nVersion 2.1.\nSigned in." }),
    sessions: async () => ({ sessions: listed(), unlisted: [] }),
    find: async (id) => listed().find((session) => session.id === id),
    read: async (session, after): Promise<CodingPage> => {
      const seed = world.sessions.find((each) => each.id === session.id);
      const lines = (seed?.lines ?? []).map((text, index) => ({ number: index + 1, text })).filter((line) => line.number > (after ?? 0));
      return { state: session.state, lines, cursor: seed?.lines.length ?? 0, more: false };
    },
    // The computer's own search, reduced to what a recall question needs: the lines that hold every word asked for, newest session first.
    search: async (query) => {
      const words = query.query
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length > 1);
      const hits: CodingHit[] = [];
      for (const session of world.sessions.toSorted((a, b) => b.lastAt - a.lastAt)) {
        session.lines.forEach((text, index) => {
          const lower = text.toLowerCase();
          if (words.length > 0 && words.every((word) => lower.includes(word)) && hits.length < (query.limit ?? 8)) {
            hits.push({
              session: session.id,
              line: index + 1,
              role: "claude",
              at: new Date(session.lastAt).toISOString().slice(0, 16).replace("T", " "),
              folder: session.folder,
              excerpt: text,
            });
          }
        });
      }
      return { searched: `Searched ${world.sessions.length} sessions in the folders you chose.`, hits };
    },
    readAt: async (_host, session, line): Promise<CodingPage | { readonly outcome: "refused"; readonly code: "not_found" }> => {
      const seed = world.sessions.find((each) => each.id === session);
      if (seed === undefined) {
        return { outcome: "refused", code: "not_found" };
      }
      const from = Math.max(1, line - 6);
      const lines = seed.lines.map((text, index) => ({ number: index + 1, text })).filter((each) => each.number >= from && each.number <= line + 20);
      return { state: seed.state, lines, cursor: (lines.at(-1)?.number ?? line) + 1, more: false };
    },
    resume: refuse,
    start: refuse,
    send: refuse,
    interrupt: refuse,
    stop: refuse,
    deny: refuse,
  };
}

/** The tasks the conversation prompt lists: those that have not ended. */
function promptTasks(world: World): PromptTask[] {
  return world.runs
    .filter((run) => run.endedAt === undefined)
    .map((run) => ({ id: run.id, title: run.title, waiting: run.status === "waiting", startedAt: run.startedAt }));
}

export async function buildRig(options: {
  readonly embed: Embedder;
  readonly spent: (usd: number) => void;
  readonly world?: World;
  /** `false` for a rig with no Journal, which is how main stands (the baseline). */
  readonly journal?: boolean;
  /** The mode keeps its work (lab): the context says so, as the edge's does, so a command that words its answer differently in lab does here. */
  readonly lab?: boolean;
}): Promise<Rig> {
  const world = options.world ?? WORLD;
  const kept = world.notes.map((note, index) => ({
    id: index + 1,
    at: note.at,
    by: "sylo" as const,
    text: note.text,
    version: 1,
    ...(note.sensitive === true ? { sensitive: true as const } : {}),
  }));
  const notes = memoryNotes(
    kept.map((note) => ({ at: note.at, text: note.text, ...(note.sensitive === true ? { sensitive: true as const } : {}) })),
    { readsSensitive: true },
  );
  const details = memoryDetails(NOW);
  for (const detail of DETAILS) {
    await details.inApp({ op: "put", detail: { ...detail } });
  }
  const messages = transcript(world);
  // The Journal is the fixture made from the default world (`journal-gen.ts`); a world of a test's own has none.
  const journal = options.world === undefined && options.journal !== false ? journalFrom(readFixture()) : undefined;
  const journalReads = { sensitive: 0, sources: 0 };
  const read = journal === undefined ? undefined : { source: memoryJournalSource(journal), policy: ownTurn(journalReads), ...journal };
  const memory = new FakeMemory({ messages, notes: kept, embed: options.embed, spent: options.spent, ...(read === undefined ? {} : { journal: read }) });
  const base = fakeContext({ now: NOW, zone: ZONE, notes, details, runs: runsOf(world), routines: routinesOf(world) }).ctx;
  const ctx: SyloContext = {
    ...base,
    memory,
    todos: todosOf(world),
    ...(options.lab === true ? { lab: true } : {}),
    remote: remoteOf(world),
    ...(read === undefined ? {} : { journal: journalBook({ source: read.source, policy: read.policy }) }),
  };
  return { ctx, tasks: promptTasks(world), notes: kept, messages, memory, journalReads };
}
