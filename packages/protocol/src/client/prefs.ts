// The person's display preferences (the client protocol, rule 1000): small choices every one of their devices shows alike, kept on the account by
// the server and not on the device. This module is the pure part both sides share: the minor, the values, what the server keeps, what a change
// is, and when the server's record shows what a device asked for.
//
// A preference is a view's name, content-free, so the server keeps it in its plain storage and it travels as it is. A later preference is a new
// optional member of `prefs_set`, `prefs` and the kept record, under a minor of its own.
import * as z from "zod";

/** The minor that added the person's preferences: `prefs_set` and `prefs` (rule 1000). */
export const PREFS_MINOR = 158;

/**
 * The minor that added `chromesOnly` to `prefs_set` and `prefs` (rule 1000), the switch "fill by itself only into my paired Chromes", which is retired: no
 * server keeps it, tells it or reads it any more, and whether your Sylo signs in by itself is the autonomy level alone (rule 593). The member stays decodable
 * on a connection of this minor or more so that a build that still has the switch is neither refused nor told anything it must act on: a client that sends it
 * is answered like any other `prefs_set` and nothing changes. From this minor the sync still always holds `prefs`, which those builds read as "heard", so that
 * none of them waits for a word the server never sends.
 */
export const PREFS_CHROMES_MINOR = 185;

/**
 * The minor that added the person's own number of tasks at once to the preferences (rule 1000): `tasksAtOnce`, the most background tasks that go at once on
 * their Sylo, the same on every plan and every kind of server. Their Sylo reads it live; a device below this minor knows no such setting and shows none.
 */
export const TASKS_AT_ONCE_MINOR = 248;
/** The tasks that go at once for a person who never chose a number, on every plan and every kind of server (rule 1000 and the commands spec, rule 82). */
export const TASKS_AT_ONCE_DEFAULT = 32;
/** The fewest tasks at once a person may choose: one. */
export const TASKS_AT_ONCE_MIN = 1;
/** The most tasks at once a person may choose: what one Sylo's object was measured to carry with the conversation still quick (the tasks-at-once load test). */
export const TASKS_AT_ONCE_MAX = 32;
/** A number of tasks at once as `prefs_set` and `prefs` carry it: a whole number from `TASKS_AT_ONCE_MIN` to `TASKS_AT_ONCE_MAX`. */
export const tasksAtOnceSchema = z.int().min(TASKS_AT_ONCE_MIN).max(TASKS_AT_ONCE_MAX);

/** The views the Mepedia graph opens in (rule 1000): the pages, or the facts the pages hold. */
export const mepediaGraphViews = ["pages", "facts"] as const;
export type MepediaGraphView = (typeof mepediaGraphViews)[number];
/** The view of a person who never chose one (rule 1000). */
export const DEFAULT_MEPEDIA_GRAPH: MepediaGraphView = "pages";

/** A view as `prefs_set` and `prefs` carry it: one of the two, so any other value is refused where the frame is read. */
export const mepediaGraphSchema = z.enum(mepediaGraphViews);

/** The views the person's Drive opens in (capability `drive_folders`): tiles, or rows. */
export const driveViews = ["grid", "list"] as const;
export type DriveView = (typeof driveViews)[number];
export const driveViewSchema = z.enum(driveViews);

/** What a device changes (rule 1000): each member given replaces the one kept, each left out stays. */
export interface PrefsChange {
  readonly mepediaGraph?: MepediaGraphView;
  readonly tasksAtOnce?: number;
  /** The Remote journal switch (rule 1076): whether a coding session on the person's computers may be handed over to the Journal. */
  readonly remoteJournal?: boolean;
  /** The Drive's view (capability `drive_folders`): the same on every device. */
  readonly driveView?: DriveView;
}

/** What the server keeps (rule 1000): the preferences set so far and when it took the latest change. */
export interface KeptPrefs {
  readonly v: 1;
  readonly mepediaGraph?: MepediaGraphView;
  readonly tasksAtOnce?: number;
  readonly remoteJournal?: boolean;
  readonly driveView?: DriveView;
  readonly at: number;
}

