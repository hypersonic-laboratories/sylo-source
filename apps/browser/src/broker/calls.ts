// The broker's side of the browser-box spec's frames and calls: hello and welcome (rule 13), one connection at a time (rule 8), calls one at a
// time in the order they arrive in each of four lines, the task's, the views' (rule 17), the computer's (rule 160) and the home's (rule 172),
// results kept by `callId` and sent again after a reconnect (rules 18 and 19), budgets (rule 20) and cancels (rule 21). What each op does is
// `BoxOps`'s; this part decides nothing about a page.
import { BOX_MINOR, BOX_PONG_WIRE, type BoxPhase, type BoxResultFrame, encodeFromBox, receiveBoxFrame } from "@sylo/protocol/box/frames";
import { BOX_WINDOW_LINES_MINOR, type BoxCode, boxLineFor, boxWindowLine, checkBoxArgs, RESULT_KEPT_MS } from "@sylo/protocol/box/ops";

/** The broker's name and version, as `hello.broker` gives it for logs. */
export const BROKER_NAME = "sylo-box/0.1.0";

/** A call as an op carries it out. */
export interface RunningCall {
  readonly callId: string;
  readonly op: string;
  readonly args: Readonly<Record<string, unknown>>;
  /** When its budget ends, on the broker's clock (rule 20). */
  readonly deadline: number;
  /** Aborted by `host_cancel`: an op checks it before each commit point (rule 21). */
  readonly cancelled: AbortSignal;
  /** The connection that sent it, for what the box keeps until that connection ends (rule 3). */
  readonly connection: number;
  /** The minor that connection speaks, from its `welcome` (rule 13): what a result may hold. */
  readonly minor: number;
  /** The broker's log, for an op that has a content-free fact to add to it (rule 61). */
  readonly log?: BrokerLog;
}

/** What carries out the ops: Chrome, neko and the logins in the box, or a fake in tests. */
export interface BoxOps {
  /** The ops it runs, which `hello` lists. */
  readonly ops: readonly string[];
  /** Carries out a call whose arguments passed and whose budget wasn't spent; its text, or a `CallEnded` for any other answer. */
  run(call: RunningCall): Promise<string>;
  /** A connection of your Sylo's ended. */
  connectionEnded?(connection: number): void;
  /**
   * Whether a call of the views' line and one of the task's may run at once (rule 17), asked of a view call about to start beside a task call
   * that runs (`starting` "view"), and of a task call about to start beside a view call that runs ("task"). Without it they never do.
   */
  overlaps?(view: RunningCall, task: RunningCall, starting: "view" | "task"): boolean;
  /** Whether a view call that came later makes one waiting before it moot, so the waiting one ends `cancelled` rather than hold it up. */
  overtakes?(later: RunningCall, waiting: RunningCall): boolean;
  /** Whether a view call that came later may start before one still waiting (they touch nothing in common), so the waiting one does not hold it up. */
  passes?(later: RunningCall, waiting: RunningCall): boolean;
}

/** How a call ended other than `done`: refused before anything happened, failed once it started, or cancelled (rules 21 and 62). */
export class CallEnded extends Error {
  readonly outcome: "refused" | "failed" | "cancelled";
  readonly code: BoxCode | undefined;
  readonly detail: string | undefined;

  constructor(outcome: "refused" | "failed" | "cancelled", code?: BoxCode, detail?: string) {
    super(outcome === "cancelled" ? "cancelled" : `${outcome}: ${code ?? ""}`);
    this.name = "CallEnded";
    this.outcome = outcome;
    this.code = code;
    this.detail = detail;
  }
}

export const refused = (code: BoxCode, detail?: string): CallEnded => new CallEnded("refused", code, detail);
export const failed = (code: BoxCode, detail?: string): CallEnded => new CallEnded("failed", code, detail);
export const cancelled = (): CallEnded => new CallEnded("cancelled");

/** One of your Sylo's connections as this part sees it: a socket it writes to and closes. */
export interface CallsSocket {
  send(text: string): void;
  close(code: number): void;
}

export type BrokerLogEvent = "box.connection" | "box.frame" | "box.call" | "box.chrome" | "box.relay" | "box.home" | "box.observe";
/** Content-free: frame types, ops, codes, sizes and durations (rule 61). */
export type BrokerLog = (event: BrokerLogEvent, fields: Readonly<Record<string, string | number | boolean>>) => void;

interface Kept {
  readonly text: string;
  readonly at: number;
  /** The connection it was last sent on; undefined when it couldn't be sent. */
  sentOn: number | undefined;
}

