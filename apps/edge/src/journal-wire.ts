// The journal's three reads on the wire (client protocol, rules 320 to 324): `journal_list`, `journal_day` and `run_detail_get`, and the browser tasks' list
// `browser_tasks_get`, each answered on its own connection with exactly one of `journal_page`, `run_detail`, `browser_tasks` and `journal_result`. Reading needs the `core` key, so the checks run in
// rule 324's order: no keys, then the minute's ops (the notes' and the pages' allowance), then whether there is such a day or run, then whether it
// can be read. All three are reads, so asking again changes nothing; what is logged of one is its kind, outcome and code, never a day or a run.
//
// What an answer holds is the person's content (rule 325): it goes to the connection that asked, which is the person's own or a browser under
// their grant, and to no device host: a host's frames never reach this file.
import type { ActivityStore } from "@sylo/loop/activity-store";
import type { ClientLogStore } from "@sylo/loop/client-log-store";
import type { JournalStore } from "@sylo/loop/journal-store";
import type { Run } from "@sylo/loop/store";
import { MAX_ACTIVITY_PAGE } from "@sylo/protocol/client/audit";
import { type ClientLogListFrame, type ClientLogPageFrame, clientLogPageFrameSchema, MAX_CLIENT_LOG_PAGE } from "@sylo/protocol/client/client-log";
import {
  type ActivityListFrame,
  type ActivityPageFrame,
  activityPageFrameSchema,
  type BrowserTask,
  type BrowserTasksFrame,
  type BrowserTasksGetFrame,
  browserTaskSchema,
  browserTasksFrameSchema,
  type JournalCode,
  type JournalDayFrame,
  type JournalListFrame,
  type JournalPageFrame,
  journalPageFrameSchema,
  keptRunSummary,
  MAX_BROWSER_TASKS,
  MAX_RUN_DETAIL_BYTES,
  type RunDetailFrame,
  type RunDetailGetFrame,
  runDetailFrameSchema,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { debriefSchema, keptTaskEnd, MAX_JOURNAL_PAGE_DAYS, MAX_JOURNAL_PAGE_ENTRIES, MAX_RUN_DETAIL_STEPS } from "@sylo/protocol/client/journal";
import type { EdgeRunStore } from "./ended-runs.ts";
import { type Log, logEvent } from "./log.ts";
import type { Allowance } from "./notes.ts";
import { SealedStoreLocked } from "./sealed-store.ts";

export interface JournalWireHost {
  readonly journal: JournalStore;
  /** The person's own activity log (rules 682 to 686). */
  readonly activity: ActivityStore;
  /** The devices' own diagnostic log (rules 809 to 814). */
  readonly clientLog: ClientLogStore;
  readonly runs: Pick<EdgeRunStore, "get" | "browserTasks">;
  /** The person's local day at a time (rule 313). */
  readonly dayOf: (at: number) => Promise<string>;
  readonly now: () => number;
  /** Whether the `core` key is held: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The minute's ops for the person, the notes' and the pages' included (rule 150). */
  readonly ops: Allowance;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** Something failed that the person can't see, for the error tracker: never a day or a run. */
  readonly failed: (error: unknown) => void;
  /** A list was answered with these days (rule 320), so a day summary may be looked at; never waited for. */
  readonly listed?: (days: readonly string[]) => void;
  /** What a task kept in the person's Files and they still have (the cap `task_kept`): none when nothing, or where there are no Files. */
  readonly kept?: (runId: string) => { readonly files: number; readonly bytes: number } | undefined;
  readonly log?: Log;
}

type Answer = JournalPageFrame | RunDetailFrame | BrowserTasksFrame | ActivityPageFrame | ClientLogPageFrame | "unknown";

export class JournalWire {
  readonly #host: JournalWireHost;
  readonly #log: Log;

  constructor(host: JournalWireHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** A device asks for the journal's days, seven at a time, newest first (rule 320). */
  async list(socket: WebSocket, frame: JournalListFrame): Promise<void> {
    const sent = await this.#answer(socket, frame.opId, "list", () => this.#days(frame));
    if (sent?.type === "journal_page") {
      this.#host.listed?.(sent.days.map((each) => each.day));
    }
  }

  /** A device asks for one day's entries, newest first, a page at a time (rule 321). */
  async day(socket: WebSocket, frame: JournalDayFrame): Promise<void> {
    await this.#answer(socket, frame.opId, "day", () => this.#entries(frame));
  }

  /** A device asks what a run did (rule 322), read from the run's sealed record. */
  async runDetail(socket: WebSocket, frame: RunDetailGetFrame): Promise<void> {
    await this.#answer(socket, frame.opId, "run", () => this.#run(frame));
  }

  /** A device asks for the browser tasks that ended most recently (rule 637), read from the runs' sealed records. */
  async browserTasks(socket: WebSocket, frame: BrowserTasksGetFrame): Promise<void> {
    await this.#answer(socket, frame.opId, "browser", () => this.#browserTasks(frame));
  }

  /** A device asks for the person's own activity log, newest first, a page at a time (rule 682). */
  async activity(socket: WebSocket, frame: ActivityListFrame): Promise<void> {
    await this.#answer(socket, frame.opId, "activity", () => this.#activity(frame));
  }

  /** A full device asks for the devices' own diagnostic log, newest first, a page at a time (rule 812). */
  async clientLog(socket: WebSocket, frame: ClientLogListFrame): Promise<void> {
    await this.#answer(socket, frame.opId, "client_log", () => this.#clientLog(frame));
  }

  // Checks in rule 324's order and answers with the first code that holds. Whatever goes wrong otherwise is reported and answered
  // `unavailable`: a read changed nothing, and it may be sent again.
  async #answer(
    socket: WebSocket,
    opId: string,
    op: "list" | "day" | "run" | "browser" | "activity" | "client_log",
    read: () => Promise<Answer>,
  ): Promise<ServerFrame | undefined> {
    let code: JournalCode | undefined;
    let answer: ServerFrame | undefined;
    if (!this.#host.ready()) {
      code = "no_keys";
    } else if (!this.#host.ops.take(this.#host.now())) {
      code = "busy";
    } else {
      try {
        const made = await read();
        if (made === "unknown") {
          code = "unknown";
        } else {
          answer = made;
        }
      } catch (error) {
        if (error instanceof SealedStoreLocked) {
          code = "no_keys";
        } else {
          this.#host.failed(error);
          code = "unavailable";
        }
      }
    }
    this.#log("journal.read", { op, outcome: code === undefined ? "answered" : "refused", ...(code === undefined ? {} : { code }) });
    this.#host.sendTo(socket, answer ?? { type: "journal_result", opId, code: code ?? "unavailable" });
    // After the answer, so the device reads why before it is asked for a session.
    if (code === "no_keys") {
      this.#host.rekey();
    }
    return answer;
  }

  // Up to seven days that hold entries, from today or the day before `before`; the newest of a first page also carries its entries when it is
  // today. A day's summary and the time it was made come with it; the other days are drawn from their counts.
  async #days(frame: JournalListFrame): Promise<Answer> {
    const { journal } = this.#host;
    const today = await this.#host.dayOf(this.#host.now());
    const lines = await journal.days(frame.before, MAX_JOURNAL_PAGE_DAYS + 1);
    const days: JournalPageFrame["days"] = [];
    for (const [index, line] of lines.slice(0, MAX_JOURNAL_PAGE_DAYS).entries()) {
      const summary = await journal.summary(line.day);
      const entries =
        index === 0 && frame.before === undefined && line.day === today
          ? (await journal.entries(line.day, undefined, MAX_JOURNAL_PAGE_ENTRIES)).entries
          : undefined;
      days.push({
        day: line.day,
        count: line.count,
        notable: line.notable,
        ...(summary === undefined ? {} : { summary: summary.summary, summaryAt: summary.at }),
        ...(entries === undefined ? {} : { entries: [...entries] }),
      });
    }
    return this.#page({ type: "journal_page", opId: frame.opId, days, more: lines.length > MAX_JOURNAL_PAGE_DAYS });
  }

  async #entries(frame: JournalDayFrame): Promise<Answer> {
    const { journal } = this.#host;
    const counts = await journal.counts(frame.day);
    if (counts.count === 0) {
      return "unknown";
    }
    const summary = await journal.summary(frame.day);
    const page = await journal.entries(frame.day, frame.before, MAX_JOURNAL_PAGE_ENTRIES);
    return this.#page({
      type: "journal_page",
      opId: frame.opId,
      days: [
        {
          day: frame.day,
          count: counts.count,
          notable: counts.notable,
          ...(summary === undefined ? {} : { summary: summary.summary, summaryAt: summary.at }),
          entries: [...page.entries],
        },
      ],
      more: page.more,
    });
  }

  async #run(frame: RunDetailGetFrame): Promise<Answer> {
    const run = await this.#host.runs.get(frame.runId);
    if (run === undefined) {
      return "unknown";
    }
    const detail = runDetailFrameSchema.safeParse(runDetailOf(frame, run, this.#host.kept?.(frame.runId)));
    if (!detail.success) {
      throw new Error("a run's record doesn't make a run detail");
    }
    return detail.data;
  }

  // The newest browser tasks that ended, at most 20. A task whose record doesn't make a task (a title or a site from another version) is left
  // out rather than failing the list; what is sent is checked as a whole.
  async #browserTasks(frame: BrowserTasksGetFrame): Promise<Answer> {
    const runs = await this.#host.runs.browserTasks(MAX_BROWSER_TASKS);
    const tasks = runs.flatMap((run): BrowserTask[] => {
      const task = browserTaskSchema.safeParse(browserTaskOf(run));
      return task.success ? [task.data] : [];
    });
    const answer = browserTasksFrameSchema.safeParse({ type: "browser_tasks", opId: frame.opId, tasks: tasks.slice(0, MAX_BROWSER_TASKS) });
    if (!answer.success) {
      throw new Error("the browser tasks don't make a list");
    }
    return answer.data;
  }

  // The events below `before`, newest first; the page is checked as a whole, and one that is not a page makes the read `unavailable`.
  async #clientLog(frame: ClientLogListFrame): Promise<Answer> {
    const { entries, more } = await this.#host.clientLog.page(frame.before, frame.since, frame.limit ?? MAX_CLIENT_LOG_PAGE, this.#host.now());
    const answer = clientLogPageFrameSchema.safeParse({ type: "client_log_page", opId: frame.opId, entries, more });
    if (!answer.success) {
      throw new Error("the client log doesn't make a page");
    }
    return answer.data;
  }

  async #activity(frame: ActivityListFrame): Promise<Answer> {
    const { entries, more } = await this.#host.activity.page(frame.before, frame.limit ?? MAX_ACTIVITY_PAGE, this.#host.now());
    const answer = activityPageFrameSchema.safeParse({ type: "activity_page", opId: frame.opId, events: entries, more });
    if (!answer.success) {
      throw new Error("the activity log doesn't make a page");
    }
    return answer.data;
  }

  // A page that doesn't fit its own schema (a stored summary or entry from another version) is not sent: the read is `unavailable`.
  #page(page: JournalPageFrame): JournalPageFrame {
    const checked = journalPageFrameSchema.safeParse(page);
    if (!checked.success) {
      throw new Error("the journal doesn't make a page");
    }
    return checked.data;
  }
}

