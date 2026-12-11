// Paying from the card store as a client holds it (docs/specs/client-protocol/v1.md, rules 655 to 664): each payment request open, approved or
// paying as your Sylo last said it, the held request your Sylo relays to the device whose approval it took, and the stop. A full device's
// approval or decline is sent again after each sync that still shows its request open; its answer to a held request goes once, and never again.
// The session owns one and hands it frames. Nothing here holds a card: an approval, an action object and a processor's answer are opaque. A
// companion holds none of that, only what waits on the person's phone (rule 747).

import { encodeClientFrame } from "./codec.ts";
import {
  PAY_MINOR,
  PAY_WAITING_MINOR,
  type PayAnswerFrame,
  type PayFailedFrame,
  type PayFrame,
  type PayRefusedFrame,
  type PayRequestFrame,
  type PayStopFrame,
  type PayWaitingFrame,
} from "./frames.ts";
import type { ChatEvent } from "./session.ts";

/** What the session tells of payments (`ChatEvent` lists each). */
export type PayEvent = Extract<
  ChatEvent,
  { readonly kind: "pay" | "pay_gone" | "pay_request" | "pay_refused" | "pay_stop" | "pay_sent" | "pay_waiting" | "pay_waiting_gone" }
>;

/** The processor's answer as a device's core rewrote it (rule 660): its status, the headers kept, and its body in base64url, absent when empty. */
export type PayAnswer = Pick<PayAnswerFrame, "status" | "headers" | "body">;

/** Whether payments are stopped, as your Sylo last said (rule 662), and the person's own word on this device not yet shown by one. */
export interface PayStopView {
  /** As the latest `pay_stop` said; undefined before one came. */
  readonly on: boolean | undefined;
  readonly at: number | undefined;
  /** What this device asked for and your Sylo hasn't said back yet: it goes again after each sync until a `pay_stop` shows it. */
  readonly wanted: boolean | undefined;
}

/** What the session lends its payments: the connection as it stands, whether it is a companion's, and where frames and events go. */
export interface PayLink {
  readonly open: () => boolean;
  readonly minor: () => number;
  readonly companion: () => boolean;
  readonly send: (wire: string) => void;
  readonly tell: (event: PayEvent) => void;
}

/** The states the sync holds a request in (rule 655): any other is an end, and a request that ended never opens again (rule 661). */
const LIVE: ReadonlySet<string> = new Set(["open", "approved", "paying"]);

export class HeldPays {
  readonly #link: PayLink;
  readonly #requests = new Map<string, PayFrame>();
  /** On a companion's connection, the requests that wait on the person's phone (rule 747), by request id. */
  readonly #waiting = new Map<string, PayWaitingFrame>();
  /** The held requests your Sylo sent this device while their payment is paying (rule 659), by request id. */
  readonly #held = new Map<string, PayRequestFrame>();
  /** This device's approval or decline of a request still open, sent again after each sync that shows it open (rule 658). */
  readonly #replies = new Map<string, string>();
  /** The requests this device answered or failed: never again, a reconnect included (rule 660). */
  readonly #answered = new Set<string>();
  /** An answer made while no connection was open: it goes on the next one, once. */
  readonly #unsent = new Map<string, string>();
  readonly #announced = new Set<string>();
  #stop: { readonly on: boolean; readonly at: number } | undefined;
  #wantedStop: boolean | undefined;

  constructor(link: PayLink) {
    this.#link = link;
  }

  /** Whether this connection takes payments: open, minor 54 or more, and a full device's, never a companion's (rule 663). */
  get takes(): boolean {
    return this.#link.open() && this.#link.minor() >= PAY_MINOR && !this.#link.companion();
  }

  get requests(): ReadonlyMap<string, PayFrame> {
    return this.#requests;
  }

  get held(): ReadonlyMap<string, PayRequestFrame> {
    return this.#held;
  }

  get waiting(): ReadonlyMap<string, PayWaitingFrame> {
    return this.#waiting;
  }

