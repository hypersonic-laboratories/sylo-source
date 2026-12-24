// What your Sylo learned about working with the person, on the wire (client protocol, rules 815 to 818): the lines a device asks for, and the one op it
// sends, a line forgotten or all of them, each answered `know_how` on its own connection with the lines left and the person's standing instructions. What is written is the desk's in
// know-how-desk.ts; where it is kept is the store's.
//
// The lines are the person's content: what is logged here is the kind of read or op, its outcome and code, and counts, never an id or a word.
import { forgetAll, forgetLine, type KnowHowStore } from "@sylo/loop/know-how";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import {
  KNOW_HOW_MAX_TOLD,
  type KnowHowForgetFrame,
  type KnowHowFrame,
  type KnowHowGetFrame,
  type KnowTold,
  knowHowFrameSchema,
  knowToldSchema,
  newKnowHow,
  wireKnowHow,
} from "@sylo/protocol/client/know-how";
import { type Log, logEvent } from "./log.ts";
import type { Allowance } from "./notes.ts";
import { wantsKey } from "./sealed-store.ts";

type Code = NonNullable<KnowHowFrame["code"]>;

/** A standing instruction as the brief keeps it: `at` is when its words were last set. */
export interface ToldLine {
  readonly id: number;
  readonly text: string;
  readonly at: number;
}

export interface KnowHowWireHost {
  readonly knowHow: KnowHowStore;
  /** The person's standing instructions; undefined when they can't be read. */
  readonly told: () => Promise<readonly ToldLine[] | undefined>;
  /** Whether the record can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The minute's reads and forgets for the person (rule 817). */
  readonly allowance: Allowance;
  readonly now: () => number;
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** What was learned changed: the prompt's two slots are made again. */
  readonly changed: () => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  readonly failed: (error: unknown) => void;
  readonly log?: Log;
}

export class KnowHowWire {
  readonly #host: KnowHowWireHost;
  readonly #log: Log;

  constructor(host: KnowHowWireHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /** A device asks what has been learned: answered on its connection alone with one `know_how`. */
  async get(socket: WebSocket, frame: KnowHowGetFrame): Promise<void> {
    await this.#answer(socket, frame.opId, "get", async () => (await this.#host.knowHow.get()) ?? newKnowHow());
  }

  /** The person has a line forgotten, or all of them: answered with the lines left. A line that is none answers `not_found`. */
  async forget(socket: WebSocket, frame: KnowHowForgetFrame): Promise<void> {
    await this.#answer(socket, frame.opId, "forget", async () => {
      let found = true;
      const kept = await this.#host.serialize(() =>
        this.#host.knowHow.update((record) => {
          if (frame.id === undefined) {
            return forgetAll(record);
          }
          const next = forgetLine(record, frame.id);
          found = next !== undefined;
          return next;
        }),
      );
      if (!found) {
        throw new Missing();
      }
      return kept;
    });
  }

  // Checks in the spec's order and answers with the first code that holds. Whatever goes wrong otherwise is reported and answered `unavailable`: a
  // read or a forget changes nothing a device needs to know of when it fails, and it may send it again.
  async #answer(socket: WebSocket, opId: string, op: "get" | "forget", run: () => Promise<Parameters<typeof wireKnowHow>[0]>): Promise<void> {
    const answer = await this.#made(opId, op, run);
    this.#log(op === "get" ? "know_how.list" : "know_how.forget", {
      outcome: answer.code === undefined ? "done" : "refused",
      ...(answer.code === undefined
        ? { lines: answer.lines.length, ...(answer.told === undefined ? {} : { told: answer.told.length }) }
        : { code: answer.code }),
    });
    this.#host.sendTo(socket, answer);
    // After the answer, so the device reads why before it is asked for a session.
    if (answer.code === "no_keys") {
      this.#host.rekey();
    }
  }

  async #made(opId: string, op: "get" | "forget", run: () => Promise<Parameters<typeof wireKnowHow>[0]>): Promise<KnowHowFrame> {
    const refused = (code: Code): KnowHowFrame => ({ type: "know_how", opId, lines: [], code });
    if (!this.#host.ready()) {
      return refused("no_keys");
    }
    if (!this.#host.allowance.take(this.#host.now())) {
      return refused("busy");
    }
    try {
      const record = await run();
      if (op === "forget") {
        this.#host.changed();
      }
      const told = await this.#told();
      const made = knowHowFrameSchema.safeParse({ type: "know_how", opId, ...wireKnowHow(record), ...(told === undefined ? {} : { told }) });
      return made.success ? made.data : refused("unavailable");
    } catch (error) {
      return refused(this.#codeOf(error));
    }
  }

  /** The standing instructions, newest first; undefined when they can't be read, which never keeps the notes from being answered. */
  async #told(): Promise<KnowTold[] | undefined> {
    try {
      const lines = await this.#host.told();
      return lines
        ?.map(({ id, text, at }) => ({ id, text, at: new Date(at).toISOString() }))
        .filter((line) => knowToldSchema.safeParse(line).success)
        .sort((a, b) => b.id - a.id)
        .slice(0, KNOW_HOW_MAX_TOLD);
    } catch (error) {
      if (!wantsKey(error)) {
        this.#host.failed(error);
      }
      return undefined;
    }
  }

  #codeOf(error: unknown): Code {
    if (error instanceof Missing) {
      return "not_found";
    }
    if (wantsKey(error)) {
      return "no_keys";
    }
    this.#host.failed(error);
    return "unavailable";
  }
}

/** The line to forget was none. */
class Missing extends Error {}
