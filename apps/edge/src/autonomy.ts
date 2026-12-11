// The person's autonomy level and the confirm card, on the wire and in the object (client protocol, rules 222 to 233; commands spec, rules
// 64 to 68). A device sets the level whole, from the version it changed; every connection that reads it is told of each change; and the
// gate reads it as it checks each action and as a routine's occurrence is about to start. Under `conservative` the gate asks with a confirm
// card and waits for the person's yes, which any device gives, once. The level itself is kept by the store, sealed; a card lives here, in
// memory, for as long as the work that waits on it.
import { asksFirst, type CommandGate, confirmFlags, declinedError, expiredError, tooLongError } from "@sylo/cli/autonomy";
import { type AutonomyRead, AutonomyRefused, type AutonomyStore, autonomyActs } from "@sylo/loop/store";
import type { PromptAutonomy } from "@sylo/loop/turns";
import { encodeBase64url } from "@sylo/protocol/base64url";
import {
  type AutonomyActs,
  type AutonomyFrame,
  type AutonomySetFrame,
  type autonomyCodes,
  CONFIRM_WAIT_MS,
  type ConfirmAnswerFrame,
  type ConfirmCardFrame,
  type ConfirmFlags,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { type Log, logEvent } from "./log.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { StickerSighting } from "./stickers.ts";

/** The most `autonomy_set` your Sylo carries out for one person in any minute, all their connections together (rule 225). */
export const AUTONOMY_SETS_A_MINUTE = 30;
const MINUTE_MS = 60_000;
/** A confirm card's id: 12 random bytes, as an approval card's, so none is ever given twice. */
const CARD_ID_BYTES = 12;
/** How many settled cards are remembered, as they ended, to show a device that answers one late (rule 229): in memory, the newest kept. */
const SETTLED_KEPT = 64;

type AutonomyCode = (typeof autonomyCodes)[number];

/** The level's store marker and version that Transcendence's acting first was chosen at. */
export interface ActsFirst {
  readonly store: string;
  readonly version: number;
}

export interface AutonomyHost {
  /** The person's level, sealed for an account's Sylo. */
  readonly autonomy: AutonomyStore;
  /** The marker of the store the level's versions count in: the notes' own (rules 138 and 224). */
  readonly marker: () => string;
  readonly now: () => number;
  /**
   * Whether the person's Sylo holds a Transcendence envelope in force where calls are offered (client protocol, rule 720): `autonomy` then says
   * it acts at `transcendence` while that is the level. Never when absent.
   */
  readonly envelopeInForce?: () => boolean;
  /**
   * Where the choice of Transcendence from a connection that carries the mark is kept (rule 224): the store and version of the level it was
   * chosen at. Acting first needs it, so someone who chose Transcendence under the old words, or from a client that does not know the new ones,
   * is not switched without their say. A number and a marker, not a secret, so kept in the clear. Never chosen when absent.
   */
  readonly actsFirst?: { get(): ActsFirst | undefined; put(chosen: ActsFirst): void };
  /** Whether a connection's `hello.client` carries the mark that it speaks the words of Transcendence acting first (rule 224). Never when absent. */
  readonly carriesMark?: (socket: WebSocket) => boolean;
  /** Sends a frame to every connection that had its sync and carries that mark, and to no other. */
  readonly broadcastMarked?: (frame: AutonomyFrame) => void;
  /** Whether the level can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Sends a frame to every connection that had its sync, each as its minor reads it: one that reads no level gets none. */
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** The level changed: what the outbox holds goes to the backend. */
  readonly changed: () => void;
  /** Something failed that the person can't see, for the error tracker. */
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
  /** The sticker desk, told once a device's setting of how much their Sylo does on its own is accepted. It queues, and never fails or holds up the op. */
  readonly saw?: (seen: StickerSighting) => void;
  /** Told when a device's setting was made, or refused outright: the activity log keeps one event (rule 682). Never fails or holds up the op. */
  readonly audited?: (socket: WebSocket, level: AutonomySetFrame["level"], outcome: "done" | "refused") => void;
}

/** The `autonomy` frame for what a store holds (rule 224): the level and what the server acts at, or that it can't be read, under `store`. */
export function autonomyFrame(read: AutonomyRead, store: string): AutonomyFrame {
  const acts = autonomyActs(read);
  if (read.state === "unavailable") {
    return { type: "autonomy", version: read.version, unavailable: true, acts, store };
  }
  if (read.state === "default") {
    return { type: "autonomy", version: 0, level: "proactive", acts, store };
  }
  const { level, at, version } = read.autonomy;
  return { type: "autonomy", version, level, acts, at, store };
}

/**
 * What a prompt says of the level: the person's real level as one line, Transcendence as acting first, the level unread as such. The only thing the level changes
 * is these words.
 */
export function promptAutonomy(read: AutonomyRead): PromptAutonomy {
  if (read.state === "unavailable") {
    return { unreadable: true };
  }
  return { level: read.state === "default" ? "proactive" : read.autonomy.level };
}

export class AutonomyDesk {
  readonly #host: AutonomyHost;
  readonly #log: Log;
  #taken: number[] = [];
  /** What the store last answered, for the prompt alone: what the gate enforces is read again as each action is checked. */
  #last: AutonomyRead | undefined;

  constructor(host: AutonomyHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * What is kept of the level now. A store that fails to read it any other way than for want of keys answers that it can't be read, which
   * the gate acts on as conservative: nothing is guessed, and nothing is loosened by a failure.
   */
  async read(): Promise<AutonomyRead> {
    try {
      this.#last = await this.#host.autonomy.get();
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
      this.#host.failed(error);
      this.#last = { state: "unavailable", version: this.#last === undefined || this.#last.state === "default" ? 0 : versionOf(this.#last) };
    }
    return this.#last;
  }

  /** The level the server acts at: the level asks for nothing, so every change acts as at Proactive (a payment and the secret fields keep their own checks). */
  async acts(): Promise<AutonomyActs> {
    return "proactive";
  }

  /** The `autonomy` of a sync (rule 224); none when the keys went meanwhile, and the connection goes on waiting for it. */
  async syncFrame(): Promise<AutonomyFrame | undefined> {
    try {
      return this.#frame(await this.read(), this.#host.marker());
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return undefined;
      }
      throw error;
    }
  }

  /**
   * Whether the server acts first at the person's level now (rules 222 to 224): the level is `transcendence`, read now, and it was chosen from a
   * connection that carries the mark for it. The one place the desk lets an action go with no card. A level that can't be read, and keys that
   * went meanwhile, are not it.
   */
  async transcends(): Promise<boolean> {
    try {
      const read = await this.read();
      return read.state === "set" && read.autonomy.level === "transcendence";
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return false;
      }
      throw error;
    }
  }

  /** Whether acting first was chosen at this version of the level, in this store. */
  #chosenFirst(version: number): boolean {
    const chosen = this.#host.actsFirst?.get();
    return chosen !== undefined && chosen.version === version && chosen.store === this.#host.marker();
  }

  /** The `autonomy` frame, acting at `transcendence` while that is the level and an envelope is in force (rule 720). */
  #frame(read: AutonomyRead, store: string): AutonomyFrame {
    const frame = autonomyFrame(read, store);
    return frame.level === "transcendence" && this.#host.envelopeInForce?.() === true ? { ...frame, acts: "transcendence" } : frame;
  }

  /**
   * The same frame with whether the server acts first (rule 224), for a connection that carries the mark: none below Transcendence, where there is
   * nothing to say. Sent after the plain frame, which every connection gets, so a connection that does not carry the mark never reads the member.
   */
  #marked(read: AutonomyRead | undefined, store: string): AutonomyFrame | undefined {
    if (read?.state !== "set" || read.autonomy.level !== "transcendence") {
      return undefined;
    }
    return { ...this.#frame(read, store), actsFirst: true };
  }

  /** The frame with whether the server acts first, from the level the last read found: for a vault connection, whose key page speaks the wording by being the page (rule 1078). */
  markedFrame(): AutonomyFrame | undefined {
    return this.#marked(this.#last, this.#host.marker());
  }

  /** What a connection that carries the mark is told besides the sync's `autonomy`, from the level the sync just read (rule 224). */
  markedSyncFrames(socket: WebSocket): AutonomyFrame[] {
    const frame = this.#host.carriesMark?.(socket) === true ? this.#marked(this.#last, this.#host.marker()) : undefined;
    return frame === undefined ? [] : [frame];
  }

  /** Reads the level once keys came, for the prompts of the turns and runs that follow. */
  async load(): Promise<void> {
    await this.syncFrame();
  }

  /** The keys went: what was read with them goes too. */
  forget(): void {
    this.#last = undefined;
  }

  /** What a prompt built now says of the level; nothing when nothing was read. */
  prompt(_store?: boolean): PromptAutonomy | undefined {
    return this.#last === undefined ? undefined : promptAutonomy(this.#last);
  }

  /** Tells every connection the level as it is now: after a history read back brought another, or made the marker anew (rule 233). */
  async tell(): Promise<void> {
    const frame = await this.syncFrame();
    if (frame !== undefined) {
      this.#host.broadcast(frame);
      const marked = this.#marked(this.#last, this.#host.marker());
      if (marked !== undefined) {
        this.#host.broadcastMarked?.(marked);
      }
    }
  }

  /**
   * A device sets the level (rule 225): answered on its connection alone, after the `autonomy` that tells every connection of the change.
   * From another version than the one kept nothing changes, and the device is shown the level as it is.
   */
  async set(socket: WebSocket, frame: AutonomySetFrame): Promise<void> {
    const code = await this.#carryOut(socket, frame);
    this.#log("autonomy.set", { outcome: code === undefined ? "done" : "refused", code });
    if (code === undefined) {
      this.#host.saw?.({ fact: "autonomy_set", level: frame.level });
    }
    if (code === undefined || code === "refused") {
      this.#host.audited?.(socket, frame.level, code === undefined ? "done" : "refused");
    }
    this.#host.sendTo(socket, { type: "autonomy_result", opId: frame.opId, ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code }) });
    // After the answer, so the device reads why before it is asked for a session.
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  async #carryOut(socket: WebSocket, frame: AutonomySetFrame): Promise<AutonomyCode | undefined> {
    const now = this.#host.now();
    if (!this.#host.ready()) {
      return "no_keys";
    }
    this.#taken = this.#taken.filter((at) => now - at < MINUTE_MS);
    if (this.#taken.length >= AUTONOMY_SETS_A_MINUTE) {
      return "busy";
    }
    this.#taken.push(now);
    // Under another marker the version counts in a store this storage no longer is (rule 225): refused before the level is read.
    const store = this.#host.marker();
    if (frame.store !== store) {
      return "stale";
    }
    try {
      const set = await this.#host.autonomy.set(frame.level, frame.version, now);
      if (set.outcome === "changed") {
        this.#last = set.read;
        this.#host.sendTo(socket, this.#frame(set.read, store));
        this.#markedTo(socket, set.read, store);
        return "changed";
      }
      this.#last = { state: "set", autonomy: set.autonomy };
      // Transcendence chosen, or chosen again, from a connection that carries the mark: the server acts first at this version of the level.
      const knows = this.#host.carriesMark?.(socket) === true;
      const chosen = set.autonomy.level === "transcendence" && knows && !this.#chosenFirst(set.autonomy.version);
      if (chosen) {
        this.#host.actsFirst?.put({ store, version: set.autonomy.version });
      }
      if (set.changed || chosen) {
        this.#told(this.#frame(this.#last, store));
      }
      return undefined;
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "no_keys";
      }
      if (error instanceof AutonomyRefused) {
        return "refused";
      }
      // Anything else is reported and answered refused, as every op is answered: a device is never left waiting on its op.
      this.#host.failed(error);
      return "refused";
    }
  }

  /**
   * Sets the level a device's yes to your Sylo's request named (client protocol, rules 222 and 822): at the version kept now, so the person's yes
   * to that level is what holds, and every connection is told. False when it can't be set now (no keys, a store that fails), and nothing changed.
   */
  async apply(level: AutonomySetFrame["level"]): Promise<boolean> {
    if (!this.#host.ready()) {
      return false;
    }
    try {
      for (let tries = 0; tries < 3; tries++) {
        const kept = await this.read();
        const version = kept.state === "default" ? 0 : versionOf(kept);
        const set = await this.#host.autonomy.set(level, version, this.#host.now());
        if (set.outcome === "changed") {
          continue;
        }
        this.#last = { state: "set", autonomy: set.autonomy };
        if (set.changed) {
          this.#told(this.#frame(this.#last, this.#host.marker()));
        }
        this.#host.saw?.({ fact: "autonomy_set", level });
        return true;
      }
      return false;
    } catch (error) {
      if (!(error instanceof SealedStoreLocked) && !(error instanceof AutonomyRefused)) {
        this.#host.failed(error);
      }
      return false;
    }
  }

  /** The frame with whether the server acts first, to this connection if it carries the mark. */
  #markedTo(socket: WebSocket, read: AutonomyRead, store: string): void {
    const marked = this.#host.carriesMark?.(socket) === true ? this.#marked(read, store) : undefined;
    if (marked !== undefined) {
      this.#host.sendTo(socket, marked);
    }
  }

  /** The level is kept by now, so nothing here may fail its caller: a device that isn't told reads it in its next sync. */
  #told(frame: AutonomyFrame): void {
    try {
      this.#host.broadcast(frame);
      const marked = this.#marked(this.#last, this.#host.marker());
      if (marked !== undefined) {
        this.#host.broadcastMarked?.(marked);
      }
    } catch (error) {
      this.#host.failed(error);
    }
    this.#host.changed();
  }
}