  get stop(): PayStopView {
    return { on: this.#stop?.on, at: this.#stop?.at, wanted: this.#wantedStop };
  }

  /** The person's yes: the action object and approval this device signed, base64url (rule 657). Sent again after each sync while it's open. */
  approve(requestId: string, action: string, approval: string): void {
    this.#reply(requestId, "approve", () => encodeClientFrame({ type: "pay_approve", requestId, action, approval }));
  }

  /** The person closed the card without paying (rule 657). */
  decline(requestId: string): void {
    this.#reply(requestId, "decline", () => encodeClientFrame({ type: "pay_decline", requestId }));
  }

  #reply(requestId: string, frame: "approve" | "decline", wire: () => string): void {
    if (!this.#link.companion() && this.#requests.get(requestId)?.state === "open") {
      let encoded: string;
      try {
        encoded = wire();
      } catch {
        this.#link.tell({ kind: "pay_sent", requestId, frame, outcome: "malformed" });
        return;
      }
      this.#replies.set(requestId, encoded);
      if (this.takes) {
        this.#link.send(encoded);
      }
      this.#link.tell({ kind: "pay_sent", requestId, frame, outcome: this.takes ? "sent" : "held" });
      return;
    }
    this.#link.tell({ kind: "pay_sent", requestId, frame, outcome: this.#link.companion() ? "unsupported" : "closed" });
  }