/** The turn that started the run and the message that opened the reply it was started in (rule 172), where the record has them. */
const startedIn = (run: Run): { readonly turn?: string; readonly opener?: string } => ({
  ...(run.turn === undefined ? {} : { turn: run.turn }),
  ...(run.opener === undefined ? {} : { opener: run.opener }),
});

/** A done task's own account under its line (rule 874), of an ended run only; one that is not well formed is left out here, never sent to be refused. */
function debriefOf(debrief: string | undefined): { readonly debrief?: string } {
  return debrief !== undefined && debriefSchema.safeParse(debrief).success ? { debrief } : {};
}

/**
 * What an ended run's detail adds: the task's own account (rule 874), what it took (rule 322, capability `task_record`, lowered away for a connection that does not
 * speak it) and what it kept for the person at its end (rule 634, through the one function that makes it).
 */
function endedMembers(run: Run): Pick<RunDetailFrame, "debrief" | "record" | "next" | "notes" | "blockers"> {
  return { ...debriefOf(run.debrief), ...(run.record === undefined ? {} : { record: run.record }), ...keptTaskEnd(run) };
}

/** One number for what a task cost: its record's, so an old stored run cannot show two (`costOf`). */
function sparksMember(run: Run): { readonly sparks?: number } {
  const sparks = run.record?.sparks ?? run.sparks;
  return sparks === undefined ? {} : { sparks };
}

