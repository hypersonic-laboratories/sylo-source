// The browser tasks this device has seen (the client protocol, rules 337 to 346 and 504 to 507), as the chat shows each: where it is, the sites
// it went to, a hand-over and what became of it, the person holding the browser, a browser opened for them, and how it ended. Runs live in the chat only until they end,
// so this keeps what a task's card shows as its record afterwards: in memory, for as long as the chat is linked.
import type { RunEndFrame, RunPlace } from "@sylo/protocol/client/frames";
import type { Run } from "@sylo/protocol/client/session";
import type { RunEvent } from "../chat/store.ts";

/** A hand-over's ask: the site it was on, and what came of it (taken over, answered "Not now", or ended by a stop). */
export interface HandoverAsk {
  readonly id: string;
  readonly since: number;
  readonly site?: string;
  /** Asked by a browser opened for the person (rule 505): their own browser, open for them, not a step only they may take. */
  readonly open?: true;
  /** It waits on a request only a full device's Vault answers (rule 915): a browser's web app can't finish it, and says so. */
  readonly vault?: true;
  /** `closed`: a browser opened for the person ended with its ask still open, as one closed for going unused does. */
  readonly answer?: { readonly outcome: "done" | "declined" | "stopped" | "closed"; readonly at: number };
}

export interface BrowserTask {
  readonly runId: string;
  readonly title: string;
  readonly thread?: string;
  readonly startedAt: number;
  readonly state: "running" | "waiting";
  readonly label?: string;
  /** The site its page is on now, as its updates name it. */
  readonly site?: string;
  /** The host it runs on, when it is the person's own Chrome (the id of the host the hosts frame lists); absent for the cloud box. */
  readonly hostId?: string;
  /** The browser it is in (client protocol, rule 766), as its updates said it: the person's own Chrome, or the cloud's; absent while they have not said. */
  readonly place?: RunPlace;
  /** Each site it reached, in order, with when. */
  readonly visits: readonly { readonly site: string; readonly at: number }[];
  /** Each distinct thing its label said, in order, with when this device heard it: the task's own words, the steps of its detail. The newest ${MAX_LABELS}. */
  readonly labels: readonly { readonly label: string; readonly at: number }[];
  readonly asks: readonly HandoverAsk[];
  /**
   * The person holds its browser, from any of their devices (rule 341). `by` is the screen that holds it, as the run named it (capability `screen_holds`; absent for a hold
   * that does not say): `holderOfHold` (./holder.ts) is the one reader that words it.
   */
  readonly control?: { readonly since: number; readonly by?: string };
  /** A browser opened for the person (rule 505), until a note made it a task of its own. */
  readonly open?: true;
  readonly handedBack?: { readonly at: number; readonly note?: string };
  /** How it ended, and why when the server said (rule 507): an opened browser closed after going unused, or the account's limit that stopped it. */
  readonly ended?: { readonly outcome: "done" | "failed" | "stopped"; readonly at: number; readonly reason?: RunEndFrame["reason"] };
}

/**
 * The most tasks kept for the record: the oldest ended one goes first. Not twenty: a person who sends two dozen tasks in an afternoon has the sites and
 * the steps of each as long as the app is open (what is kept is a few labels and hosts a task, in memory only), and what this device never saw of a
 * task is read from your Sylo's record of it (the journal's `run_detail`, which names each site its page reached).
 */
export const MAX_TASKS = 200;
/** The most labels a task keeps: a bounded history, in memory only. */
export const MAX_LABELS = 50;
/** How long a running task one synced list left out stays running with nothing heard of it (the run book's `MISS_GRACE_MS`, which ends it there too). */
export const MISS_GRACE_MS = 120_000;

/** What the run book says of a run, as far as a task's chat and end are decided: the book (features/things/runs.ts) satisfies it. */
export type RunBookFacts = {
  readonly going: readonly { readonly runId: string; readonly thread: string | null }[];
  readonly ended: readonly {
    readonly runId: string;
    readonly thread: string | null;
    readonly ending?: "done" | "failed" | "stopped" | "unseen";
    readonly endedAt?: number;
  }[];
};

/**
 * The chat a browser task belongs to (null: the main chat), decided here and nowhere else: the run book's word when it names a side chat, else the one the
 * task's own run frame carried, else the main chat. The card, its pointer and its deep link all read this, so they never disagree.
 */