interface Queued extends RunningCall {
  readonly receivedAt: number;
  readonly abort: AbortController;
}

interface Connection {
  readonly id: number;
  readonly socket: CallsSocket;
  phase: BoxPhase;
  /** The minor its `welcome` named; 0 until then. */
  minor: number;
}

export interface CallsOptions {
  readonly start: string;
  readonly ops: BoxOps;
  readonly log: BrokerLog;
  readonly now?: () => number;
}

const CLOSE_NORMAL = 1000;
const CLOSE_PROTOCOL = 1002;
/** How long past its budget an op that hasn't ended is waited for before the call is answered `budget`. */
const LATE_GRACE_MS = 250;

/** Your Sylo's connections and calls, for one start. */
export class Calls {
  readonly #start: string;
  readonly #ops: BoxOps;
  readonly #log: BrokerLog;
  readonly #now: () => number;
  readonly #kept = new Map<string, Kept>();
  /** Every call waiting, of every line, in the order it arrived. */
  readonly #queue: Queued[] = [];
  /**
   * The task's calls that run, by line (rule 17): one for each window from minor 28 (`window:<name>`, and `window:new` for the call that opens a window), and
   * the single call that runs alone under the empty name. A call that runs alone starts only when none runs, and none starts beside it.
   */
  readonly #running = new Map<string, Queued>();
  /** The views' (rule 17), the computer's (rule 160) and the home's (rule 172) call that runs. */
  #runningView: Queued | undefined;
  #runningComputer: Queued | undefined;
  #runningHome: Queued | undefined;
  #current: Connection | undefined;
  #nextConnection = 1;

  constructor(options: CallsOptions) {
    this.#start = options.start;
    this.#ops = options.ops;
    this.#log = options.log;
    this.#now = options.now ?? Date.now;
  }

  /** A connection passed the upgrade (rule 7): it replaces any older one (rule 8), and the box sends `hello` (rule 13). Returns its id. */
  opened(socket: CallsSocket): number {
    const older = this.#current;
    const connection: Connection = { id: this.#nextConnection++, socket, phase: "hello", minor: 0 };
    this.#current = connection;
    if (older !== undefined) {
      older.socket.close(CLOSE_NORMAL);
      this.#ended(older.id);
    }
    socket.send(encodeFromBox({ type: "hello", minor: BOX_MINOR, start: this.#start, broker: BROKER_NAME, ops: [...this.#ops.ops] }));
    this.#log("box.connection", { result: "opened", replaced: older !== undefined });
    return connection.id;
  }

  /** A connection closed: what it couldn't deliver waits for the next one's `welcome`. */
  closed(id: number, code: number): void {
    if (this.#current?.id === id) {
      this.#current = undefined;
      this.#log("box.connection", { result: "closed", code });
      this.#ended(id);
    }
  }

  /** A message on connection `id`. */
  receive(id: number, message: string | Uint8Array): void {
    const connection = this.#current;
    if (connection?.id !== id) {
      return;
    }
    const received = receiveBoxFrame("box", connection.phase, message);
    if (!received.ok) {
      this.#log("box.frame", { result: "refused", code: received.code, bytes: typeof message === "string" ? message.length : message.byteLength });
      if (received.close) {
        connection.socket.close(CLOSE_PROTOCOL);
        this.closed(connection.id, CLOSE_PROTOCOL);
      }
      return;
    }
    connection.phase = received.phase;
    const { frame } = received;
    switch (frame.type) {
      case "welcome":
        connection.minor = frame.minor;
        this.#resendKept(connection);
        return;
      case "ping":
        connection.socket.send(BOX_PONG_WIRE);
        return;
      case "pong":
        return;
      case "host_call":
        this.#call(connection, frame.callId, frame.op, frame.args, frame.budgetMs);
        return;
      case "host_cancel":
        this.#cancel(frame.callId);
        return;
    }
  }

  /** Whether a call runs or waits: what keeps the box from parking under one. */
  get busy(): boolean {
    return this.#lines().some((each) => each !== undefined) || this.#queue.length > 0;
  }

  #ended(id: number): void {
    this.#ops.connectionEnded?.(id);
  }

  /** The call each line runs now, if any. */
  #lines(): (Queued | undefined)[] {
    return [...this.#running.values(), this.#runningView, this.#runningComputer, this.#runningHome];
  }

  // A call already answered gets that answer again, and one running or waiting gets its own when it ends: no call runs twice (rule 18).
  #call(connection: Connection, callId: string, op: string, args: Readonly<Record<string, unknown>>, budgetMs: number): void {
    this.#forget();
    const kept = this.#kept.get(callId);
    if (kept !== undefined) {
      this.#deliver(callId, kept);
      return;
    }
    if (this.#lines().some((each) => each?.callId === callId) || this.#queue.some((each) => each.callId === callId)) {
      return;
    }
    const now = this.#now();
    if (!this.#ops.ops.includes(op)) {
      this.#answer(callId, op, now, refused("unsupported"));
      return;
    }
    const checked = checkBoxArgs(op, args, connection.minor);
    if (!checked.ok) {
      this.#answer(callId, op, now, refused(checked.code));
      return;
    }
    const abort = new AbortController();
    this.#queue.push({
      callId,
      op,
      args,
      deadline: now + budgetMs,
      cancelled: abort.signal,
      connection: connection.id,
      minor: connection.minor,
      log: this.#log,
      receivedAt: now,
      abort,
    });
    this.#next();
  }