function versionOf(read: Exclude<AutonomyRead, { readonly state: "default" }>): number {
  return read.state === "set" ? read.autonomy.version : read.version;
}

/** What waits on a confirm card's yes (rule 228): one action with its flags, from a turn or a run, or a routine's occurrence. */
export type ConfirmAsk =
  | { readonly what: "command"; readonly command: string; readonly flags: ConfirmFlags; readonly runId?: string; readonly thread?: string }
  | { readonly what: "routine"; readonly routine: string };

/** How a confirm card ended: the person's yes or no, no answer in time, or withdrawn with the work that waited (rules 229 and 230). */
export type ConfirmEnd = "confirmed" | "declined" | "expired" | "closed";

export interface ConfirmHost {
  readonly now: () => number;
  /** Sends a frame to every connection that had its sync, each as its minor reads it: one below minor 17 gets no confirm card. */
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** A card opened or ended: presence may change (rule 24). */
  readonly changed: () => void;
  readonly log?: Log;
}

interface OpenCard {
  readonly frame: ConfirmCardFrame;
  readonly settle: (end: ConfirmEnd) => void;
}

/**
 * The confirm cards open now, in memory only: each lives while the work that waits on it does, so a restart withdraws it with that work.
 * Only `confirm_answer` answers one; the first answer decides, and every later one changes nothing.
 */