export function taskThread(task: Pick<BrowserTask, "runId" | "thread">, book: RunBookFacts | undefined): string | null {
  const listed = book?.going.find((run) => run.runId === task.runId) ?? book?.ended.find((run) => run.runId === task.runId);
  return listed?.thread ?? task.thread ?? null;
}

/**
 * Whether a task's run really ended: a heard end, or the run book saying so. A run the book still lists as going has not, whatever a held still, a task
 * missing from one sync or a view turned down as not found suggested. The only "ended" the card and the full view read.
 */
export function taskEnded(task: Pick<BrowserTask, "runId" | "ended"> | undefined, book: RunBookFacts | undefined): boolean {
  if (task === undefined) {
    return false;
  }
  if (book?.going.some((run) => run.runId === task.runId)) {
    return false;
  }
  return task.ended !== undefined || (book?.ended.some((run) => run.runId === task.runId) ?? false);
}

export class BrowserTasks {
  readonly #now: () => number;
  readonly #tasks = new Map<string, BrowserTask>();
  readonly #listeners = new Set<() => void>();
  /** Runs the chat let go of past the most it follows: they may still be going, so being unlisted says nothing of their end. */
  readonly #dropped = new Set<string>();
  /**
   * The tasks whose wait the person turned down with "Not now" (rule 342), until the task ends or leaves its wait. A fact about the wait, not a timer: while
   * it stands, a hand-over the task still reports is the one turned down and opens no new ask, offline or not. The stop itself is kept by the session.
   */
  readonly #declined = new Set<string>();
  /** The running tasks one synced list left out (its sync generation, and when): going until a later sync leaves them out too, or `MISS_GRACE_MS` pass with nothing heard. */
  readonly #missed = new Map<string, { readonly gen: number; readonly at: number }>();
  #list: readonly BrowserTask[] = [];
  /** Whether the run book still lists a run as going: a view turned down as not found does not end such a run (`gone`). */
  #going: (runId: string) => boolean = () => false;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** Where the run book is read from, for `gone`. */
  listedBy(going: (runId: string) => boolean): void {
    this.#going = going;
  }

  /** Every task, oldest first. */
  get tasks(): readonly BrowserTask[] {
    return this.#list;
  }