/**
 * A stored number of tasks at once as it is read: a number brought into the range this build allows (a later build that lowers the most, or a rollback
 * after one raised it, never leaves a stored number out of range), or none when it is no number at all, so the build's default stands.
 */
export function keptTasksAtOnce(stored: unknown): number | undefined {
  if (typeof stored !== "number" || !Number.isFinite(stored)) {
    return undefined;
  }
  return Math.min(TASKS_AT_ONCE_MAX, Math.max(TASKS_AT_ONCE_MIN, Math.round(stored)));
}

/**
 * What the server keeps, as it is read (rule 1000): the preferences set so far and when it took the latest change. The person's number of tasks at once
 * never makes the record unreadable, which would lose the view beside it: a number outside the range is brought into it (`keptTasksAtOnce`) and what is no
 * number is left out, so the build's default stands. A record written while the switch `chromesOnly` still existed holds that member: it is read past, never
 * used, and dropped from what is read, so the next change writes the record without it. Any other member, or a view that is neither, is no record of this build.
 */
export const keptPrefsSchema = z
  .strictObject({
    v: z.literal(1),
    mepediaGraph: mepediaGraphSchema.exactOptional(),
    tasksAtOnce: z.unknown().exactOptional(),
    remoteJournal: z.boolean().exactOptional(),
    driveView: driveViewSchema.exactOptional(),
    at: z.int().min(0),
    /** The retired switch (rule 1000), a record's old member only. */
    chromesOnly: z.boolean().exactOptional(),
  })
  .transform(({ chromesOnly: _retired, tasksAtOnce, ...record }): KeptPrefs => {
    const tasks = keptTasksAtOnce(tasksAtOnce);
    return tasks === undefined ? record : { ...record, tasksAtOnce: tasks };
  });

/** The members of a change that are given (rule 1000), for a check that it changes something and for a log line's count. */
export function prefsMembers(change: PrefsChange): number {
  return Object.values(change).filter((value) => value !== undefined).length;
}

/** `earlier` with `next` on top: each member of `next` replaces, the rest stay. */
export function mergePrefs(earlier: PrefsChange | undefined, next: PrefsChange): PrefsChange {
  const mepediaGraph = next.mepediaGraph ?? earlier?.mepediaGraph;
  const tasksAtOnce = next.tasksAtOnce ?? earlier?.tasksAtOnce;
  const remoteJournal = next.remoteJournal ?? earlier?.remoteJournal;
  const driveView = next.driveView ?? earlier?.driveView;
  return {
    ...(mepediaGraph === undefined ? {} : { mepediaGraph }),
    ...(tasksAtOnce === undefined ? {} : { tasksAtOnce }),
    ...(remoteJournal === undefined ? {} : { remoteJournal }),
    ...(driveView === undefined ? {} : { driveView }),
  };
}

/** Whether the server's record shows what this device changed (rule 1000): each member the device set, as it set it. */
export function prefsShown(wanted: PrefsChange, record: PrefsChange | undefined): boolean {
  return (
    (wanted.mepediaGraph === undefined || wanted.mepediaGraph === record?.mepediaGraph) &&
    (wanted.tasksAtOnce === undefined || wanted.tasksAtOnce === (record?.tasksAtOnce ?? TASKS_AT_ONCE_DEFAULT)) &&
    (wanted.remoteJournal === undefined || wanted.remoteJournal === record?.remoteJournal) &&
    (wanted.driveView === undefined || wanted.driveView === record?.driveView)
  );
}

/** The tasks that go at once for a record of preferences: the person's own number, or `TASKS_AT_ONCE_DEFAULT` where they never chose one. */
export function tasksAtOnceOf(record: PrefsChange | undefined): number {
  return record?.tasksAtOnce ?? TASKS_AT_ONCE_DEFAULT;
}

/**
 * The person's Remote journal switch in a record of preferences (rule 1076): what a device set, or undefined before any device has, when no session of theirs is
 * handed over to the Journal. It is never assumed on: the server holds a handover (`later`) until it knows.
 */
export function remoteJournalOf(record: PrefsChange | undefined): boolean | undefined {
  return record?.remoteJournal;
}