export class ConfirmDesk {
  readonly #host: ConfirmHost;
  readonly #log: Log;
  readonly #open = new Map<string, OpenCard>();
  /** The cards that settled since this object started, as they ended, the newest `SETTLED_KEPT`: a late answer is shown one. */
  readonly #settled = new Map<string, ConfirmCardFrame>();

  constructor(host: ConfirmHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** How many cards wait for an answer, for presence (rule 24). */
  get openCount(): number {
    return this.#open.size;
  }

  /** The open cards, for a sync (rule 39, step 4). */
  syncFrames(): ConfirmCardFrame[] {
    return [...this.#open.values()].map((card) => card.frame);
  }

  /**
   * Opens a confirm card for `ask` and waits for how it ends: at most `CONFIRM_WAIT_MS`, and never past `until` (rule 230). Rejects with
   * `signal`'s reason once it aborts, the card withdrawn first.
   */
  ask(ask: ConfirmAsk, until: number, signal?: AbortSignal): Promise<ConfirmEnd> {
    if (signal?.aborted === true) {
      return Promise.reject(signal.reason);
    }
    const now = this.#host.now();
    const expires = Math.max(now, Math.min(now + CONFIRM_WAIT_MS, until));
    const frame: ConfirmCardFrame = {
      type: "confirm_card",
      cardId: encodeBase64url(crypto.getRandomValues(new Uint8Array(CARD_ID_BYTES))),
      state: "open",
      ...ask,
      expires,
    };
    return new Promise<ConfirmEnd>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = (): void => settle("closed");
      const settle = (end: ConfirmEnd): void => {
        if (!this.#open.delete(frame.cardId)) {
          return;
        }
        if (timer !== undefined) {
          clearTimeout(timer);
        }
        signal?.removeEventListener("abort", onAbort);
        this.#log("confirm.settled", { what: frame.what, state: end });
        const ended: ConfirmCardFrame = { ...frame, state: end };
        this.#settled.set(frame.cardId, ended);
        const oldest = this.#settled.keys().next().value;
        if (this.#settled.size > SETTLED_KEPT && oldest !== undefined) {
          this.#settled.delete(oldest);
        }
        this.#tell(ended);
        if (end === "closed" && signal?.aborted === true) {
          reject(signal.reason);
        } else {
          resolve(end);
        }
      };
      this.#open.set(frame.cardId, { frame, settle });
      timer = setTimeout(() => settle("expired"), expires - now);
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#log("confirm.opened", { what: frame.what, ...(ask.what === "command" ? { command: ask.command } : {}) });
      this.#tell(frame);
    });
  }

