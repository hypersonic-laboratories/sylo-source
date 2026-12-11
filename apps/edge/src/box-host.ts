// The browser box as a host your Sylo starts (the browser-box spec): the WebSocket your Sylo opens to the broker through the box's port, with
// the start's secret, and its frames, which go to a second `Hosts` under the box's policy. The box's life (starting, parking and stopping it)
// is behind `BoxPort`; the box never appears in `hosts`.
import { CommandError } from "@sylo/cli/command";
import type { Browser, BrowserAnswer, BrowserCall, HostCallOptions } from "@sylo/cli/context";
import { THEIR_CHROME_LAB_HINT } from "@sylo/loop/chrome-gate";
import { BOX_HOSTS, Hosts, type HostsKv, type HostsPolicy, NO_RESULT, type Work } from "@sylo/loop/hosts";
import { BROWSER_SLOTS } from "@sylo/loop/runs";
import { BOX_MINOR, BOX_PONG_WIRE, type BoxPhase, encodeFromSylo, receiveBoxFrame } from "@sylo/protocol/box/frames";
import { BOX_PATH, BOX_STILL_MINOR, BOX_VIEW_LINE_MINOR, BOX_WINDOW_LINES_MINOR, boxHomeLineOps, RESULT_KEPT_MS, WINDOW_MINOR } from "@sylo/protocol/box/ops";
import { type Log, logEvent } from "./log.ts";

/** How long your Sylo waits for the box's `hello` once the upgrade answered. */
export const HELLO_TIMEOUT_MS = 10_000;
const CLOSE_POLICY = 1008;
const CLOSE_PROTOCOL = 1002;
/** The most calls the bridge remembers having sent to a worker that did not answer them (`#carried`), the oldest dropped past it. */
const MAX_CARRIED = 256;
/** After a connection that was open drops, your Sylo connects again this soon, so a call out gets its result (rule 19). */
const RECONNECT_MS = 500;
/**
 * The calls that go out while a sealed Sylo holds no keys: the box's health and the home's line, which carry nothing of the person's (the
 * browser-box spec, rules 56 and 171 to 180), so a park with no device online still backs the home up with the scope's public key.
 */
function keyless(op: string | undefined): boolean {
  return op === "health" || (op !== undefined && boxHomeLineOps.has(op));
}

/**
 * What the bridge needs of the box's life (`BoxLife`): the broker while a box runs, undefined otherwise. The bridge takes only the start the
 * endpoint is (the browser-box spec, rule 4) and its rule 7 upgrade, so the secret stays with the box's life. Starting the box is the browser
 * task's; a call while none runs reports the browser unreachable.
 */
export interface BoxPort {
  endpoint(): { readonly start: string; upgrade(path?: string): Promise<Response> } | undefined;
  /**
   * Called once when the way in was there but nothing answered on it (the upgrade failed, was refused, or no hello came): the far end may be a
   * connection that went stale without closing. It lets that one go and waits, for as long as `signal` allows, for a fresh one; the bridge then
   * looks at `endpoint` again. Absent, the failure stands.
   */
  refresh?(signal: AbortSignal): Promise<void>;
}

/**
 * Where a connect to the box stopped: no way in at all, an upgrade that threw, one that was not a 101, or a connection the box never said hello
 * on (or said it for another start). Logged on every failure, with the run it was for.
 */
export type LinkFailure = "no_box" | "unreachable" | "refused" | "no_hello";

/** Until the box's life is wired in: no box runs. */
export const NO_BOX_PORT: BoxPort = Object.freeze({ endpoint: () => undefined });

/** What `health` says of a start (rule 56), once your Sylo asked it on a new start's first connection (rule 58). */
export interface BrokerHealth {
  readonly start: string;
  readonly chrome: string;
  readonly sandbox: boolean;
  readonly logins: boolean;
}

