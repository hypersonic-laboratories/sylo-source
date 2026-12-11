// Where a piece of work came from (client protocol, rules 1029 to 1032, from `WORK_SOURCE_MINOR`): one small record on every run, to-do, note write and
// card, so that "from Remote" and "from a hub app" are read from the work itself and never guessed from its words. It is the work's source, not the
// words' origin: a message the person sent carries its own record of how it was typed, dictated or tapped, which says nothing about the work it started.
//
// A source is content: a thread, a task, a computer and a session say what the person did. It is sealed inside the record it sits on, travels only to the
// person's own connections, and is never put in a log line, an error report or diagnostics.
import { z } from "zod";

/** The minor that told a device where each run, to-do and card came from (rules 1029 to 1032): `source` on `run_start`, `run_detail`, a `todos` item and a `card`. */
export const WORK_SOURCE_MINOR = 223;

/**
 * The apps a source names besides a hub app: the conversation, a task, a routine's firing, a Remote session, an import, a phone call and your Sylo's own
 * upkeep of its memory (the nightly tidy and the passes that re-judge, clean and weigh what it knows), which is not the conversation.
 */
export const workApps = ["chat", "tasks", "routine", "remote", "import", "call", "memory"] as const;
export type WorkApp = (typeof workApps)[number];

/** Who started the work: the person's own words, your Sylo itself, or an app or an outside program's call. */
export const workStarters = ["person", "sylo", "app"] as const;
export type WorkStarter = (typeof workStarters)[number];

/** A hub app's id as a source names it: `a-` and the app's own id, in the characters an app id has. */
export const HUB_APP_SOURCE = /^a-[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** The longest hub app id a source names, `a-` included. */
export const MAX_HUB_APP_SOURCE = 48;
/** The longest id a source holds for a thread, a task, a routine, a computer or a session. */
export const MAX_SOURCE_ID = 64;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** The longest name of the action a hub app called. */
export const MAX_SOURCE_ACTION = 48;
const ACTION = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/;

/** Where a piece of work came from. Every member but `app` and `by` is absent when it does not apply. */
export interface WorkSource {
  /** What it came from: a built-in app, or `a-` and a hub app's id. */
  readonly app: WorkApp | `a-${string}`;
  /** Who started it. `app` only for a Remote session or a hub app: they call in, the person and your Sylo do not. */
  readonly by: WorkStarter;
  /** The side chat it was asked in; absent for the main chat. */
  readonly thread?: string;
  /** For `chat`, the person's newest message the turn that started the work had taken: with `thread`, the ask a unit of work answers. */
  readonly seq?: number;
  /** The task or worker doing it, when one is: work a task does carries the source of what started the task, and the task's id here. */
  readonly run?: string;
  /** The routine whose firing it is, for `routine`. */
  readonly routine?: string;
  /** The computer a Remote session runs on: its host's id, never the name the person sees. Only for `remote`. */
  readonly computer?: string;
  /**
   * For `remote`, the id of the Remote unit the host's report names: the run's id (a run your Sylo started on the computer; `run` cannot hold it, because
   * a task's own work overwrites `run` with the task's id), or the person's own session at the computer, which is that session's id. A hub app's call names
   * none (its tool is the `action`).
   */
  readonly session?: string;
  /** For a hub app, the name of the action it called, a token: what repeats of the same action are told apart by. */
  readonly action?: string;
}

/** What a record that was written before sources reads as: asked for in the conversation, by the person. */
export const LEGACY_SOURCE: WorkSource = Object.freeze({ app: "chat", by: "person" });

/**
 * What a record whose source is there but cannot be read reads as: asked for in the conversation, by your Sylo, never by the person. A source sealed by a newer version
 * (a card read after a rollback) says who started the work in words this version cannot read, so it does not claim the person's; a record with no source at all is
 * `LEGACY_SOURCE`, which is only what a record written before sources reads as.
 */
export const UNREADABLE_SOURCE: WorkSource = Object.freeze({ app: "chat", by: "sylo" });

/** What your Sylo's own upkeep of its memory came from: no conversation and no person's words, only your Sylo tidying what it already holds. */
export const MEMORY_SOURCE: WorkSource = Object.freeze({ app: "memory", by: "sylo" });

/** What an import's run came from: a file or paste the person brought in themselves. */
export const IMPORT_SOURCE: WorkSource = Object.freeze({ app: "import", by: "person" });

/**
 * What a Remote session's call into Sylo came from: the session's own id on the computer it runs on, and `by: "app"` since the session calls in. It is
 * the transport that says this, from the host's report and the run it names, so what the session's model writes in a command can never name another.
 */
export function remoteSource(computer: string, session: string): WorkSource {
  // An id the wire's source would refuse reads back as the conversation's, by the person: refused here, where it is made, rather than forged by omission.
  if (!ID.test(computer) || !ID.test(session)) {
    throw new RangeError("a Remote source names its computer and session by ids of letters, digits, - and _");
  }
  return { app: "remote", by: "app", computer, session };
}

/**
 * What a conversation's work came from: the thread it was in (absent for the main chat) and the person's newest message it had taken, started by the person
 * or, when your Sylo spoke first, by your Sylo. The one place that builds it, so a turn's tasks, notes and cards, and the Journal's items of the conversation,
 * name it in the same words.
 */
export function chatSource(by: "person" | "sylo", at: { readonly thread?: string | undefined; readonly seq?: number | undefined } = {}): WorkSource {
  return {
    app: "chat",
    by,
    ...(at.thread === undefined ? {} : { thread: at.thread }),
    ...(at.seq === undefined || at.seq < 1 ? {} : { seq: at.seq }),
  };
}

/**
 * What a routine's firing came from: your Sylo started it on the person's signed schedule, and `run` is the run it is, once there is one. The one place that
 * says it, so what the run writes, the cards it opens and the run itself cannot name the same firing in different words.
 */
export function routineSource(routine: string, run?: string): WorkSource {
  return { app: "routine", by: "sylo", routine, ...(run === undefined ? {} : { run }) };
}

const appName = z.custom<`a-${string}`>((value) => typeof value === "string" && isHubApp(value), "a hub app's id after a-");

/** The wire's source (rules 1029 to 1032): strict, so a member this version does not know is refused rather than dropped. */
export const workSourceSchema = z
  .strictObject({
    app: z.union([z.enum(workApps), appName]),
    by: z.enum(workStarters),
    thread: z.string().regex(ID).exactOptional(),
    run: z.string().regex(ID).exactOptional(),
    routine: z.string().regex(ID).exactOptional(),
    computer: z.string().regex(ID).exactOptional(),
    session: z.string().regex(ID).exactOptional(),
    seq: z.int().min(1).exactOptional(),
    action: z.string().max(MAX_SOURCE_ACTION).regex(ACTION).exactOptional(),
  })
  .refine((source) => source.by !== "app" || source.app === "remote" || isHubApp(source.app), { message: "an app's call only from Remote or a hub app" })
  .refine((source) => source.computer === undefined || source.app === "remote", { message: "a computer only for Remote" })
  .refine((source) => source.routine === undefined || source.app === "routine", { message: "a routine only for a routine" })
  .refine((source) => source.seq === undefined || source.app === "chat", { message: "an ask's message only for the conversation" })
  .refine((source) => source.action === undefined || isHubApp(source.app), { message: "an action only for a hub app" })
  .refine((source) => source.session === undefined || source.app === "remote" || isHubApp(source.app), { message: "a session only for Remote or a hub app" });

/**
 * What a Hub app wrote, before any rule of the place it is written to: the invisible characters (`\p{Cf}` and the default-ignorable ones: bidi overrides, zero-width, tag and
 * variation-selector characters, fillers) are taken out, since a person never sees them and a model reads them. Every write of an app's words starts here (a journal line, a to-do, a fact), and then meets the
 * same rule the person's own words meet there.
 */
export function appWords(text: string): string {
  return text.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "");
}