  /**
   * A device's answer (rule 229): the first one taken decides. One for a card that isn't open, or that came after its time, is dropped and
   * the device is shown the card as it is; one naming no card this object holds, open or remembered settled, is `unknown_card`, which the
   * caller refuses.
   */
  answer(socket: WebSocket, frame: ConfirmAnswerFrame): "taken" | "dropped" | "unknown_card" {
    const card = this.#open.get(frame.cardId);
    if (card === undefined) {
      const settled = this.#settled.get(frame.cardId);
      if (settled === undefined) {
        return "unknown_card";
      }
      this.#host.sendTo(socket, settled);
      return "dropped";
    }
    if (this.#host.now() >= card.frame.expires) {
      card.settle("expired");
      this.#host.sendTo(socket, { ...card.frame, state: "expired" });
      return "dropped";
    }
    card.settle(frame.yes ? "confirmed" : "declined");
    return "taken";
  }

  /** Withdraws every card a run opened: the run was stopped (rule 230). */
  closeRun(runId: string): void {
    for (const card of [...this.#open.values()]) {
      if (card.frame.runId === runId) {
        card.settle("closed");
      }
    }
  }

  /**
   * Withdraws the card an occurrence of `routine` waits on (rule 230): the routine was paused, stopped or forgotten, so the occurrence is over
   * and a yes could let nothing go.
   */
  closeRoutine(routine: string): void {
    for (const card of [...this.#open.values()]) {
      if (card.frame.what === "routine" && card.frame.routine === routine) {
        card.settle("closed");
      }
    }
  }

  /** Withdraws every card of a thread being erased (rule 230). */
  closeThread(thread: string): void {
    for (const card of [...this.#open.values()]) {
      if (card.frame.thread === thread) {
        card.settle("closed");
      }
    }
  }

  #tell(frame: ConfirmCardFrame): void {
    this.#host.broadcast(frame);
    this.#host.changed();
  }
}

/**
 * Whether a routine's occurrence may start (commands spec, rule 75): at once at proactive; at conservative only on the person's yes to a
 * confirm card naming the routine that waits no later than `until`, and otherwise how that card ended.
 */
export async function routineStart(
  autonomy: Pick<AutonomyDesk, "acts">,
  confirms: Pick<ConfirmDesk, "ask">,
  routine: string,
  until: number,
): Promise<"go" | "declined" | "expired" | "closed"> {
  if ((await autonomy.acts()) === "proactive") {
    return "go";
  }
  const end = await confirms.ask({ what: "routine", routine }, until);
  return end === "confirmed" ? "go" : end;
}

/** Where an action asked from: a turn (no run) or a run, in a side thread or the main one. */
export interface GateWork {
  readonly runId?: string;
  readonly thread: () => string | undefined;
}

/**
 * The gate a turn's or a run's command line asks about every action (commands spec, rules 72 to 75): read the level the server acts at now;
 * at `proactive`, or for an action that doesn't ask, let it run; at `conservative`, ask with a confirm card and let it run only on a yes.
 */
export function autonomyGate(autonomy: Pick<AutonomyDesk, "acts">, confirms: Pick<ConfirmDesk, "ask">, work: GateWork, now: () => number): CommandGate {
  return async (call, signal, asking) => {
    if (!asksFirst(await autonomy.acts(), call)) {
      return undefined;
    }
    const name = `${call.namespace} ${call.action}`;
    const flags = confirmFlags(call.flags);
    if (flags === undefined) {
      return tooLongError(name);
    }
    const thread = work.thread();
    const ask: ConfirmAsk = {
      what: "command",
      command: name,
      flags,
      ...(work.runId === undefined ? {} : { runId: work.runId }),
      ...(thread === undefined ? {} : { thread }),
    };
    // Recorded before the card opens: a restart while it waits leaves the call told it did nothing, never that it may have run.
    await asking?.();
    const end = await confirms.ask(ask, now() + CONFIRM_WAIT_MS, signal);
    if (end === "confirmed") {
      return undefined;
    }
    // A card withdrawn without the call being stopped (its run stopped, its thread erased): nothing runs, as for no answer.
    return end === "declined" ? declinedError(name) : expiredError(name);
  };
}