export interface BoxBridgeOptions {
  readonly port: BoxPort;
  /** The object's storage, where the box's `Hosts` keeps its content-free records under its own prefix. */
  readonly kv: HostsKv;
  /** What the box's `Hosts` keeps its records under: a second bridge, for the person's own browser, takes a prefix of its own. */
  readonly policy?: HostsPolicy;
  /** Whether calls may go out: a sealed Sylo's only while it holds keys. */
  keysHeld(): boolean;
  /** A box said hello: what it speaks is known now, and with it how many browser tasks it takes at once. None when absent. */
  linked?(minor: number): void;
  /** The error a failed connect becomes for the task's model; `browser_unreachable` when absent. The person's own Chrome says which computer did not answer. */
  readonly unreachable?: (failure: LinkFailure | "dropped" | "restarted") => CommandError;
  /** How long to wait for the box's hello once the upgrade answered; `HELLO_TIMEOUT_MS` when absent. */
  readonly helloMs?: number;
  /** The minor from which this box takes the policy's lines beside each other: `BOX_VIEW_LINE_MINOR` (the cloud box) when absent; the person's own Chrome sets its own. */
  readonly viewLineMinor?: number;
  readonly log?: Log;
}

interface Connection {
  readonly start: string;
  readonly socket: WebSocket;
  phase: BoxPhase;
  /** The minor the box and your Sylo speak on this connection, once the box said hello (rule 15). */
  minor?: number;
  /** Your Sylo closed it itself, so it doesn't connect again on its own. */
  dropped: boolean;
}

/** The person's box as their Durable Object holds it: one connection at a time to the broker, and the calls a browser task sends it. */
export class BoxBridge {
  readonly hosts: Hosts;
  readonly #port: BoxPort;
  readonly #keysHeld: () => boolean;
  readonly #linked: (minor: number) => void;
  readonly #unreachable: (failure: LinkFailure | "dropped" | "restarted") => CommandError;
  readonly #custom: boolean;
  readonly #helloMs: number;
  readonly #log: Log;
  #connection: Connection | undefined;
  readonly #viewLineMinor: number;
  /** The minor of the last box that said hello, kept across a reconnect so a dropped connection doesn't change what the box is known to speak. */
  #lastMinor: number | undefined;
  #connecting: Promise<Connection | LinkFailure> | undefined;
  /** How many calls are out or waiting now, of any work. */
  #calls = 0;
  /**
   * The calls (by their key) that went out to a worker and had no answer by the time they ended, with the worker's `start` and when: a call that may have run is
   * asked again only of the worker it went to, which answers a repeated id from the answer it kept. Another worker (the browser exited, or the extension
   * reloaded or updated) knows nothing of the id and would act a second time, so the call is not sent to it. Only the person's own Chrome keeps it.
   */
  readonly #carried = new Map<string, { readonly start: string; readonly at: number }>();
  #health: BrokerHealth | undefined;

