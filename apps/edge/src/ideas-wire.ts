// The person's ideas on the wire (client protocol, rules 493 to 503): the list a device asks for, the same list told to every connection after each
// change, and the two ops a device sends (an idea taken up or turned down, a thumb), each answered `idea_result` on its own connection. What is written
// is the desk's in ideas.ts; where it is kept is the sealed store's.
//
// The ideas are the person's content: what is logged here is a list's or an op's kind, outcome and code, and counts, never an id or a word.
//
// A telling is the whole live list (at most `IDEAS_WIRE_MAX` ideas), so a device that missed one is current with the next, and no marker or
// paging is kept. It goes to every connection first and the answer to the op that caused it follows on its own, as the feed's does.

import { coveredStarts } from "@sylo/loop/idea-start";
import type { IdeaStore } from "@sylo/loop/idea-store";
import type { IdeaResultFrame, IdeasFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { IDEAS_READ_MAX, IDEAS_WIRE_MAX, type IdeaRating, type IdeaState, type IdeaWire, ideaWireSchema, wireIdea } from "@sylo/protocol/client/ideas";
import type { IdeaChange, IdeasDesk } from "./ideas.ts";
import { type Log, logEvent } from "./log.ts";
import type { Allowance } from "./notes.ts";
import { wantsKey } from "./sealed-store.ts";

type Op = "state" | "rate";
type Code = "no_keys" | "busy" | "not_found" | "refused";

export interface IdeasWireHost {
  readonly ideas: IdeaStore;
  /** The desk that writes: what it is asked and tells. */
  readonly desk: Pick<IdeasDesk, "request" | "status" | "setState" | "rate" | "recheck">;
  /** The marker of the store the ideas are kept in (rule 138): the notes desk's. */
  readonly marker: () => string;
  readonly now: () => number;
  /** Whether an email account is connected now, read on every list, so the email starter follows the connection and not the last round. */
  readonly mailConnected: () => boolean;
  /** Whether the ideas can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /** The minute's ops and lists for the person (rule 150). */
  readonly ops: Allowance;
  readonly lists: Allowance;
  readonly serialize: <T>(task: () => Promise<T>) => Promise<T>;
  readonly broadcast: (frame: ServerFrame) => void;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  readonly failed: (error: unknown) => void;
  readonly keepAlive?: (work: Promise<unknown>) => void;
  readonly log?: Log;
}

export class IdeasWire {
  readonly #host: IdeasWireHost;
  readonly #log: Log;
  /** Tellings run one after another, so two changes close together tell what each left in order. */
  #telling: Promise<void> = Promise.resolve();

  constructor(host: IdeasWireHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * The ideas changed, or a round began or ended: every connection is told the list as it stands. Never fails its caller: a list that can't be
   * read now is told when a device asks, which it does on each visit.
   */
  tell(): Promise<void> {
    this.#telling = this.#telling.then(() => this.#tell()).catch((error: unknown) => this.#tellFailed(error));
    this.#host.keepAlive?.(this.#telling);
    return this.#telling;
  }

  /**
   * A device asks for the list (the Ideas tab was shown): answered on its connection alone with one `ideas` frame. Asking is also the request for a
   * round: one is started when one is due, and the connection reads `generating` in the answer; the list follows every connection when it ends.
   */
  async list(socket: WebSocket, requestId: string): Promise<void> {
    let code: Code | undefined;
    let frame: IdeasFrame | undefined;
    if (!this.#host.ready()) {
      code = "no_keys";
    } else if (!this.#host.lists.take(this.#host.now())) {
      code = "busy";
    } else {
      try {
        // What the ideas rest on is read again first (an erased thread, a forgotten fact), so no idea shows a line of what is gone; then a round
        // is asked for before the list is read, so the answer already says it is going.
        await this.#host.desk.recheck(true);
        await this.#host.desk.request();
        frame = await this.#read(requestId);
      } catch (error) {
        code = this.#codeOf(error);
      }
    }
    this.#log("ideas.list", { outcome: code === undefined ? "done" : "refused", ...(code === undefined ? { ideas: frame?.ideas.length ?? 0 } : { code }) });
    this.#host.sendTo(socket, frame ?? { type: "ideas", requestId, generating: false, ideas: [], code: code ?? "refused" });
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  /** The person took an idea up in the conversation, turned it down, or brought it back: done when it is as asked, `not_found` for one not kept. */
  setState(socket: WebSocket, opId: string, idea: string, state: IdeaState): Promise<void> {
    return this.#answer(socket, opId, "state", () => this.#host.desk.setState(idea, state));
  }

  /** The person gave an idea a thumb up or down, or took it back: done when it is as asked, `not_found` for one not kept. */
  rate(socket: WebSocket, opId: string, idea: string, rating: IdeaRating | "none"): Promise<void> {
    return this.#answer(socket, opId, "rate", () => this.#host.desk.rate(idea, rating));
  }

  // Checks in the spec's order and answers with the first code that holds, or `done`. Whatever goes wrong otherwise is reported and answered
  // `refused`: the op may have changed nothing a device needs to know of, and it may send it again.
  async #answer(socket: WebSocket, opId: string, op: Op, carryOut: () => Promise<IdeaChange>): Promise<void> {
    let code: Code | undefined;
    if (!this.#host.ready()) {
      code = "no_keys";
    } else if (!this.#host.ops.take(this.#host.now())) {
      code = "busy";
    } else {
      try {
        code = (await carryOut()) === "missing" ? "not_found" : undefined;
      } catch (error) {
        code = this.#codeOf(error);
      }
    }
    // The desk told its change as it made it: the answer follows that telling.
    await this.#telling;
    this.#log("ideas.op", { op, outcome: code === undefined ? "done" : "refused", ...(code === undefined ? {} : { code }) });
    const frame: IdeaResultFrame =
      code === undefined ? { type: "idea_result", opId, outcome: "done" } : { type: "idea_result", opId, outcome: "refused", code };
    this.#host.sendTo(socket, frame);
    // After the answer, so the device reads why before it is asked for a session.
    if (code === "no_keys") {
      this.#host.rekey();
    }
  }

  #codeOf(error: unknown): Code {
    if (wantsKey(error)) {
      return "no_keys";
    }
    this.#host.failed(error);
    return "refused";
  }

  // A telling that failed: a store that wants keys is read again when a device asks, anything else is reported.
  #tellFailed(error: unknown): void {
    if (!wantsKey(error)) {
      this.#host.failed(error);
    }
  }

  async #tell(): Promise<void> {
    if (!this.#host.ready()) {
      return;
    }
    // What the ideas rest on is checked first, so a telling never shows a line of what has gone since the ideas were written.
    await this.#host.desk.recheck(true);
    this.#host.broadcast(await this.#read(undefined));
  }

  // The live ideas as the store lists them (the newest call's first, each call's in the model's order), as many as the wire holds, none twice by its story key;
  // one the wire schema refuses is passed over, never a reason to tell nothing of the rest.
  async #read(requestId: string | undefined): Promise<IdeasFrame> {
    const at = this.#host.now();
    // More than the wire holds are read, since repeats of one another (made before ideas were checked for them) are left out before the cut.
    const stored = await this.#host.serialize(() => this.#host.ideas.list({ limit: IDEAS_READ_MAX, liveAt: at }));
    // The getting-started idea for email is shown only while no account is connected, judged now: it leaves the moment one is connected and is back
    // the moment the last is disconnected, without waiting for a round (it stays stored meanwhile, see `ideas.ts`).
    const hidden = coveredStarts([], false, this.#host.mailConnected());
    const live = hidden.size === 0 ? stored : stored.filter((idea) => !(idea.basis.some((each) => each.kind === "start") && hidden.has(idea.storyKey)));
    const keys = new Set<string>();
    const kept = live
      .filter((idea) => idea.basis.some((each) => each.kind === "start") || (!keys.has(idea.storyKey) && keys.add(idea.storyKey)))
      .slice(0, IDEAS_WIRE_MAX);
    const ideas: IdeaWire[] = kept.map(wireIdea).filter((idea) => ideaWireSchema.safeParse(idea).success);
    const { generating, nextAt } = await this.#host.desk.status();
    return {
      type: "ideas",
      ...(requestId === undefined ? {} : { requestId }),
      store: this.#host.marker(),
      generating,
      ...(nextAt === undefined ? {} : { nextAt }),
      ideas,
    };
  }
}
