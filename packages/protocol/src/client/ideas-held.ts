// The person's ideas as a client holds them (docs/specs/client-protocol/v1.md, rules 493 to 503): the live list your Sylo last told, whole, and the two ops
// (a state change and a rating), each answered once (one answered `no_keys` goes again once, with keys). The session owns one and hands it frames; a screen reads what it
// holds. The words of an idea are plain text and are held exactly as they came: nothing here parses, links or trims them.

import { encodeClientFrame, FrameError } from "./codec.ts";
import { IDEAS_MINOR, type IdeaResultFrame, type IdeasFrame, type ideaRateOps, type ideaStateOps } from "./frames.ts";
import { HeldOps } from "./held-ops.ts";
import type { IdeaWire } from "./ideas.ts";
import type { ChatEvent } from "./session.ts";

/**
 * Where a client's list of ideas stands. `idle`: no screen asked for it. `offline`: no connection is open. `unavailable`: the connection's Sylo
 * has no ideas, an older one's. `locked`: your Sylo holds no keys, and the list comes once a device brings them. `busy`: your Sylo refused the
 * list for now. `loading`: the list is on its way and nothing is held. `ready`: the ideas held are what your Sylo last told.
 */
export type IdeasStatus = "idle" | "offline" | "unavailable" | "locked" | "busy" | "loading" | "ready";

/** What a screen of the person's ideas renders: read again after each `ideas` event. */
export interface IdeasView {
  readonly status: IdeasStatus;
  /** Best first, as your Sylo last told them. */
  readonly ideas: readonly IdeaWire[];
  /** A round of ideas is going now. */
  readonly generating: boolean;
  /** When the next round may begin, in milliseconds, as your Sylo last said; undefined before it has said. */
  readonly nextAt: number | undefined;
  /** When the list held was last told, in milliseconds on this device's clock; undefined until it was. */
  readonly readAt: number | undefined;
  /** The ops sent and not yet answered. */
  readonly ops: ReadonlySet<string>;
}

/**
 * What became of an op this device made. `done` and `refused` are your Sylo's answer. `offline`: it wasn't sent, or its connection closed first.
 * `unsupported`: the connection's Sylo has no ideas.
 */
export interface IdeaOpResult {
  readonly opId: string;
  readonly outcome: "done" | "refused" | "offline" | "unsupported";
  readonly code?: string;
}

/** What the session tells of the person's ideas (`ChatEvent` lists each). */
export type IdeasEvent = Extract<ChatEvent, { readonly kind: "ideas" | "idea_result" }>;

/** What the session lends its ideas: the connection as it stands, ids, the clock, and where frames and events go. */
export interface IdeasLink {
  readonly open: () => boolean;
  readonly minor: () => number;
  readonly newId: () => string;
  readonly now: () => number;
  readonly send: (wire: string) => void;
  readonly tell: (event: IdeasEvent) => void;
  /** Signs a session first where the connection's Sylo needs one for what is asked next. */
  readonly signIfNeeded: () => void;
  /** How many sessions this connection has sent: what an op held for keys is told by. */
  readonly sessions: () => number;
}

/** The ideas a client holds and what it asked of them. */
export class HeldIdeas {
  readonly #link: IdeasLink;
  #store: string | undefined;
  #ideas: readonly IdeaWire[] = [];
  #generating: boolean = false;
  #nextAt: number | undefined;
  #readAt: number | undefined;
  #wanted: boolean = false;
  #listed: boolean = false;
  #locked: boolean = false;
  #busy: boolean = false;
  #listRequest: string | undefined;
  readonly #ops: HeldOps;

  constructor(link: IdeasLink) {
    this.#link = link;
    this.#ops = new HeldOps(link.now);
  }

  /** Whether your Sylo takes the ideas on this connection: it is open, and its `welcome` said the minor that added them. */
  get takes(): boolean {
    return this.#link.open() && this.#link.minor() >= IDEAS_MINOR;
  }

  view(): IdeasView {
    return {
      status: this.#status(),
      ideas: this.#ideas,
      generating: this.#generating,
      nextAt: this.#nextAt,
      readAt: this.#readAt,
      ops: this.#ops.ids,
    };
  }