  get(runId: string): BrowserTask | undefined {
    return this.#tasks.get(runId);
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * The runs a chat follows now, as a sync left them: each browser task among them as it stands. With `synced` (the list is your Sylo's, as the
   * run book reads it: its first sync is over and it could read what it holds), a task that is no longer listed has ended, though no end was heard
   * of it (it ended while this device was away, or past what a sync tells of): it reads as done, so its card, its panel and its Stop do not go on
   * saying it waits. A task one list leaves out is only marked: it ends when a later sync (`gen`, the count of syncs completed) still leaves it out, or after
   * `MISS_GRACE_MS` with nothing heard, and any frame naming it clears the mark. One the chat let go of past the most it follows (`run_dropped`) may still be going, and is left as it was.
   */
  seen(runs: readonly Run[], synced = false, gen = 0): void {
    let changed = false;
    for (const run of runs) {
      this.#dropped.delete(run.runId);
      changed = this.#take(run) || changed;
    }
    if (synced && this.#sweep(new Set(runs.map((run) => run.runId)), gen)) {
      changed = true;
    }
    if (changed) {
      this.#changed();
    }
  }

  /** Marks each running task the list leaves out, and ends one a later sync (or the grace) confirms gone; whether any ended. */
  #sweep(listed: ReadonlySet<string>, gen: number): boolean {
    let ended = false;
    for (const task of [...this.#tasks.values()]) {
      if (task.ended !== undefined || listed.has(task.runId) || this.#dropped.has(task.runId)) {
        continue;
      }
      const at = this.#now();
      const missed = this.#missed.get(task.runId);
      if (missed === undefined) {
        this.#missed.set(task.runId, { gen, at });
        continue;
      }
      if (gen <= missed.gen && at - missed.at < MISS_GRACE_MS) {
        continue;
      }
      this.#missed.delete(task.runId);
      const { control, ...rest } = task;
      this.#declined.delete(task.runId);
      this.#tasks.set(task.runId, { ...rest, asks: endedAsks(task, at), ended: { outcome: "done", at } });
      ended = true;
    }
    return ended;
  }

  /** The edge no longer knows the task (a view of it was turned down as not found): it ended, though no end was heard, so it reads as done with no hold. */
  gone(runId: string): void {
    const task = this.#tasks.get(runId);
    if (task === undefined || task.ended !== undefined || this.#going(runId)) {
      return;
    }
    const { control, ...rest } = task;
    const at = this.#now();
    this.#declined.delete(runId);
    this.#tasks.set(runId, { ...rest, asks: endedAsks(task, at), ended: { outcome: "done", at } });
    this.#changed();
  }

  heard(event: RunEvent): void {
    if (event.kind === "run_end") {
      const task = this.#tasks.get(event.run.runId);
      this.#declined.delete(event.run.runId);
      this.#missed.delete(event.run.runId);
      if (task !== undefined && task.ended === undefined) {
        const { control, ...rest } = task;
        const asks = event.outcome === "stopped" ? stoppedAsks(task.asks, control, event.at) : endedAsks(task, event.at);
        const ended = { outcome: event.outcome, at: event.at, ...(event.reason === undefined ? {} : { reason: event.reason }) };
        this.#tasks.set(task.runId, { ...rest, asks, ended });
        this.#changed();
      }
      return;
    }
    if (event.kind === "run_dropped") {
      this.#dropped.add(event.run.runId);
      return;
    }
    this.#dropped.delete(event.run.runId);
    if (this.#take(event.run)) {
      this.#changed();
    }
  }

  /**
   * The person answered a hand-over "Not now" (rule 342): the ask ends `declined`, and the task is being stopped, as its card says, so it never
   * asks them the same again. The decline stands until the task ends or leaves its wait: a hand-over it still reports meanwhile is the one turned
   * down, and no card for it opens again, whatever the connection does.
   */
  declined(runId: string, askId: string): void {
    this.#answer(runId, askId, "declined");
    if (this.#tasks.get(runId)?.ended === undefined) {
      this.#declined.add(runId);
    }
  }

  /** The person handed the browser back from this device, with a note for your Sylo if they wrote one. */
  handedBack(runId: string, note: string | undefined): void {
    const task = this.#tasks.get(runId);
    if (task !== undefined) {
      this.#tasks.set(runId, { ...task, handedBack: { at: this.#now(), ...(note === undefined ? {} : { note }) } });
      this.#changed();
    }
  }

  forget(): void {
    this.#tasks.clear();
    this.#declined.clear();
    this.#dropped.clear();
    this.#changed();
  }

  /** A browser task's run as it stands now; false when nothing of it changed. */
  #take(run: Run): boolean {
    if (run.kind !== "browser") {
      return false;
    }
    const now = this.#now();
    this.#missed.delete(run.runId);
    const before = this.#tasks.get(run.runId);
    const site = run.site;
    const control = run.control === "person" ? heldAfter(before?.control, run.heldBy, now) : undefined;
    // A run the session still follows has not ended: an end this device heard of it was a guess, or an earlier run's under the same id. A task
    // going on in the same browser reads as going on, never "completed".
    const resumed = before?.ended !== undefined;
    // A task that went on (it is running again) has left the wait that was turned down; a later hand-over is a new one.
    if (run.state !== "waiting") {
      this.#declined.delete(run.runId);
    }
    const task: BrowserTask = {
      runId: run.runId,
      title: run.title,
      ...(run.thread === undefined ? {} : { thread: run.thread }),
      startedAt: run.startedAt,
      state: run.state,
      ...(run.label === undefined ? {} : { label: run.label }),
      ...(site === undefined ? {} : { site }),
      ...whereOf(run),
      visits: visitsAfter(before?.visits ?? [], site, now),
      labels: labelsAfter(before?.labels ?? [], run.label, now),
      asks: asksAfter(before?.asks ?? [], run, now, this.#declined.has(run.runId), before?.handedBack),
      ...(control === undefined ? {} : { control }),
      ...(run.open === true ? { open: true as const } : {}),
      ...recordOf(before, resumed),
    };
    if (before !== undefined && !resumed && same(before, task)) {
      return false;
    }
    this.#tasks.set(run.runId, task);
    return true;
  }

  #answer(runId: string, askId: string, outcome: "done" | "declined"): void {
    const task = this.#tasks.get(runId);
    if (task === undefined || !task.asks.some((ask) => ask.id === askId && ask.answer === undefined)) {
      return;
    }
    const at = this.#now();
    this.#tasks.set(runId, { ...task, asks: task.asks.map((ask) => (ask.id === askId ? { ...ask, answer: { outcome, at } } : ask)) });
    this.#changed();
  }