  constructor(options: BoxBridgeOptions) {
    this.#port = options.port;
    this.#keysHeld = () => options.keysHeld();
    this.#linked = (minor) => options.linked?.(minor);
    this.#unreachable = options.unreachable ?? (() => unreachable());
    this.#custom = options.unreachable !== undefined;
    this.#helloMs = options.helloMs ?? HELLO_TIMEOUT_MS;
    this.#viewLineMinor = options.viewLineMinor ?? BOX_VIEW_LINE_MINOR;
    this.#log = options.log ?? logEvent;
    this.hosts = new Hosts(
      {
        kv: options.kv,
        now: () => Date.now(),
        sha256: async (bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
        randomBytes: (count) => crypto.getRandomValues(new Uint8Array(count)),
        send: (hostId, text) => this.#send(hostId, text),
        close: (hostId, code) => this.#close(hostId, code),
        remember: () => undefined,
        // The box is never one of the person's hosts: nothing a client lists changes.
        changed: () => undefined,
        connected: () => undefined,
        keysHeld: (op) => this.#keysHeld() || keyless(op),
        log: (event, fields) => this.#log(event === "host.call" ? "box.call" : "box.link", fields),
      },
      [],
      options.policy ?? BOX_HOSTS,
    );
  }

  /** The box's calls as one browser task, or your Sylo's own work, makes them: each connects first when no connection is open. */
  browser(work: Work): Pick<Browser, "call"> {
    return { call: (request, options) => this.#call(work, request, options) };
  }

  /** Whether calls may go out now: a sealed Sylo's only while it holds keys, so work that needs the box can tell before it asks. */
  keysHeld(): boolean {
    return this.#keysHeld();
  }

  /** Whether a box is connected and has said hello: asking never starts one, and a still is not asked for otherwise. */
  get connected(): boolean {
    return this.#connection?.phase === "open";
  }

  /** Whether no call is out or waiting: a still waits for a turn when a task's call is. */
  get idle(): boolean {
    return this.#calls === 0;
  }

  /** The minor of the connection the box said hello on, or none while no box is connected: windows (rule 120) need 7 or later. */
  get minor(): number | undefined {
    return this.#connection?.minor ?? this.#lastMinor;
  }

  /**
   * How many browser tasks the box takes at once (the commands spec, rule 82): two, each in a window of its own, when it speaks windows. Before
   * any box said hello, the box this deployment starts is the one built with it, which speaks `BOX_MINOR`.
   */
  get slots(): number {
    return (this.minor ?? BOX_MINOR) >= WINDOW_MINOR ? BROWSER_SLOTS : 1;
  }

  /** What `health` said of the start the bridge last connected to; undefined before it asked. */
  get health(): BrokerHealth | undefined {
    return this.#health;
  }

  /**
   * Connects to the box that runs and asks `health` of a new start (rule 58): what it said, or undefined when it didn't answer. Rejects with
   * `browser_unreachable` when no box can be reached.
   */
  async ready(signal: AbortSignal): Promise<BrokerHealth | undefined> {
    const connection = await this.#ready(signal, undefined);
    if (this.#health?.start !== connection.start) {
      await this.#askHealth(connection.start, signal);
    }
    return this.#health?.start === connection.start ? this.#health : undefined;
  }

  /**
   * The browser the bridge serves was admitted again: a call that is out or waiting, which the last connection dropped under, has a connection to be
   * sent again on (by its id), so one is made now and not when the next call asks for one. Nothing is made with no call out or waiting.
   */
  resume(): void {
    if (this.#connection === undefined && this.#calls > 0) {
      this.#ready(AbortSignal.timeout(HELLO_TIMEOUT_MS * 2), undefined).catch(() => undefined);
    }
  }

  /** A task ended: its count of calls goes. */
  ended(workId: string): void {
    this.hosts.ended(workId);
  }

  async #call(work: Work, request: BrowserCall, options: HostCallOptions): Promise<BrowserAnswer> {
    this.#calls += 1;
    try {
      return await this.#callBox(work, request, options);
    } finally {
      this.#calls -= 1;
    }
  }

  async #callBox(work: Work, request: BrowserCall, options: HostCallOptions): Promise<BrowserAnswer> {
    options.signal.throwIfAborted();
    const connection = await this.#ready(options.signal, work.id);
    if (this.#health?.start !== connection.start) {
      await this.#askHealth(connection.start, options.signal);
    }
    const key = this.#custom ? options.key : undefined;
    if (key !== undefined && this.#carriedElsewhere(key, connection.start)) {
      this.#log("box.link", { result: "failed", why: "restarted", run: work.id });
      throw this.#unreachable("restarted");
    }
    try {
      const answer = answerOf(
        await this.hosts.call(
          work,
          request,
          key === undefined
            ? options
            : {
                ...options,
                sent: () => {
                  options.sent?.();
                  this.#carry(key, connection.start);
                },
              },
        ),
      );
      if (key !== undefined && answer.outcome !== "lost") {
        this.#carried.delete(key);
      }
      return answer;
    } catch (error) {
      // A connection that dropped between the connect and the call is the same Chrome not answering, in the same words.
      if (this.#custom && error instanceof CommandError && error.error.code === "browser_unreachable") {
        this.#log("box.link", { result: "failed", why: "dropped", run: work.id });
        throw this.#unreachable("dropped");
      }
      throw error;
    }
  }