  #status(): IdeasStatus {
    if (!this.#wanted) {
      return "idle";
    }
    if (!this.#link.open()) {
      return "offline";
    }
    if (this.#link.minor() < IDEAS_MINOR) {
      return "unavailable";
    }
    if (this.#locked) {
      return "locked";
    }
    if (this.#busy) {
      return "busy";
    }
    return this.#listed ? "ready" : "loading";
  }

  /** A screen shows the ideas: they are asked for now, which is also what lets your Sylo begin a round. */
  list(): void {
    this.#wanted = true;
    this.#busy = false;
    if (this.takes && this.#listRequest === undefined) {
      this.#link.signIfNeeded();
      this.#askList();
    }
    this.#link.tell({ kind: "ideas" });
  }

  /** No screen shows the ideas any more: the list held is let go. Ops on their way stay. */
  forget(): void {
    this.#wanted = false;
    this.#listRequest = undefined;
    this.#clear();
    this.#link.tell({ kind: "ideas" });
  }

  /** The person takes an idea up in the conversation, turns it down, or brings either back. */
  setState(opId: string, idea: string, state: (typeof ideaStateOps)[number]): void {
    this.#op(opId, { type: "idea_state", opId, idea, state });
  }

  /** A thumb up or down on an idea, or taking it back. */
  rate(opId: string, idea: string, rating: (typeof ideaRateOps)[number]): void {
    this.#op(opId, { type: "idea_rate", opId, idea, rating });
  }

  #op(opId: string, frame: Parameters<typeof encodeClientFrame>[0]): void {
    if (this.#ops.has(opId)) {
      return;
    }
    if (!this.#link.open()) {
      this.#link.tell({ kind: "idea_result", opId, outcome: "offline" });
      return;
    }
    if (!this.takes) {
      this.#link.tell({ kind: "idea_result", opId, outcome: "unsupported" });
      return;
    }
    let wire: string;
    try {
      wire = encodeClientFrame(frame);
    } catch (error) {
      if (!(error instanceof FrameError)) {
        throw error;
      }
      this.#link.tell({ kind: "idea_result", opId, outcome: "refused", code: "malformed" });
      return;
    }
    this.#link.signIfNeeded();
    this.#ops.add(opId, wire, this.#link.sessions());
    this.#link.send(wire);
    this.#link.tell({ kind: "ideas" });
  }

  /**
   * Your Sylo's `ideas`: the answer to the list asked for last, or a telling after a change. A telling is taken only while a screen wants the
   * ideas and the list has been read, and one that comes with another store's drops all that is held; any other answer is dropped.
   */
  ideasFrame(frame: IdeasFrame): void {
    if (frame.requestId !== undefined) {
      if (frame.requestId !== this.#listRequest) {
        return;
      }
      this.#listRequest = undefined;
      this.#locked = frame.code === "no_keys";
      this.#busy = frame.code !== undefined && frame.code !== "no_keys";
    } else if (!this.#wanted || frame.code !== undefined) {
      return;
    }
    if (frame.store !== undefined) {
      if (this.#store !== undefined && this.#store !== frame.store) {
        this.#clear();
      }
      this.#store = frame.store;
      this.#ideas = [...frame.ideas];
      this.#generating = frame.generating;
      this.#nextAt = frame.nextAt;
      this.#listed = true;
      this.#readAt = this.#link.now();
    }
    this.#link.tell({ kind: "ideas" });
  }

  /** The answer to an op this connection sent; one it didn't send, or already had answered, is dropped. */
  resultFrame(frame: IdeaResultFrame): void {
    // Your Sylo asks the devices for a session after a `no_keys`: the op goes once more with its keys.
    const answer = this.#ops.answered(frame.opId, frame.code, this.#link.sessions());
    if (answer.kind === "again") {
      this.#link.send(answer.wire);
    }
    if (answer.kind !== "told") {
      return;
    }
    const { type: _, ...result } = frame;
    this.#link.tell({ kind: "idea_result", ...result });
    this.#link.tell({ kind: "ideas" });
  }

  /** Keys may have come: the ops answered `no_keys` go again once, and a list refused for want of them is asked for again when your Sylo wakes. */
  keysMayHaveCome(how: "session" | "awake"): void {
    if (this.takes) {
      for (const wire of this.#ops.resend()) {
        this.#link.send(wire);
      }
    }
    if (how === "awake" && this.takes && this.#wanted && this.#locked && this.#listRequest === undefined) {
      this.#locked = false;
      this.#askList();
    }
  }

  /** After a `welcome`: nothing is held as read on the new connection, and a Sylo that takes no ideas has none this client may show. */
  welcomed(): void {
    this.#locked = false;
    this.#busy = false;
    this.#listRequest = undefined;
    if (this.#link.minor() < IDEAS_MINOR) {
      this.#clear();
      this.#store = undefined;
    }
    if (this.#wanted) {
      if (this.takes) {
        this.#askList();
      }
      this.#link.tell({ kind: "ideas" });
    }
  }

  /** An op that has waited for keys too long is told as refused (called as each input ends). */
  giveUp(): void {
    for (const opId of this.#ops.lapsed()) {
      this.#link.tell({ kind: "idea_result", opId, outcome: "refused", code: "no_keys" });
    }
  }

  /** The connection closed: a list on its way went with it, and each op not yet answered is told `offline` (none is sent again). */
  disconnected(): void {
    for (const opId of this.#ops.drain()) {
      this.#link.tell({ kind: "idea_result", opId, outcome: "offline" });
    }
    this.#listRequest = undefined;
    if (this.#wanted) {
      this.#link.tell({ kind: "ideas" });
    }
  }

  #askList(): void {
    this.#listRequest = this.#link.newId();
    this.#link.send(encodeClientFrame({ type: "ideas_list", requestId: this.#listRequest }));
  }

  #clear(): void {
    this.#ideas = [];
    this.#generating = false;
    this.#nextAt = undefined;
    this.#listed = false;
  }
}