  #changed(): void {
    if (this.#tasks.size > MAX_TASKS) {
      const oldest = [...this.#tasks.values()].find((task) => task.ended !== undefined);
      if (oldest !== undefined) {
        this.#tasks.delete(oldest.runId);
      }
    }
    this.#list = [...this.#tasks.values()].sort((a, b) => a.startedAt - b.startedAt);
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

/**
 * A task's asks once `run` says where it stands: a hand-over opens one unless one is open; one open ends as the hand-over does, taken over,
 * answered in words or resumed, which the card tells as the person having done it.
 * An ask the run withdrew (resumed with no hand-back since it opened: the task went on by itself) leaves one quiet line, and only the
 * newest: when a new ask opens, the earlier withdrawn ones are dropped, so a task that is held and let go again and again never piles them up.
 * Answered asks (taken over and handed back, turned down, stopped) keep their receipts.
 */
function asksAfter(asks: readonly HandoverAsk[], run: Run, now: number, declined: boolean, handedBack: BrowserTask["handedBack"]): readonly HandoverAsk[] {
  const last = asks.at(-1);
  const open = last?.answer === undefined ? last : undefined;
  // A task the person said "Not now" to is being stopped: while that stands, a hand-over it still reports is the one they turned down, never a new ask.
  if (run.handover === true && open === undefined && !declined) {
    // the next number after every ask so far (the withdrawn ones about to go too), so an id is never one that stood before
    const next = Math.max(0, ...asks.map((each) => Number(each.id.slice(each.id.lastIndexOf("-") + 1)) || 0)) + 1;
    const ask: HandoverAsk = {
      id: `handover-${run.runId}-${next}`,
      since: now,
      ...(run.site === undefined ? {} : { site: run.site }),
      ...(run.open === true ? { open: true as const } : {}),
      ...(run.vault === true ? { vault: true as const } : {}),
    };
    return [...asks.filter((each) => !withdrawn(each, handedBack)), ask];
  }
  // the request it waits on may come, or end, while the hand-over stays
  if (run.handover === true && open !== undefined && (open.vault === true) !== (run.vault === true)) {
    const { vault: _, ...rest } = open;
    const ask: HandoverAsk = run.vault === true ? { ...rest, vault: true } : rest;
    return asks.map((each) => (each === open ? ask : each));
  }
  if (run.handover !== true && open !== undefined) {
    return asks.map((ask) => (ask === open ? { ...ask, answer: { outcome: "done" as const, at: now } } : ask));
  }
  return asks;
}

/** An ask the run ended by going on: answered done, and the person did not take control and hand it back since it opened. */
function withdrawn(ask: HandoverAsk, handedBack: BrowserTask["handedBack"]): boolean {
  return ask.answer?.outcome === "done" && (handedBack === undefined || handedBack.at < ask.since);
}

/**
 * A stopped task's asks: one still open, or one the person's taking the browser answered while they still held it at the stop, ended by the
 * stop and not handed back. A stop while held sends only the run's end (client protocol, rule 344), so the hold is still here to tell.
 */
function stoppedAsks(asks: readonly HandoverAsk[], control: BrowserTask["control"], at: number): readonly HandoverAsk[] {
  const byStop = (ask: HandoverAsk): boolean =>
    ask.answer === undefined || (control !== undefined && ask.answer.outcome === "done" && ask.answer.at >= control.since);
  return asks.map((ask) => (byStop(ask) ? { ...ask, answer: { outcome: "stopped" as const, at } } : ask));
}

/** A task's ask still open when it ended otherwise than by a stop: closed with it, whatever the task was. An ended task asks nobody for anything. */
function endedAsks(task: BrowserTask, at: number): readonly HandoverAsk[] {
  return task.asks.map((ask) => (ask.answer === undefined ? { ...ask, answer: { outcome: "closed" as const, at } } : ask));
}

/** What a task keeps whatever its run says next: how it was handed back from this device, and how it ended, unless the run is going again. */
function recordOf(before: BrowserTask | undefined, resumed: boolean): Pick<BrowserTask, "handedBack" | "ended"> {
  return {
    ...(before?.handedBack === undefined ? {} : { handedBack: before.handedBack }),
    ...(before?.ended === undefined || resumed ? {} : { ended: before.ended }),
  };
}

/** The sites once the run says it is on `site`: one more when it is not the one reached last. */
function visitsAfter(before: BrowserTask["visits"], site: string | undefined, at: number): BrowserTask["visits"] {
  return site !== undefined && site !== before.at(-1)?.site ? [...before, { site, at }] : before;
}

/** The labels once the run says `label`: one more when it is not the one said last (a run with none says nothing), the newest `MAX_LABELS`. */
function labelsAfter(before: BrowserTask["labels"], label: string | undefined, at: number): BrowserTask["labels"] {
  const words = label?.trim();
  if (words === undefined || words === "" || words === before.at(-1)?.label) {
    return before;
  }
  return [...before, { label: words, at }].slice(-MAX_LABELS);
}

/** Where the run is, as its updates said it (client protocol, rule 766): the host and the place, each only when told. */
function whereOf(run: Pick<Run, "hostId" | "place">): Pick<BrowserTask, "hostId" | "place"> {
  return { ...(run.hostId === undefined ? {} : { hostId: run.hostId }), ...(run.place === undefined ? {} : { place: run.place }) };
}

/** The hold as it stands after an update: the same object while nothing about it changed, so a task read twice is the same task; a hold that moves screens is a new one, held since the same time. */
function heldAfter(before: BrowserTask["control"], by: string | undefined, now: number): NonNullable<BrowserTask["control"]> {
  if (before !== undefined && before.by === by) {
    return before;
  }
  return { since: before?.since ?? now, ...(by === undefined ? {} : { by }) };
}

function same(a: BrowserTask, b: BrowserTask): boolean {
  return (
    a.title === b.title &&
    a.state === b.state &&
    a.label === b.label &&
    a.site === b.site &&
    a.hostId === b.hostId &&
    a.place === b.place &&
    a.visits === b.visits &&
    a.labels === b.labels &&
    a.asks === b.asks &&
    a.control === b.control &&
    a.open === b.open &&
    a.thread === b.thread
  );
}

/**
 * Whether the task's open hand-over waits on a request only a full device's Vault answers (rule 915): where the person has no key to finish it,
 * a browser's web app says so and offers no way to take the browser for it.
 */
export function waitsOnVault(task: Pick<BrowserTask, "asks" | "ended"> | undefined): boolean {
  const last = task?.asks.at(-1);
  return task !== undefined && task.ended === undefined && last !== undefined && last.answer === undefined && last.vault === true;
}

/** The words a task's updates carry while it waits for a browser another task has (packages/loop `WAITING_FOR_BROWSER_LABEL`). */
const WAITING_FOR_BROWSER = /^waiting for the browser(?::[^\n]*)?$/i;

/** Whether a step's words are the wait for a browser: the step is the one a task in line is at, not one it has done. */
export function isBrowserWait(label: string): boolean {
  return WAITING_FOR_BROWSER.test(label.trim());
}

/** The words a task's updates carry while the tasks that go at once are all going and it waits for a place (packages/loop `WAITING_FOR_ROOM_LABEL`). */
const WAITING_FOR_ROOM = /^waiting for other tasks$/i;

/** Whether a step's words are the wait for a place among the tasks that go at once. */
export function isRoomWait(label: string): boolean {
  return WAITING_FOR_ROOM.test(label.trim());
}

/** What `waitingForBrowser` reads of a task: a browser task as this device saw it (`BrowserTask`), or a run as the run book holds it (features/things/runs.ts). */
export interface WaitFacts {
  /** The run, when the facts are a run's: lets a quiet Vault step (`quietWaitOf`) be told from a wait on the person. */
  readonly runId?: string | undefined;
  readonly state: "running" | "waiting";
  readonly label?: string | undefined;
  readonly open?: true | undefined;
  /** The person holds its browser: a task as the book holds it says it with `"person"`. */
  readonly control?: unknown;
  /** How it ended: a task that has is not waiting for anything. */
  readonly ended?: unknown;
}

/**
 * Whether the task waits for a browser another task has, as its own updates say: it has none to take over yet, and the person's take on it would
 * hold it before it began (your Sylo refuses that take; this device does not ask). The one test every screen reads this by: the Watch pane, the
 * detail, the row, the count in the header, so a task that only waits in line never reads as needing the person.
 */
export function waitingForBrowser(task: WaitFacts | undefined): boolean {
  return (
    task !== undefined &&
    task.ended === undefined &&
    task.state === "waiting" &&
    task.control === undefined &&
    task.open !== true &&
    task.label !== undefined &&
    isBrowserWait(task.label)
  );
}

/**
 * Whether the task waits for a place among the tasks that go at once (the person's own number, 10 unless they chose another): its own update says so, and it
 * waits for no one's hand, so it reads as in line, never as needing the person: a task of any kind, not only a browser's.
 */
export function waitingForRoom(task: WaitFacts | undefined): boolean {
  return (
    task !== undefined &&
    task.ended === undefined &&
    task.state === "waiting" &&
    task.control === undefined &&
    task.open !== true &&
    task.label !== undefined &&
    isRoomWait(task.label)
  );
}

/**
 * Whether the task is, right now, waiting on the person: it has not ended, it is in its wait, it is not in line for a browser or for a place among the tasks that go at once, and it is not a
 * browser opened for them that they are not holding (an offer: their own browser, open for them, which asks nothing of them, rule 505). The one
 * test "Needs you" reads by, in the header's line, the Chat badge, the presence, the tasks button and its sheet, so an offer, a task that is over
 * or one that is only in line never holds any of them.
 */
export function waitsOnPerson(task: WaitFacts | undefined): boolean {
  return (
    task !== undefined &&
    task.ended === undefined &&
    task.state === "waiting" &&
    !waitingForBrowser(task) &&
    !waitingForRoom(task) &&
    !(task.open === true && task.control === undefined) &&
    quietWaitOf(task) === undefined
  );
}

/**
 * What a hand-over that waits on the Vault says while it is quiet (features/chat/cards/browser/vault-step.ts: at Transcendence a device on the person's
 * computer signs in by itself, and the web asks nothing of them for 90 s), by run; `undefined` for any run that is not in one. Set once by the app
 * (features/chat/cards/browser/vault-bind.ts), so this file, which every screen's "Needs you" reads, holds no word of the Vault.
 */
let quietWait: (runId: string) => string | undefined = () => undefined;

/** Sets how a quiet Vault step is told (and clears it with no argument). */
export function setQuietWait(tell: ((runId: string) => string | undefined) | undefined): void {
  quietWait = tell ?? (() => undefined);
}

/** The quiet line of the run's Vault step, when the run is in one: a wait that is not a wait on the person. */
export function quietWaitOf(task: Pick<WaitFacts, "runId"> | undefined): string | undefined {
  return task?.runId === undefined ? undefined : quietWait(task.runId);
}

/**
 * Whether handing back from this device gives anything back (rule 341): this device's view holds the browser or asked for it. Another of the person's
 * devices driving is that device's to hand back: the hold keeps the `since` it began with as it moves between their devices, so a hand-back
 * recorded here would read as the hold's, and a Hand back once this device takes the browser over would give nothing.
 */
export function handsBack(task: BrowserTask | undefined, view: { readonly holdsControl: boolean; readonly wantsControl: boolean }, asked = false): boolean {
  // This view holds the browser or is waiting for it: handing back always goes out (a take still queued behind the task's own calls is withdrawn by it). No timestamp of
  // the task's record decides it: the record can lag a hand back that has not been answered, and a press that sends nothing leaves a queued take to be granted later.
  if (view.holdsControl || view.wantsControl) {
    return true;
  }
  // `asked`: the person pressed Hand back on a hold they have not driven from this view (the app restarted, or the view was left), which is theirs to give back
  return asked && task?.control !== undefined && (task.handedBack === undefined || task.handedBack.at < task.control.since);
}

/**
 * Whether this device writes "You handed it back" itself as it hands back: only a hold this view took, which your Sylo certainly accepts. A press on a
 * hold this view never took (`asked`) is accepted only when no view of the person drives the browser; the step is then your Sylo's own update, and
 * until it comes nothing here says the hold ended.
 */
export function recordsHandBack(view: { readonly holdsControl: boolean; readonly wantsControl: boolean }): boolean {
  return view.holdsControl || view.wantsControl;
}