  // A call waiting hasn't reached a commit point, so it stops at once; one running stops at its next (rule 21). Any other does nothing.
  #cancel(callId: string): void {
    const waiting = this.#queue.findIndex((each) => each.callId === callId);
    if (waiting !== -1) {
      const [call] = this.#queue.splice(waiting, 1);
      if (call !== undefined) {
        this.#answer(call.callId, call.op, call.receivedAt, cancelled());
      }
      this.#next();
      return;
    }
    for (const running of this.#lines()) {
      if (running?.callId === callId) {
        running.abort.abort();
      }
    }
  }

  // The views' line goes first, so a view call that waited for a task's call starts before the task's next one can (rule 17).
  #next(): void {
    this.#nextView();
    this.#nextTask();
    this.#nextComputer();
    this.#nextHome();
  }

  #nextView(): void {
    if (this.#runningView !== undefined) {
      return;
    }
    const views = this.#queue.filter((each) => boxLineFor(each.op, each.minor) === "views");
    const waiting: Queued[] = [];
    for (const call of views) {
      // Past a call still waiting only a call that touches nothing of it (a window view's, of another window) may start.
      if (waiting.some((earlier) => this.#ops.passes?.(call, earlier) !== true)) {
        return;
      }
      // A view call starts beside the task's calls only when it may beside every one of them that runs.
      if ([...this.#running.values()].every((task) => this.#overlap(call, task, "view"))) {
        this.#queue.splice(this.#queue.indexOf(call), 1);
        this.#runningView = call;
        void this.#run(call).finally(() => {
          this.#runningView = undefined;
          this.#next();
        });
        return;
      }
      // A take-back behind a hand-over that can't start yet doesn't wait for it: the hand-over ends as one withdrawn would (rule 17).
      if (waiting.length === 0 && views.slice(1).some((later) => this.#ops.overtakes?.(later, call) === true)) {
        this.#queue.splice(this.#queue.indexOf(call), 1);
        this.#answer(call.callId, call.op, call.receivedAt, cancelled());
        this.#nextView();
        return;
      }
      waiting.push(call);
    }
  }

  // The task's calls: from minor 28 one line for each window, so calls of different windows run at once and a window's own calls one at a time, in the order
  // they arrived. A call that runs alone waits for every call that runs and for none to start before it, so it is not passed by the calls after it.
  #nextTask(): void {
    const view = this.#runningView;
    const blocked = new Set<string>();
    for (const call of this.#queue.filter((each) => boxLineFor(each.op, each.minor) === undefined)) {
      const line = this.#taskLine(call);
      const alone = line === "";
      const waits =
        blocked.has(line) ||
        blocked.has("") ||
        this.#running.has(line) ||
        this.#running.has("") ||
        (alone && this.#running.size > 0) ||
        (view !== undefined && !this.#overlap(view, call, "task"));
      if (waits) {
        // Nothing of this line starts before it, and nothing at all before a call that runs alone.
        blocked.add(line);
        continue;
      }
      this.#queue.splice(this.#queue.indexOf(call), 1);
      this.#running.set(line, call);
      void this.#run(call).finally(() => {
        this.#running.delete(line);
        this.#next();
      });
      if (alone) {
        return;
      }
    }
  }

  // The line a task's call goes in: its window's from minor 28, and the empty name (alone) for a call that works in more than one window, or on an older connection.
  #taskLine(call: Queued): string {
    return call.minor >= BOX_WINDOW_LINES_MINOR ? (boxWindowLine(call.op, call.args) ?? "") : "";
  }

  // The computer's line waits for no call of the others, nor they for it: a run touches no window, tab, view or hand (rule 160).
  #nextComputer(): void {
    const call = this.#queue.find((each) => boxLineFor(each.op, each.minor) === "computer");
    if (this.#runningComputer !== undefined || call === undefined) {
      return;
    }
    this.#queue.splice(this.#queue.indexOf(call), 1);
    this.#runningComputer = call;
    void this.#run(call).finally(() => {
      this.#runningComputer = undefined;
      this.#next();
    });
  }

  // The home's line waits for no call of the others, nor they for it: each of its calls answers as it begins, and its work goes on in the box.
  #nextHome(): void {
    const call = this.#queue.find((each) => boxLineFor(each.op, each.minor) === "home");
    if (this.#runningHome !== undefined || call === undefined) {
      return;
    }
    this.#queue.splice(this.#queue.indexOf(call), 1);
    this.#runningHome = call;
    void this.#run(call).finally(() => {
      this.#runningHome = undefined;
      this.#next();
    });
  }

  #overlap(view: RunningCall, task: RunningCall, starting: "view" | "task"): boolean {
    return this.#ops.overlaps?.(view, task, starting) ?? false;
  }

  async #run(call: Queued): Promise<void> {
    // The box never starts a call past its budget (rule 20): its wait in line counts.
    if (this.#now() >= call.deadline) {
      this.#answer(call.callId, call.op, call.receivedAt, refused("budget"));
      return;
    }
    const settled = this.#ops.run(call).catch((error: unknown) => (error instanceof CallEnded ? error : failed("failed")));
    // An op stops at its next commit point once its budget runs out; one stuck past that is answered `budget` anyway, and the next call of its
    // line still waits for it to end, so two of one line never run at once.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), Math.max(0, call.deadline - this.#now()) + LATE_GRACE_MS);
    });
    const first = await Promise.race([settled, late]);
    clearTimeout(timer);
    if (first === "late") {
      call.abort.abort();
      this.#answer(call.callId, call.op, call.receivedAt, failed("budget"));
      await settled;
      return;
    }
    this.#answer(call.callId, call.op, call.receivedAt, first);
  }

  #answer(callId: string, op: string, receivedAt: number, outcome: string | CallEnded): void {
    const frame = resultFrame(callId, outcome);
    let text: string;
    try {
      text = encodeFromBox(frame);
    } catch {
      text = encodeFromBox({ type: "host_result", callId, outcome: "failed", code: "failed" });
    }
    const kept: Kept = { text, at: this.#now(), sentOn: undefined };
    this.#kept.set(callId, kept);
    this.#log("box.call", {
      op,
      outcome: frame.outcome,
      ...(frame.code === undefined ? {} : { code: frame.code }),
      ...(frame.text === undefined ? {} : { chars: [...frame.text].length }),
      duration_ms: kept.at - receivedAt,
    });
    this.#deliver(callId, kept);
  }

  /** Sends a result on the open connection, if there is one past its `welcome`. */
  #deliver(_callId: string, kept: Kept): void {
    const connection = this.#current;
    if (connection === undefined || connection.phase !== "open") {
      return;
    }
    connection.socket.send(kept.text);
    kept.sentOn = connection.id;
  }

  // Every result kept that wasn't sent on this connection, in the order they were answered (rule 19): your Sylo takes the first for each call.
  #resendKept(connection: Connection): void {
    this.#forget();
    for (const kept of [...this.#kept.values()].filter((each) => each.sentOn !== connection.id).sort((a, b) => a.at - b.at)) {
      connection.socket.send(kept.text);
      kept.sentOn = connection.id;
    }
  }

  #forget(): void {
    const now = this.#now();
    for (const [callId, kept] of this.#kept) {
      if (now - kept.at >= RESULT_KEPT_MS) {
        this.#kept.delete(callId);
      }
    }
  }
}

function resultFrame(callId: string, outcome: string | CallEnded): BoxResultFrame {
  if (typeof outcome === "string") {
    return { type: "host_result", callId, outcome: "done", text: outcome };
  }
  if (outcome.outcome === "cancelled" || outcome.code === undefined) {
    return { type: "host_result", callId, outcome: "cancelled" };
  }
  return { type: "host_result", callId, outcome: outcome.outcome, code: outcome.code, ...(outcome.detail === undefined ? {} : { detail: outcome.detail }) };
}
