// Your Sylo's greeting in the object (client protocol, rules 213 to 221): a device's `greet` and its answer, which reads who is new from the
// conversation and the marker when it comes, and the facts the greeting's instruction says, read when its turn starts. The marker of where it
// stands lives in this object's own storage, outside what it seals: a state and a count, never a word, so it holds for every device and every
// reinstall. The turns run the greeting itself.

import { type GreetingEnd, type GreetingMarker, keptGreeting } from "@sylo/loop/greeting";
import type { KeptValues } from "@sylo/loop/reaction-turns";
import { MAX_NOTES, type NoteStore } from "@sylo/loop/store";
import type { GreetingFacts, GreetingHost } from "@sylo/loop/turns";
import { type GreetFrame, ONBOARDING_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { type Log, logEvent } from "./log.ts";
import { seededKept } from "./mepedia-seed.ts";

export interface GreetingDeskHost {
  /** This object's own storage, where the marker is kept: plain, written at once. */
  readonly kept: KeptValues;
  /** Whether the conversation and the notes can be read now: always for a plaintext Sylo, and for a sealed one while it holds a session's keys. */
  readonly ready: () => boolean;
  /**
   * Whether what this storage holds is all the person has: no backend to read a history back from, or one read back or found empty. False
   * for a storage that was lost and whose history couldn't be read back yet, where what the person had is unknown.
   */
  readonly historyOwn: () => boolean;
  /** Whether the conversation has never held a message, in any thread. */
  readonly conversationEmpty: () => Promise<boolean>;
  /** Whether a model is configured. */
  readonly hasModel: () => boolean;
  /** How many of the person's accounts are connected: records held, never what they say. */
  readonly accounts: () => number;
  readonly notes: Pick<NoteStore, "list" | "keptAmong">;
  readonly sendTo: (socket: WebSocket, frame: ServerFrame) => void;
  /** Asks the person's devices for a session. */
  readonly rekey: () => void;
  /** A greeting may start: the turns start it once nothing else waits. */
  readonly start: () => void;
  /** The minor the connection speaks, which decides whether its greeting is a turn or the server's fixed opening (rule 286). */
  readonly minorOf: (socket: WebSocket) => number;
  /** Whether the connection speaks `opening_place`: the opening then asks where the person is based, in the modes that do. */
  readonly speaksPlace: (socket: WebSocket) => boolean;
  /** The guided start in the conversation (rules 284 to 296): the opening it says in place of a greeting turn. */
  readonly onboarding: { readonly begin: (placeSpoken: boolean) => Promise<void> };
  /** Where events go: Workers Logs, and your Sylo's record. Workers Logs alone when absent. */
  readonly log?: Log;
}

export class GreetingDesk implements GreetingHost {
  readonly #host: GreetingDeskHost;
  readonly #marker: GreetingMarker;
  readonly #log: Log;
  /** The latest `greet` sent while no keys were held, answered once a session brings them (rule 215). */
  #pending: { readonly socket: WebSocket; readonly frame: GreetFrame; readonly started?: () => void } | undefined;

  constructor(host: GreetingDeskHost) {
    this.#host = host;
    this.#marker = keptGreeting(host.kept);
    this.#log = host.log ?? logEvent;
  }

  /**
   * A device asks for the greeting (rule 213): answered on its connection alone, or held until keys come. `started` is told once it is known to start
   * work, so the device it came from is noted only for a frame that did.
   */
  async greet(socket: WebSocket, frame: GreetFrame, started?: () => void): Promise<void> {
    if (!this.#host.ready()) {
      this.#pending = { socket, frame, ...(started === undefined ? {} : { started }) };
      this.#host.rekey();
      return;
    }
    // A connection of minor 24 or more is greeted in the server's own fixed words, which need no model (rules 215 and 286).
    const scripted = this.#host.minorOf(socket) >= ONBOARDING_MINOR;
    const answer = this.#marker.ask({
      conversationEmpty: await this.#host.conversationEmpty(),
      historyOwn: this.#host.historyOwn(),
      hasModel: scripted || this.#host.hasModel(),
    });
    this.#log("greeting.asked", { outcome: answer.outcome, code: answer.outcome === "refused" ? answer.code : undefined, scripted });
    this.#host.sendTo(socket, { type: "greeting_result", opId: frame.opId, ...answer });
    if (answer.outcome !== "started") {
      return;
    }
    started?.();
    if (scripted) {
      await this.#opening(this.#host.speaksPlace(socket));
    } else {
      this.#host.start();
    }
  }

  /**
   * The opening for a connection of minor 24 or more (rule 286): no greeting turn is written, so the marker goes from asked to written at
   * once, and the guided start takes over, saying its beats as soon as it can.
   */
  async #opening(placeSpoken: boolean): Promise<void> {
    this.#marker.begin();
    this.#marker.ended("written");
    this.#log("greeting.ended", { end: "scripted", turns: this.#marker.mark()?.turns ?? 0 });
    await this.#host.onboarding.begin(placeSpoken);
  }

  /** Keys came: a `greet` held for them is answered now, on the connection that sent it if it is still open. */
  async keysCame(): Promise<void> {
    const pending = this.#pending;
    this.#pending = undefined;
    if (pending !== undefined) {
      await this.greet(pending.socket, pending.frame, pending.started);
    }
  }

  asked(): boolean {
    return this.#marker.asked();
  }

  /** Forgets where the greeting stands (the staging reset). */
  forget(): void {
    this.#marker.forget();
    this.#log("greeting.ended", { end: "forgotten", turns: 0 });
  }

  /** Counts alone, read now: the accounts held, the notes kept and those of them an import brought in. Rejects without keys. */
  async facts(): Promise<GreetingFacts> {
    const notes = await this.#host.notes.list({ limit: MAX_NOTES });
    return {
      accounts: this.#host.accounts(),
      notes: Math.max(0, notes.length - (await seededKept(this.#host.kept, { notes: this.#host.notes })).notes),
      imported: notes.filter((note) => note.batch !== undefined).length,
    };
  }

  begin(): void {
    this.#marker.begin();
  }

  dropped(): void {
    this.#marker.dropped();
    this.#log("greeting.ended", { end: "dropped", turns: this.#marker.mark()?.turns ?? 0 });
  }

  ended(end: GreetingEnd): void {
    this.#marker.ended(end);
    this.#log("greeting.ended", { end, turns: this.#marker.mark()?.turns ?? 0 });
  }
}