  /** Whether the call went out to a worker other than `start` and was not answered: it is not sent to this one. Calls kept past the time an answer is kept are forgotten. */
  #carriedElsewhere(key: string, start: string): boolean {
    const carried = this.#carried.get(key);
    if (carried === undefined) {
      return false;
    }
    if (Date.now() - carried.at >= RESULT_KEPT_MS) {
      this.#carried.delete(key);
      return false;
    }
    return carried.start !== start;
  }

  #carry(key: string, start: string): void {
    this.#carried.delete(key);
    this.#carried.set(key, { start, at: Date.now() });
    for (const oldest of this.#carried.keys()) {
      if (this.#carried.size <= MAX_CARRIED) {
        break;
      }
      this.#carried.delete(oldest);
    }
  }

  // Rule 58: health once a connection to a new start is open, as your Sylo's own call, which no task's count holds.
  async #askHealth(start: string, signal: AbortSignal): Promise<void> {
    const work: Work = { id: `box-health-${start}`, origin: "task", sliceEndsAt: () => undefined, asking: () => undefined };
    try {
      const answer = await this.hosts.call(work, { op: "health", args: {} }, { signal });
      const said = answer.outcome === "done" ? (JSON.parse(answer.text) as Record<string, unknown>) : undefined;
      if (said !== undefined) {
        this.#health = { start, chrome: String(said.chrome), sandbox: said.sandbox === true, logins: said.logins === true };
      }
    } finally {
      this.hosts.ended(work.id);
    }
  }

  async #ready(signal: AbortSignal, workId: string | undefined): Promise<Connection> {
    const open = this.#connection;
    // A connection to a start the box's life no longer has is to a box that stopped, whose close may not have come yet.
    if (open !== undefined && open.start !== this.#port.endpoint()?.start) {
      this.#drop(open, 1000);
    } else if (open !== undefined && open.phase === "open") {
      return open;
    }
    let connected = await this.#connectOnce(signal, workId);
    if (typeof connected === "string" && connected !== "no_box" && this.#port.refresh !== undefined) {
      // A way in that answers nothing may be a connection that went stale without closing: it is let go of, and a fresh one is waited for, once.
      this.#log("box.link", { result: "refresh", after: connected, ...(workId === undefined ? {} : { run: workId }) });
      await this.#port.refresh(signal).catch(() => undefined);
      signal.throwIfAborted();
      connected = await this.#connectOnce(signal, workId);
    }
    if (typeof connected === "string") {
      this.#log("box.link", { result: "failed", why: connected, ...(workId === undefined ? {} : { run: workId }) });
      throw this.#unreachable(connected);
    }
    return connected;
  }

  async #connectOnce(signal: AbortSignal, workId: string | undefined): Promise<Connection | LinkFailure> {
    const open = this.#connection;
    if (open !== undefined && open.phase === "open") {
      return open;
    }
    this.#connecting ??= this.#connect(signal, workId).finally(() => {
      this.#connecting = undefined;
    });
    return await this.#connecting;
  }

  // Rule 7's upgrade of /sylo, then open once the box's hello names the start the endpoint is (rule 13).
  async #connect(signal: AbortSignal, workId: string | undefined): Promise<Connection | LinkFailure> {
    signal.throwIfAborted();
    const run = workId === undefined ? {} : { run: workId };
    const reach = this.#port.endpoint();
    if (reach === undefined) {
      this.#log("box.link", { result: "no_box", ...run });
      return "no_box";
    }
    let response: Response;
    try {
      response = await reach.upgrade(BOX_PATH);
    } catch {
      this.#log("box.link", { result: "unreachable", ...run });
      return "unreachable";
    }
    const socket = response.webSocket;
    if (response.status !== 101 || socket === null) {
      this.#log("box.link", { result: "refused", status: response.status, ...run });
      return "refused";
    }
    socket.accept();
    const connection: Connection = { start: reach.start, socket, phase: "hello", dropped: false };
    this.#connection = connection;
    const opened = Promise.withResolvers<boolean>();
    const timer = setTimeout(() => opened.resolve(false), this.#helloMs);
    socket.addEventListener("message", (event) => {
      if (this.#receive(connection, event.data)) {
        opened.resolve(true);
      } else if (connection.dropped) {
        opened.resolve(false);
      }
    });
    socket.addEventListener("close", () => {
      opened.resolve(false);
      const wasOpen = connection.phase === "open";
      this.#closed(connection);
      if (wasOpen && !connection.dropped) {
        this.#reconnect();
      }
    });
    const ok = await opened.promise;
    clearTimeout(timer);
    if (!ok) {
      this.#log("box.link", { result: "no_hello", ...run });
      this.#drop(connection, CLOSE_POLICY);
      return "no_hello";
    }
    return connection;
  }

  /** Takes a frame from the box; true when it opened the connection. */
  #receive(connection: Connection, data: string | ArrayBuffer): boolean {
    const received = receiveBoxFrame("sylo", connection.phase, data);
    if (!received.ok) {
      this.#log("box.frame", { result: "refused", code: received.code });
      if (received.close) {
        this.#drop(connection, CLOSE_PROTOCOL);
      }
      return false;
    }
    const { frame } = received;
    switch (frame.type) {
      case "hello":
        return this.#hello(connection, frame.start, frame.minor, frame.ops);
      case "host_result":
        this.hosts.result(connection.start, frame);
        return false;
      case "ping":
        connection.socket.send(BOX_PONG_WIRE);
        return false;
      case "pong":
        return false;
    }
  }

  // A box of another start isn't the one your Sylo connected to: it closes with 1008 (rule 13). Otherwise welcome, and the box is online.
  #hello(connection: Connection, start: string, minor: number, ops: readonly string[]): boolean {
    if (start !== connection.start) {
      this.#log("box.link", { result: "refused", reason: "start" });
      this.#drop(connection, CLOSE_POLICY);
      return false;
    }
    connection.minor = Math.min(minor, BOX_MINOR);
    this.#lastMinor = connection.minor;
    connection.socket.send(encodeFromSylo({ type: "welcome", minor: connection.minor }));
    connection.phase = "open";
    this.hosts.connected(connection.start, {
      state: "ready",
      ops,
      label: "browser",
      lines: connection.minor >= this.#viewLineMinor,
      stillLine: connection.minor >= BOX_STILL_MINOR,
      windowLines: connection.minor >= BOX_WINDOW_LINES_MINOR,
    });
    this.#linked(connection.minor);
    return true;
  }

  #closed(connection: Connection): void {
    if (this.#connection === connection) {
      this.#connection = undefined;
      this.hosts.closed(connection.start);
    }
  }

  // A call out as the connection dropped waits for its result, which the box sends again once your Sylo is back and has welcomed it.
  #reconnect(): void {
    setTimeout(() => {
      if (this.#connection === undefined) {
        this.#ready(AbortSignal.timeout(HELLO_TIMEOUT_MS * 2), undefined).catch(() => undefined);
      }
    }, RECONNECT_MS);
  }

  #drop(connection: Connection, code: number): void {
    connection.dropped = true;
    try {
      connection.socket.close(code);
    } catch {
      // Already closed.
    }
    this.#closed(connection);
  }

  #send(hostId: string, text: string): boolean {
    const connection = this.#connection;
    if (connection === undefined || connection.start !== hostId || connection.phase !== "open") {
      return false;
    }
    try {
      connection.socket.send(text);
      return true;
    } catch {
      return false;
    }
  }

  #close(hostId: string, code: number): void {
    const connection = this.#connection;
    if (connection !== undefined && connection.start === hostId) {
      this.#drop(connection, code);
    }
  }
}

