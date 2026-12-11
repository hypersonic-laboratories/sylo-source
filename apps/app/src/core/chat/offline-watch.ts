// Notices a chat that stays without your Sylo while the network is there: the app in front, the connection trying again and again, and the
// edge's health check answering. That is your Sylo not answering (stuck, or refusing every attempt), which no retry on this phone mends, so it
// is said where someone can act on it: once per stall, in the app's log with how long and how many attempts, and as an error event to our
// GlitchTip with what the connection was doing, and nothing the person wrote. Its end goes in the log too. A phone with no network is offline as it should be, and says nothing.
import type { ConnectionStatus } from "./connection.ts";

/** How long the chat may be without your Sylo, with the network up, before it is said. */
export const STALL_MS = 3 * 60_000;
const EVERY_MS = 30_000;

export interface Stall {
  readonly offlineMs: number;
  /** The attempts the connection made since it was last open. */
  readonly attempts: number;
  /** What the connection was doing when the stall was said: `connecting` or `retrying`. */
  readonly status: ConnectionStatus["kind"];
}

export interface OfflineWatchPorts {
  /** Whether the edge answered at all: true with the network up. */
  readonly probe: () => Promise<boolean>;
  readonly stalled: (stall: Stall) => void;
  /** The chat is back after a stall that was said. */
  readonly recovered: (offlineMs: number) => void;
  readonly now?: () => number;
  readonly everyMs?: number;
  readonly stallMs?: number;
}

export class OfflineWatch {
  readonly #ports: OfflineWatchPorts;
  readonly #now: () => number;
  readonly #stallMs: number;
  readonly #everyMs: number;
  #since: number | undefined;
  #attempts = 0;
  #status: ConnectionStatus["kind"] = "stopped";
  #isSaid = false;
  #isAsking = false;
  #timer: ReturnType<typeof setInterval> | undefined;
  /** Counts the stalls, so a probe's answer that comes after its stall ended says nothing of the next. */
  #stall = 0;

  constructor(ports: OfflineWatchPorts) {
    this.#ports = ports;
    this.#now = ports.now ?? Date.now;
    this.#stallMs = ports.stallMs ?? STALL_MS;
    this.#everyMs = ports.everyMs ?? EVERY_MS;
  }

  /** Hears the chat each time it changes: open, or the connection's status while it isn't. */
  watch(isOpen: boolean, status: ConnectionStatus): void {
    if (isOpen) {
      this.#end(true);
      return;
    }
    // stopped (the app in the background), signed out or another edge: not a Sylo that doesn't answer
    if (status.kind !== "connecting" && status.kind !== "retrying") {
      this.#end(false);
      return;
    }
    if (this.#since === undefined) {
      this.#since = this.#now();
      this.#attempts = 0;
      this.#stall += 1;
      this.#timer = setInterval(() => this.#check(), this.#everyMs);
    }
    if (status.kind === "connecting" && status.kind !== this.#status) {
      this.#attempts += 1;
    }
    this.#status = status.kind;
  }

  stop(): void {
    this.#end(false);
  }

  #end(isBack: boolean): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
    if (isBack && this.#isSaid && this.#since !== undefined) {
      this.#ports.recovered(this.#now() - this.#since);
    }
    this.#since = undefined;
    this.#isSaid = false;
    this.#status = "stopped";
  }

  #check(): void {
    const since = this.#since;
    if (since === undefined || this.#isSaid || this.#isAsking || this.#now() - since < this.#stallMs) {
      return;
    }
    this.#isAsking = true;
    const stall = this.#stall;
    this.#ports.probe().then(
      (reached) => this.#answered(stall, reached),
      () => this.#answered(stall, false),
    );
  }

  #answered(stall: number, reached: boolean): void {
    this.#isAsking = false;
    if (!reached || stall !== this.#stall || this.#since === undefined || this.#isSaid) {
      return;
    }
    this.#isSaid = true;
    this.#ports.stalled({ offlineMs: this.#now() - this.#since, attempts: this.#attempts, status: this.#status });
  }
}
