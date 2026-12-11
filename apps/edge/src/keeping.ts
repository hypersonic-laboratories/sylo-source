// The person's setting for what their Sylo keeps, on the wire and in the object (client protocol, rules 155 to 165): a device sets it whole,
// from the version it changed; every connection that reads it is told of each change; and everything that writes a note for your Sylo or
// for an import reads it here, in the step that writes. Nothing here keeps a topic or a switch: the store does, sealed.

import { type KeepingRead, KeepingRefused, type KeepingStore, keepingVersion } from "@sylo/loop/store";
import type { PromptKeeping } from "@sylo/loop/turns";
import type { KeepingFrame, KeepingSetFrame, keepingCodes, ServerFrame } from "@sylo/protocol/client/frames";
import { compared, DEFAULT_KEEPING, leaveOutProblem } from "@sylo/protocol/client/keeping";
import { type Log, logEvent } from "./log.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import type { StickerSighting } from "./stickers.ts";

/** How a topic your Sylo was asked to leave out ended (`KeepingDesk.leaveOut`): put on the list, on it already, no room, or a setting that can't be read. */
export type LeftOut = "added" | "already" | "full" | "unavailable";

/** How many times a topic is tried again on a setting a device changed meanwhile, before it is answered as one that can't be read. */
const LEAVE_OUT_TRIES = 3;

/** The most `keeping_set` your Sylo carries out for one person in any minute, all their connections together (rule 158). */
export const KEEPING_SETS_A_MINUTE = 30;
const MINUTE_MS = 60_000;

type KeepingCode = (typeof keepingCodes)[number];

export interface KeepingHost {
  /** The person's setting, sealed for an account's Sylo. */
  readonly keeping: KeepingStore;
  /**
   * The marker of the store the setting's versions count in (rule 176): the notes' own (rule 138), made anew whenever this storage starts
   * again or reads anything back, so a version never names two settings under one marker.
   */
  readonly marker: () => string;
  readonly now: () => number;
  /** Whether the setting can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** Sends a frame to every connection that had its sync, each as its minor reads it: one that reads no setting gets none. */
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** The setting changed: what the outbox holds goes to the backend. */
  readonly changed: () => void;
  /** Something failed that the person can't see, for the error tracker: never anything of the setting. */
  readonly failed: (error: unknown) => void;
  /** Where events go: Workers Logs, and your Sylo's record (client protocol, rule 166). Workers Logs alone when absent. */
  readonly log?: Log;
  /** The sticker desk, told once a device's setting of what their Sylo keeps is accepted. It queues, and never fails or holds up the op. */
  readonly saw?: (seen: StickerSighting) => void;
}

/**
 * The `keeping` frame for what a store holds (rule 157): the setting, the one that holds until it is set, or that it can't be read, each
 * under `store`, the marker its version counts in (rule 176). A connection that knows no marker is written the frame without it.
 */
export function keepingFrame(read: KeepingRead, store: string): KeepingFrame {
  if (read.state === "unavailable") {
    return { type: "keeping", version: read.version, unavailable: true, store };
  }
  if (read.state === "default") {
    return { type: "keeping", version: 0, remember: true, say: true, leaveOut: [], store };
  }
  const { remember, say, leaveOut, at, version } = read.keeping;
  return { type: "keeping", version, remember, say, leaveOut: [...leaveOut], at, store };
}

/** What a prompt says of the setting: nothing while your Sylo remembers and nothing is left out. */
export function promptKeeping(read: KeepingRead): PromptKeeping | undefined {
  if (read.state === "unavailable") {
    return { remember: false, leaveOut: [], unreadable: true };
  }
  if (read.state === "default" || (read.keeping.remember && read.keeping.leaveOut.length === 0)) {
    return undefined;
  }
  return { remember: read.keeping.remember, leaveOut: read.keeping.leaveOut };
}

export class KeepingDesk {
  readonly #host: KeepingHost;
  readonly #log: Log;
  #taken: number[] = [];
  /** What the store last answered, for the prompt alone: a prompt is advice, and what is enforced is read again in the step that writes. */
  #last: KeepingRead | undefined;

  constructor(host: KeepingHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * What is kept of the setting now, for whatever is about to write a note. A store that fails to read it any other way than for want of
   * keys answers that it can't be read: the caller then writes nothing the setting might have refused, and nothing is guessed.
   */
  async read(): Promise<KeepingRead> {
    try {
      this.#last = await this.#host.keeping.get();
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        throw error;
      }
      this.#host.failed(error);
      this.#last = { state: "unavailable", version: this.#last === undefined || this.#last.state === "default" ? 0 : versionOf(this.#last) };
    }
    return this.#last;
  }

  /** The `keeping` of a sync (rule 157); none when the keys went meanwhile, and the connection goes on waiting for it. */
  async syncFrame(): Promise<KeepingFrame | undefined> {
    try {
      return keepingFrame(await this.read(), this.#host.marker());
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return undefined;
      }
      throw error;
    }
  }

  /** Reads the setting once keys came, for the prompts of the turns and runs that follow. */
  async load(): Promise<void> {
    await this.syncFrame();
  }

  /** The keys went: what was read with them goes too. */
  forget(): void {
    this.#last = undefined;
  }

  /** The setting as last read, for what is made from it between reads, such as the index of the notes' subjects; undefined while none was. */
  last(): KeepingRead | undefined {
    return this.#last;
  }

  /** What a prompt built now says of the setting; nothing when there is nothing to say, or nothing was read. */
  prompt(): PromptKeeping | undefined {
    return this.#last === undefined ? undefined : promptKeeping(this.#last);
  }