function answerOf(answer: Awaited<ReturnType<Hosts["call"]>>): BrowserAnswer {
  if (answer.outcome === "done") {
    return { outcome: "done", text: answer.text };
  }
  if (answer.code === NO_RESULT) {
    return { outcome: "lost" };
  }
  return { outcome: answer.outcome, code: answer.code, ...(answer.detail === undefined ? {} : { detail: answer.detail }) };
}

function unreachable(): CommandError {
  return new CommandError({
    code: "browser_unreachable",
    message: "The browser couldn't be reached, so nothing more was done.",
    hint: "Try once more; if it fails again, tell them.",
  });
}

/** How their Chrome is named in words: by the computer the person gave it when it has a name of its own. */
export function chromeSubject(computer: string | undefined): string {
  const given = computer === undefined ? "" : computer.replace(/\s+/gu, " ").trim();
  // The default name says nothing about which computer.
  return given === "" || given === "Chrome" ? "Their Chrome" : `Chrome on ${given}`;
}

/**
 * The words for a person's own Chrome that did not answer (as opposed to the cloud's box being down, `browser_unreachable`): the model tells the
 * person which computer, and neither asks them to open Chrome nor to ask again later. `computer` is the name the person gave it, when they did.
 */
export function chromeUnreachable(computer: string | undefined, sent = false): ChromeUnreachable {
  const subject = chromeSubject(computer);
  return new ChromeUnreachable(
    {
      code: "chrome_unreachable",
      message: `${subject} didn't answer, so nothing more was done.`,
      hint: "It was tried again and still didn't answer. Tell them so in one line. Don't ask them to open Chrome or to ask again later.",
    },
    sent,
  );
}