/**
 * The run's detail as the frame says it (rule 322): a page of the steps it kept, oldest first, at most 50 (the newest, or the ones just older than
 * the step `before` names, rule 849), whether it keeps older ones, and how it ended once it has.
 */
export function runDetailOf(frame: RunDetailGetFrame, run: Run, kept?: { readonly files: number; readonly bytes: number }): RunDetailFrame {
  const ended = run.status === "done" || run.status === "failed" || run.status === "stopped";
  // a summary over the protocol's bound is left out, never cut and never sent to be refused (rule 634)
  const summary = keptRunSummary(run.summary);
  const page = stepsOf(run, frame.before);
  return {
    type: "run_detail",
    opId: frame.opId,
    runId: run.runId,
    title: run.title,
    ...(run.emoji === undefined ? {} : { emoji: run.emoji }),
    ...(run.brief === undefined ? {} : { brief: run.brief }),
    ...(run.thread === undefined ? {} : { thread: run.thread }),
    ...(run.source === undefined ? {} : { source: run.source }),
    ...startedIn(run),
    ...(run.parentRunId === undefined ? {} : { parent: run.parentRunId }),
    ...(run.helpers === undefined || run.helpers.length === 0 ? {} : { helpers: [...run.helpers] }),
    ...(summary === undefined ? {} : { summary }),
    ...sparksMember(run),
    ...(ended ? endedMembers(run) : {}),
    ...(ended && kept !== undefined && kept.files > 0 ? { kept: { files: kept.files, bytes: kept.bytes } } : {}),
    steps: page.steps.map(({ stepId, state, label, at, kind, site, detail, words, call, result }) => ({
      stepId,
      state,
      label,
      at,
      ...(kind === undefined ? {} : { kind }),
      ...(site === undefined ? {} : { site }),
      ...(detail === undefined ? {} : { detail }),
      ...(words === undefined ? {} : { words }),
      ...(call === undefined ? {} : { call }),
      ...(result === undefined ? {} : { result }),
    })),
    ...(page.earlier ? { earlier: true as const } : {}),
    ...(ended && run.endedAt !== undefined ? { outcome: run.status, endedAt: run.endedAt } : {}),
    startedAt: run.startedAt,
  };
}