/** Whether `app` names a hub app. */
export function isHubApp(app: string): app is `a-${string}` {
  return app.length <= MAX_HUB_APP_SOURCE && HUB_APP_SOURCE.test(app);
}

/** Whether `value` is a source as the wire holds one. */
export function isWorkSource(value: unknown): value is WorkSource {
  return workSourceSchema.safeParse(value).success;
}

/** `source`, or what a record with none reads as. */
export function sourceOrLegacy(source: WorkSource | undefined): WorkSource {
  return source ?? LEGACY_SOURCE;
}

/**
 * The source of work that a task does: what started the task, with the task named. A task started in the conversation keeps that chat as where
 * its work came from, and its notes and cards say which task wrote them.
 */
export function withRun(source: WorkSource | undefined, run: string): WorkSource {
  return { ...sourceOrLegacy(source), run };
}

/**
 * The words a row says of where its work came from, or none when the conversation is where: a task the person asked for in the chat needs no
 * line. `appName` is the hub app's own name, when the reader knows it; a hub app whose name is not known is said as an app.
 */
export function workSourceLabel(source: WorkSource | undefined, hubAppName?: string): string | undefined {
  const { app } = sourceOrLegacy(source);
  switch (app) {
    case "chat":
      return undefined;
    case "remote":
      return "from Code";
    case "routine":
      return "from a routine";
    case "tasks":
      return "from a task";
    case "import":
      return "from an import";
    case "call":
      return "from a call";
    case "memory":
      return "from tidying memory";
    default: {
      const name = hubAppName?.trim();
      return name === undefined || name === "" ? "from an app" : `from ${name}`;
    }
  }
}

/** Whether two sources name the same place: every member alike. */
export function sameWorkSource(one: WorkSource | undefined, other: WorkSource | undefined): boolean {
  const a = sourceOrLegacy(one);
  const b = sourceOrLegacy(other);
  return (
    a.app === b.app &&
    a.by === b.by &&
    a.thread === b.thread &&
    a.seq === b.seq &&
    a.run === b.run &&
    a.routine === b.routine &&
    a.computer === b.computer &&
    a.session === b.session &&
    a.action === b.action
  );
}

/**
 * The source of a record read from storage, where the member may hold anything: a source this version understands, or none. A record that
 * holds something else (written by a newer version) reads as having none, so one bad member never blanks a list.
 */
export function readWorkSource(value: unknown): WorkSource | undefined {
  const parsed = workSourceSchema.safeParse(value);
  return parsed.success ? (parsed.data as WorkSource) : undefined;
}

/**
 * The source a stored record's member holds, for every reader of a kept record (a card, a run's detail, a to-do, a note, a journal item): none when the record has no
 * member (written before sources, which reads as `LEGACY_SOURCE`, the person's), and `UNREADABLE_SOURCE` when it has one this version cannot read (written by a newer
 * version, then rolled back), which is never the person's. One reader, so that no kind of record turns a member it cannot read into the person's own words.
 * Input to a writer is `readWorkSource`: what is not a source is left out there, and nothing is kept for it.
 */
export function readStoredSource(member: unknown): WorkSource | undefined {
  return member === undefined ? undefined : (readWorkSource(member) ?? UNREADABLE_SOURCE);
}