  /** What this device's core gave for the held request: the processor's answer (rule 660). Once for a request, whatever it was. */
  answer(requestId: string, answer: PayAnswer): void {
    const { status, headers, body } = answer;
    this.#once(requestId, "answer", () =>
      encodeClientFrame({ type: "pay_answer", requestId, status, headers, ...(body === undefined ? {} : { body }) } satisfies PayAnswerFrame),
    );
  }

  /**
   * The core refused the held request before sending (`sent` false, its code), or the card may have gone (`sent` true): `outcome_unknown`, or
   * the core's code for an answer it refused, which a connection below minor 65 takes only as `outcome_unknown` (rule 660).
   */
  fail(requestId: string, code: string, sent: boolean): void {
    this.#once(requestId, "failed", () => {
      const told = sent && this.#link.minor() < PAY_WAITING_MINOR ? "outcome_unknown" : code;
      return encodeClientFrame({ type: "pay_failed", requestId, code: told, sent } satisfies PayFailedFrame);
    });
  }

  #once(requestId: string, frame: "answer" | "failed", wire: () => string): void {
    if (this.#link.companion() || this.#answered.has(requestId) || !this.#held.has(requestId)) {
      this.#link.tell({ kind: "pay_sent", requestId, frame, outcome: this.#link.companion() ? "unsupported" : "closed" });
      return;
    }
    // Counted as answered before anything else: whatever happens to the frame, this device never answers the request again.
    this.#answered.add(requestId);
    this.#held.delete(requestId);
    let encoded: string;
    try {
      encoded = wire();
    } catch {
      encoded = encodeClientFrame({ type: "pay_failed", requestId, code: "outcome_unknown", sent: true });
    }
    if (this.takes) {
      this.#link.send(encoded);
    } else {
      this.#unsent.set(requestId, encoded);
    }
    this.#link.tell({ kind: "pay_sent", requestId, frame, outcome: this.takes ? "sent" : "held" });
  }

  /**
   * One tap stops your Sylo paying, or lets it pay again (rule 662): `true` from any connection, `false` from a full device alone. Held and
   * sent again after each sync until a `pay_stop` shows it, so a stop tapped offline still goes.
   */
  setStop(on: boolean): void {
    if (!on && this.#link.companion()) {
      this.#link.tell({ kind: "pay_sent", frame: "stop", outcome: "unsupported" });
      return;
    }
    this.#wantedStop = on;
    const sends = this.#link.open() && this.#link.minor() >= PAY_MINOR;
    if (sends) {
      this.#link.send(encodeClientFrame({ type: "pay_stop_set", on }));
    }
    this.#link.tell({ kind: "pay_sent", frame: "stop", outcome: sends ? "sent" : "held" });
  }

  payFrame(frame: PayFrame): void {
    if (this.#link.companion()) {
      return;
    }
    this.#announced.add(`pay ${frame.requestId}`);
    if (LIVE.has(frame.state)) {
      this.#requests.set(frame.requestId, frame);
    } else {
      this.#requests.delete(frame.requestId);
      this.#held.delete(frame.requestId);
      this.#unsent.delete(frame.requestId);
    }
    if (frame.state !== "open") {
      this.#replies.delete(frame.requestId);
    }
    this.#link.tell({ kind: "pay", request: frame });
  }

  payRequestFrame(frame: PayRequestFrame): void {
    if (this.#link.companion()) {
      return;
    }
    this.#announced.add(`held ${frame.requestId}`);
    // The sync holds it again while it pays (rule 659): one this device answered is never answered again, and is not told.
    if (this.#answered.has(frame.requestId)) {
      return;
    }
    this.#held.set(frame.requestId, frame);
    this.#link.tell({ kind: "pay_request", request: frame });
  }

  payRefusedFrame(frame: PayRefusedFrame): void {
    // The request stays open and the person may approve again (rule 658): the approval refused is never sent again.
    this.#replies.delete(frame.requestId);
    this.#link.tell({ kind: "pay_refused", requestId: frame.requestId, code: frame.code });
  }

  /** A companion's word of a request that waits on the person's phone (rule 747); a full device holds the request itself and drops this. */
  payWaitingFrame(frame: PayWaitingFrame): void {
    if (!this.#link.companion()) {
      return;
    }
    this.#announced.add(`waiting ${frame.requestId}`);
    if (LIVE.has(frame.state)) {
      this.#waiting.set(frame.requestId, frame);
      this.#link.tell({ kind: "pay_waiting", request: frame });
    } else if (this.#waiting.delete(frame.requestId)) {
      this.#link.tell({ kind: "pay_waiting_gone", requestId: frame.requestId });
    }
  }

  payStopFrame(frame: PayStopFrame): void {
    this.#stop = { on: frame.on, at: frame.at };
    if (this.#wantedStop === frame.on) {
      this.#wantedStop = undefined;
    }
    this.#link.tell({ kind: "pay_stop", on: frame.on, at: frame.at });
  }

  /** A `welcome` opened the connection: the sync names again what is held, and an answer made while none was open goes now, once. */
  welcomed(): void {
    this.#announced.clear();
    // A companion's connection has no sync barrier to wait for: its stop goes again at once.
    if (this.#link.companion() && this.#wantedStop !== undefined && this.#link.minor() >= PAY_MINOR) {
      this.#link.send(encodeClientFrame({ type: "pay_stop_set", on: this.#wantedStop }));
    }
    if (!this.takes) {
      return;
    }
    for (const wire of this.#unsent.values()) {
      this.#link.send(wire);
    }
    this.#unsent.clear();
  }

  /** The sync is over: what it didn't name ended while this device was away (rule 39); replies and the stop still unshown go again. */
  synced(): void {
    for (const requestId of [...this.#requests.keys()]) {
      if (!this.#announced.has(`pay ${requestId}`)) {
        this.#requests.delete(requestId);
        this.#replies.delete(requestId);
        this.#link.tell({ kind: "pay_gone", requestId });
      }
    }
    for (const requestId of [...this.#held.keys()]) {
      if (!this.#announced.has(`held ${requestId}`)) {
        this.#held.delete(requestId);
      }
    }
    for (const requestId of [...this.#waiting.keys()]) {
      if (!this.#announced.has(`waiting ${requestId}`)) {
        this.#waiting.delete(requestId);
        this.#link.tell({ kind: "pay_waiting_gone", requestId });
      }
    }
    if (this.takes) {
      for (const wire of this.#replies.values()) {
        this.#link.send(wire);
      }
    }
    const wanted = this.#wantedStop;
    if (wanted !== undefined && wanted !== this.#stop?.on && this.#link.open() && this.#link.minor() >= PAY_MINOR) {
      this.#link.send(encodeClientFrame({ type: "pay_stop_set", on: wanted }));
    }
  }
}