/** The most sites a detail says as steps: the record keeps at most this many. */
const MAX_VISIT_STEPS = 8;

/** The longest label a `run_detail` step carries (the client protocol's frames). */
const MAX_STEP_LABEL = 80;

/**
 * The sites an ended browser task's page reached, as the steps "Opened site" the task's detail says: the record keeps them apart from its steps (rule
 * 638), and a task listed far down a long Done has no other list to read them from (the list of browser tasks is its newest few). Each is placed
 * at the task's start (when it got the browser, for one that waited for it) plus its place, so they sort before the steps the run wrote, and none is said twice.
 */
function visitSteps(run: Run): readonly NonNullable<Run["steps"]>[number][] {
  if (run.browsed !== true || run.sites === undefined) {
    return [];
  }
  const said = new Set((run.steps ?? []).map((step) => step.site ?? ""));
  return run.sites.flatMap((site, place) =>
    said.has(site)
      ? []
      : [
          {
            stepId: `visit-${place + 1}`,
            state: "done" as const,
            label: Array.from(`Opened ${site}`).slice(0, MAX_STEP_LABEL).join(""),
            at: (run.browserAt ?? run.startedAt) + place,
            site,
          },
        ],
  );
}

/**
 * The steps a run's detail says: the ones it wrote and the sites it opened, oldest first, and of them the page a `run_detail` holds: the newest
 * `MAX_RUN_DETAIL_STEPS`, or the ones just older than the step `before` names (none when it names none the run holds), with whether older ones remain.
 * The sites keep their room (at most eight) beside the steps; each one is placed among them by its time.
 */
function stepsOf(run: Run, before: string | undefined): { readonly steps: readonly NonNullable<Run["steps"]>[number][]; readonly earlier: boolean } {
  // the sites are worked out against the steps that are kept, so none is said twice
  // (room only for a site no step of its own names: each site the task reached while it ran has its step, and keeps it)
  const named = new Set((run.steps ?? []).map((step) => step.site ?? ""));
  const room = run.browsed === true ? Math.min((run.sites ?? []).filter((site) => !named.has(site)).length, MAX_VISIT_STEPS) : 0;
  const all = [...(run.steps ?? []), ...visitSteps(run).slice(0, room)].sort((one, other) => one.at - other.at);
  const end = before === undefined ? all.length : all.findIndex((step) => step.stepId === before);
  if (end === -1) {
    return { steps: [], earlier: false };
  }
  // at most `MAX_RUN_DETAIL_STEPS`, and fewer when the messages a task wrote make their text more than a frame takes (`MAX_RUN_DETAIL_BYTES`, counted as the JSON the frame holds: a quote, a backslash and a line break take two bytes each): the newest always go
  const spent = (step: NonNullable<Run["steps"]>[number]): number =>
    [step.label, step.detail, step.words, step.call, step.result].reduce(
      (sum, text) => sum + (text === undefined ? 0 : new TextEncoder().encode(JSON.stringify(text)).length),
      0,
    );
  let from = end;
  let bytes = 0;
  while (from > 0 && end - from < MAX_RUN_DETAIL_STEPS) {
    const step = all[from - 1];
    bytes += step === undefined ? 0 : spent(step);
    if (bytes > MAX_RUN_DETAIL_BYTES && from < end) {
      break;
    }
    from -= 1;
  }
  return { steps: all.slice(from, end), earlier: from > 0 };
}

/** An ended browser task as the list says it (rule 638): how it ended, when, and the sites its page reached. */
export function browserTaskOf(run: Run): unknown {
  return {
    runId: run.runId,
    title: run.title,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    outcome: run.status,
    sites: [...(run.sites ?? [])],
  };
}