/** The words for a task whose person's Chrome has been gone past the grace: its state, and what the task may do about it. */
export function chromeNotConnected(computer: string | undefined): ChromeUnreachable {
  return new ChromeUnreachable(
    { code: "chrome_unreachable", message: `${chromeSubject(computer)} is not connected, so nothing more was done.`, hint: THEIR_CHROME_LAB_HINT },
    false,
  );
}

/**
 * A person's Chrome that did not answer. `sent` is whether the command may have reached it before the link went: such a command is never run a second time.
 * `ended` is that the session the command was part of is over (the Chrome exited and came back as another worker): it is not asked again.
 */
export class ChromeUnreachable extends CommandError {
  readonly sent: boolean;
  readonly ended: boolean;

  constructor(error: ConstructorParameters<typeof CommandError>[0], sent: boolean, ended = false) {
    super(error);
    this.name = "ChromeUnreachable";
    this.sent = sent;
    this.ended = ended;
  }
}

/**
 * What a command that changes a page is told when it waited longer than its own time for a Chrome that was away: the page it was decided on may not be the
 * page there now, so it is not sent, or not sent again. `sent` says it may have gone out before the link went. It is never asked again.
 */
export function chromeAwayTooLong(computer: string | undefined, sent: boolean): ChromeUnreachable {
  return new ChromeUnreachable(
    {
      code: "chrome_unreachable",
      message: `${chromeSubject(computer)} was away while this waited, so ${sent ? "it may not have finished" : "it was not done"}.`,
      hint: "Look at the page again before you do it again: it may not be as it was. Don't repeat a press that matters until you have looked.",
    },
    true,
    true,
  );
}

/**
 * What a command is told when the Chrome it went to exited and came back as another worker (the extension restarted, or the browser did): the windows Sylo
 * had there are gone, and the command may not have finished. It is never asked again, whether it went out or not.
 */
export function chromeRestarted(computer: string | undefined): ChromeUnreachable {
  const subject = chromeSubject(computer);
  return new ChromeUnreachable(
    {
      code: "chrome_unreachable",
      message: `${subject} restarted while this was being done, so the windows Sylo had there are gone and it may not have finished.`,
      hint: "Look at the page again before you do it again, and open it again in their Chrome if you still need it. Don't repeat a press that matters until you have looked.",
    },
    true,
    true,
  );
}