  /** Tells every connection the setting as it is now: after a history read back brought another (rule 165). */
  async tell(): Promise<void> {
    const frame = await this.syncFrame();
    if (frame !== undefined) {
      this.#host.broadcast(frame);
    }
  }

  /**
   * A device sets the setting (rule 158): answered on its connection alone, after the `keeping` that tells every connection of the change.
   * From another version than the one kept nothing changes, and the device is shown the setting as it is.
   */
  async set(socket: WebSocket, frame: KeepingSetFrame): Promise<void> {
    const code = await this.#carryOut(socket, frame);
    this.#log("keeping.set", { outcome: code === undefined ? "done" : "refused", code });
    if (code === undefined) {
      this.#host.saw?.({ fact: "keeping_set" });
    }
    this.#host.sendTo(socket, { type: "keeping_result", opId: frame.opId, ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code }) });
    // After the answer, so the device reads why before it is asked for a session.
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  /**
   * Adds `topic`, as the client protocol keeps one (rule 156), to the person's left-out topics, for `sylo note forget` (commands spec, rule 57): the setting
   * read now, the topic put last, kept at the version read, and every connection told as a device's change is. A device that changed the setting meanwhile
   * is never written over: the topic is added to what it set. One that is on the list already, compared as rule 160 compares, is left as it is. The
   * work's own check (whose turn, what it read) is the caller's: this only keeps the setting. Logs the outcome, never the topic.
   */
  async leaveOut(topic: string): Promise<LeftOut> {
    const outcome = await this.#leaveOut(topic);
    this.#log("keeping.set", { outcome: outcome === "added" || outcome === "already" ? "done" : "refused", code: outcome, by: "command" });
    return outcome;
  }

  async #leaveOut(topic: string): Promise<LeftOut> {
    if (!this.#host.ready()) {
      return "unavailable";
    }
    for (let tried = 0; tried < LEAVE_OUT_TRIES; tried += 1) {
      const outcome = await this.#leaveOutOnce(topic);
      if (outcome !== "changed") {
        return outcome;
      }
    }
    return "unavailable";
  }

  /** One try of `leaveOut`, from the setting as it is read now: `changed` when a device changed it before the topic could be kept. */
  async #leaveOutOnce(topic: string): Promise<LeftOut | "changed"> {
    const read = await this.read().catch((error: unknown) => {
      if (error instanceof SealedStoreLocked) {
        return undefined;
      }
      throw error;
    });
    if (read === undefined || read.state === "unavailable") {
      return "unavailable";
    }
    const setting = read.state === "default" ? DEFAULT_KEEPING : read.keeping;
    if (setting.leaveOut.some((each) => compared(each) === compared(topic))) {
      return "already";
    }
    const leaveOut = [...setting.leaveOut, topic];
    const problem = leaveOutProblem(leaveOut);
    if (problem !== undefined) {
      return problem === "too_many" || problem === "too_long_together" ? "full" : "unavailable";
    }
    let set: Awaited<ReturnType<KeepingStore["set"]>>;
    try {
      set = await this.#host.keeping.set({ remember: setting.remember, say: setting.say, leaveOut }, keepingVersion(read), this.#host.now());
    } catch (error) {
      if (!(error instanceof SealedStoreLocked) && !(error instanceof KeepingRefused)) {
        this.#host.failed(error);
      }
      return "unavailable";
    }
    if (set.outcome === "changed") {
      return "changed";
    }
    this.#last = { state: "set", keeping: set.keeping };
    if (set.changed) {
      this.#told(keepingFrame(this.#last, this.#host.marker()));
    }
    return "added";
  }

  async #carryOut(socket: WebSocket, frame: KeepingSetFrame): Promise<KeepingCode | undefined> {
    const now = this.#host.now();
    if (!this.#host.ready()) {
      return "no_keys";
    }
    this.#taken = this.#taken.filter((at) => now - at < MINUTE_MS);
    if (this.#taken.length >= KEEPING_SETS_A_MINUTE) {
      return "busy";
    }
    this.#taken.push(now);
    // A set that names a marker is held to this storage's own before the setting is read: under another, its version counts in a
    // store this storage no longer is, and would be applied over whatever setting has that number here (rule 176). A connection of
    // an older minor names none, and is taken by its version alone, as before.
    const store = this.#host.marker();
    if (frame.store !== undefined && frame.store !== store) {
      return "stale";
    }
    try {
      const set = await this.#host.keeping.set(frame.keeping, frame.version, now);
      if (set.outcome === "changed") {
        this.#last = set.read;
        this.#host.sendTo(socket, keepingFrame(set.read, store));
        return "changed";
      }
      this.#last = { state: "set", keeping: set.keeping };
      if (set.changed) {
        this.#told(keepingFrame(this.#last, store));
      }
      return undefined;
    } catch (error) {
      if (error instanceof SealedStoreLocked) {
        return "no_keys";
      }
      // The frame's limits are the store's, so the store refuses nothing a frame carried: were it ever to, nothing was kept.
      if (error instanceof KeepingRefused) {
        return "refused";
      }
      // Anything else is reported and answered refused, as every op is answered: a device is never left waiting on its op.
      this.#host.failed(error);
      return "refused";
    }
  }

  /** The setting is kept by now, so nothing here may fail its caller: a device that isn't told reads it in its next sync. */
  #told(frame: KeepingFrame): void {
    try {
      this.#host.broadcast(frame);
    } catch (error) {
      this.#host.failed(error);
    }
    this.#host.changed();
  }
}

function versionOf(read: Exclude<KeepingRead, { readonly state: "default" }>): number {
  return read.state === "set" ? read.keeping.version : read.version;
}
