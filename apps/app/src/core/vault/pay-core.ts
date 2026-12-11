// Paying from this device's card store (client protocol, rules 655 to 664; crypto objects spec, rules 152 to 161). Each payment request your
// Sylo opens becomes a card's state, written from the request alone: the merchant and amount as the box read them, never words of your
// Sylo's. At the person's yes the code they typed goes into the crypto core at once, the device makes the purchase's action object for the
// card they picked and signs it with its biometric key; once your Sylo takes that approval it relays the one request the box held back, and
// this device's core sends it, with the card, to the recogniser's exact host, once. What goes to your Sylo is the action, the approval and
// the processor's answer as the core rewrote it: never the card, its code, or which card it was. While payments are stopped, nothing is signed.

import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { recognisers as builtRecognisers, isPaymentAddress, isTokenRecogniser, type Recogniser } from "@sylo/protocol/box/recognisers";
import type { PayFrame, PayRequestFrame } from "@sylo/protocol/client/frames";
import type { PayAnswer, PayStopView } from "@sylo/protocol/client/pay-held";
import type { PayEvent } from "../chat/store.ts";
import { appLog } from "../diagnostics/app-log.ts";
import type { CardKeys, CardPaid, HeldCode, PaymentRequest } from "./card-keys.ts";
import type { CardStore, CardView } from "./card-store.ts";
import { hostOf } from "./items.ts";
import type { Answer } from "./keys.ts";
import { paySheetClock, sheetLog } from "./pay-sheet-clock.ts";

/** What the payments need of the chat: the session's requests, the held requests, the stop, and what this device sends (core/chat/store.ts). */
export interface PayChat {
  readonly pays: ReadonlyMap<string, PayFrame>;
  readonly payRequests: ReadonlyMap<string, PayRequestFrame>;
  readonly payStop: PayStopView;
  approvePay(requestId: string, action: string, approval: string): void;
  declinePay(requestId: string): void;
  answerPay(requestId: string, answer: PayAnswer): void;
  failPay(requestId: string, code: string, sent: boolean): void;
  setPayStop(on: boolean): void;
  onPays(listener: (event: PayEvent) => void): () => void;
}

/**
 * Where a payment card stands: waiting for the person (`open`); the biometric check up (`checking`); the approval on its way (`sent`); taken,
 * the box getting the request (`approved`); the request with this device, or sent by its core (`paying`); then how it ended as your Sylo said
 * it (`paid`; `submitted`, at a token recogniser, where the shop charges later and nothing confirmed the amount; `refused`, `handed`, `failed`,
 * `declined`, `taken`, `ended`, `expired`, `stopped`), another device's approval taken (`elsewhere`: the card closes), or gone while this device
 * was away (`gone`).
 */
export type PayPhase =
  | "open"
  | "checking"
  | "sent"
  | "approved"
  | "paying"
  | "paid"
  | "submitted"
  | "refused"
  | "handed"
  | "failed"
  | "declined"
  | "taken"
  | "ended"
  | "expired"
  | "stopped"
  | "elsewhere"
  | "gone";

/**
 * Why Pay with a card isn't offered, though taking over always is (rule 656): payments are stopped (`stopped`); this device checks with
 * nothing (`no_check`); it holds no card (`no_cards`); its build knows no recogniser of that name for that host (`processor`); or it can't
 * send a card or read its store now (`unavailable`).
 */
export type PayWithheld = "stopped" | "no_check" | "no_cards" | "processor" | "unavailable";

/**
 * What went wrong with the person's last tap: the check dismissed (`cancelled`) or not set up (`no_check`), the code not 3 or 4 digits
 * (`code`), the card gone from the store (`gone`), the request lapsed (`expired`) or no longer open (`closed`), payments stopped meanwhile
 * (`stopped`), your Sylo refusing the approval (`refused`), or the core making none (`unavailable`).
 */
export type PayProblem = "cancelled" | "no_check" | "code" | "gone" | "expired" | "closed" | "stopped" | "refused" | "unavailable";

export interface PayCard {
  readonly requestId: string;
  readonly runId: string;
  readonly phase: PayPhase;
  /** The merchant as the card names it: the top-level page's host, and its registrable domain. */
  readonly site: string;
  readonly merchant: string;
  /** In the currency's minor units, as the box read it at the control that pays. */
  readonly amount: number;
  /**
   * Who stands behind the amount (client protocol, rule 753): `processor`, where this device's core checks it against the processor's own
   * request; `page`, at a token recogniser, where it is the checkout's total alone and nothing checks what the shop charges.
   */
  readonly amountFrom: "processor" | "page";
  /** The request this one follows, for the same purchase: the processor asked for the card again (rule 755). */
  readonly follows?: string;
  /**
   * How many times the task offered this checkout, from 1 (rule 1001): the same request is told again each time, so a sheet the person put away comes back when
   * the count moves past the one they put it away at.
   */
  readonly asked: number;
  /** Whether the Chrome the task works in is connected (rule 1001): `away` pauses Pay, and the request ends on its own if the link does not come back. */
  readonly link: "up" | "away";
  /** When the earlier purchase this one repeats ended (epoch milliseconds), as your Sylo knows it (rule 1001): every device says it is a second payment. */
  readonly repeat?: number;
  readonly currency: string;
  readonly ship?: string;
  readonly expires: number;
  /** The cards Pay with a card offers, from their labels alone; empty with `withheld` saying why. */
  readonly cards: readonly CardView[];
  readonly withheld?: PayWithheld;
  /** The card this device approved with, for the card's own words: never sent anywhere. */
  readonly picked?: string;
  /** Your Sylo's reason, with `handed` and `failed`. */
  readonly reason?: string;
  readonly problem?: PayProblem;
}

/** Whether payments are stopped for this device: your Sylo said so, or the person asked here and it hasn't said otherwise yet (rule 662). */
export interface PayStop {
  readonly on: boolean;
  /** The person's own word on this device, not yet said back by your Sylo. */
  readonly pending: boolean;
  readonly at: number | undefined;
}

export interface PayCoreInput {
  readonly chat: PayChat;
  readonly cards: CardStore;
  /** The recognisers this build has: a card goes only to a host one of them names (crypto objects spec, rule 156). */
  readonly recognisers?: readonly Recogniser[];
  readonly now?: () => number;
  readonly later?: (ms: number, run: () => void) => () => void;
}

/** The most cards held: the oldest finished ones go first. */
const MAX_CARDS = 32;
const ENDED: ReadonlySet<PayPhase> = new Set([
  "paid",
  "submitted",
  "refused",
  "handed",
  "failed",
  "declined",
  "taken",
  "ended",
  "expired",
  "stopped",
  "elsewhere",
  "gone",
]);
const SERVER_ENDS: ReadonlySet<string> = new Set(["paid", "submitted", "refused", "handed", "failed", "declined", "taken", "ended", "expired", "stopped"]);
const CODE = /^[0-9]{3,4}$/;
/** What the card says when no approval was signed, by why. */
const UNSIGNED: Readonly<Record<"cancelled" | "unavailable" | "refused", PayProblem>> = {
  cancelled: "cancelled",
  unavailable: "no_check",
  refused: "unavailable",
};

interface Held {
  frame: PayFrame;
  phase: PayPhase;
  problem?: PayProblem | undefined;
  picked?: string | undefined;
  /** The code the person typed, in the core: from their yes until the one send, or the card closing. */
  code?: HeldCode | undefined;
  action?: Uint8Array | undefined;
  approval?: Uint8Array | undefined;
  /** This device's core answered the held request: it never sends for it again. */
  answered?: boolean | undefined;
  cancelExpiry?: (() => void) | undefined;
}

const APPROVING: ReadonlySet<PayPhase> = new Set(["checking", "sent", "approved", "paying"]);

/** How long after a request reaches the device the card store is read again for it: after the sheet has come up, never in its way. */
export const REFRESH_AFTER_MS = 3000;

const LATER = (ms: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** Whether payments are stopped as this device must hold it: your Sylo said on, or the person asked here, until it reads them off (rule 662). */
export function stopOf(view: PayStopView): PayStop {
  return { on: view.on === true || view.wanted === true, pending: view.wanted !== undefined, at: view.at };
}

/** The request as the core's purchase is made from it and checked against (crypto objects spec, rules 154 and 155). */
function paymentRequest(frame: PayFrame): PaymentRequest {
  return {
    id: frame.requestId,
    run: frame.runId,
    merchant: frame.merchant,
    amount: frame.amount,
    currency: frame.currency,
    top: frame.top,
    recogniser: frame.recogniser,
    host: frame.host,
    expires: frame.expires,
    ...(frame.ship === undefined ? {} : { ship: frame.ship }),
  };
}

export class PayCore {
  readonly #chat: PayChat;
  readonly #cards: CardStore;
  readonly #recognisers: readonly Recogniser[];
  readonly #now: () => number;
  readonly #later: (ms: number, run: () => void) => () => void;
  readonly #held = new Map<string, Held>();
  readonly #listeners = new Set<() => void>();
  readonly #reads = new Set<() => void>();
  readonly #unsubscribe: readonly (() => void)[];
  #snapshot: readonly PayCard[] = [];
  #stop: PayStop;

  constructor(input: PayCoreInput) {
    this.#chat = input.chat;
    this.#cards = input.cards;
    this.#recognisers = input.recognisers ?? builtRecognisers;
    this.#now = input.now ?? Date.now;
    this.#later = input.later ?? LATER;
    this.#stop = stopOf(input.chat.payStop);
    this.#unsubscribe = [input.chat.onPays((event) => this.#heard(event)), input.cards.subscribe(() => this.#publish())];
    for (const frame of input.chat.pays.values()) {
      this.#request(frame);
    }
    for (const request of input.chat.payRequests.values()) {
      this.#paying(request);
    }
    this.#publish();
  }

  getSnapshot = (): readonly PayCard[] => this.#snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  card(requestId: string): PayCard | undefined {
    return this.#snapshot.find((card) => card.requestId === requestId);
  }

  /** Whether payments are stopped, as this device holds it. */
  get stop(): PayStop {
    return this.#stop;
  }

  /** One tap stops your Sylo paying; `false` lets it pay again (rule 662). */
  setStop(on: boolean): void {
    this.#chat.setPayStop(on);
  }

  /** Lets go of the chat and the store, and drops every code held. */
  dispose(): void {
    for (const unsubscribe of this.#unsubscribe) {
      unsubscribe();
    }
    for (const cancel of this.#reads) {
      cancel();
    }
    this.#reads.clear();
    for (const held of this.#held.values()) {
      held.cancelExpiry?.();
      this.#drop(held);
    }
    this.#held.clear();
    this.#listeners.clear();
  }

  /**
   * "Pay with a card": card `cardId` for request `requestId`, the code the person typed taken into the core at once, then the purchase's action
   * object made here and an approval of it signed with the biometric key (rules 656 and 657). Nothing goes while payments are stopped, on a
   * device without a biometric key, or for a processor this build doesn't know.
   */
  async approve(requestId: string, cardId: string, code: string): Promise<void> {
    const held = this.#open(requestId);
    const card = this.card(requestId);
    if (held === undefined || card === undefined) {
      return;
    }
    const keys = this.#cards.keys;
    const refusal = this.#refusal(card, cardId, code);
    if (refusal !== undefined || keys === undefined) {
      this.#problem(held, refusal ?? "unavailable");
      return;
    }
    this.#drop(held);
    let hold: HeldCode;
    try {
      // The one time the code passes through this code: into the core, which keeps it for the one send.
      hold = keys.holdCode(code);
    } catch {
      this.#problem(held, "unavailable");
      return;
    }
    const made = this.#cards.action(cardId, paymentRequest(held.frame), held.frame.expires);
    if (made === undefined || !made.ok) {
      hold.drop();
      appLog.record("pay.approve", { request: requestId, outcome: "refused", step: "action", code: made === undefined ? "gone" : made.code });
      this.#problem(held, made === undefined ? "gone" : "unavailable");
      return;
    }
    held.code = hold;
    await this.#sign(held, keys, cardId, made);
  }

  /** The approval of `made` signed with the biometric key at the person's yes, then sent: unless the request moved on or payments stopped. */
  async #sign(held: Held, keys: CardKeys, cardId: string, made: { readonly action: Uint8Array; readonly id: Uint8Array }): Promise<void> {
    const requestId = held.frame.requestId;
    held.phase = "checking";
    held.problem = undefined;
    this.#publish();
    const signed = await keys.approvePurchase({ id: made.id, exp: held.frame.expires, prompt: payPrompt(money(held.frame), hostOf(held.frame.top)) });
    // The check took its time: the request may have ended, another device's approval been taken, or payments stopped meanwhile.
    if (held.phase !== "checking") {
      this.#drop(held);
      return;
    }
    held.phase = "open";
    if (this.#stop.on) {
      this.#drop(held);
      this.#problem(held, "stopped");
      return;
    }
    if (!signed.ok) {
      this.#drop(held);
      appLog.record("pay.approve", { request: requestId, outcome: signed.reason, code: signed.reason === "refused" ? signed.code : undefined });
      this.#problem(held, UNSIGNED[signed.reason]);
      return;
    }
    held.action = made.action;
    held.approval = signed.approval;
    held.picked = cardId;
    held.phase = "sent";
    this.#publish();
    appLog.record("pay.approve", { request: requestId, outcome: "signed" });
    this.#chat.approvePay(requestId, encodeBase64url(made.action), encodeBase64url(signed.approval));
  }

  /** Why Pay with a card can't go for this card and code now, or undefined when it can. */
  #refusal(card: PayCard, cardId: string, code: string): PayProblem | undefined {
    if (this.#stop.on) {
      return "stopped";
    }
    if (card.withheld === "no_check") {
      return card.withheld;
    }
    if (card.withheld !== undefined) {
      return "unavailable";
    }
    if (!card.cards.some((offered) => offered.id === cardId)) {
      return "gone";
    }
    return CODE.test(code) ? undefined : "code";
  }

  /** The person closed the card without paying (rule 657): the code held, if any, is dropped. Whether it was open to be closed. */
  decline(requestId: string): boolean {
    const held = this.#open(requestId);
    if (held === undefined) {
      return false;
    }
    this.#drop(held);
    held.phase = "declined";
    held.problem = undefined;
    this.#publish();
    this.#chat.declinePay(requestId);
    return true;
  }

  /** A finished card the screen let go of: forgotten here. */
  dismiss(requestId: string): void {
    const held = this.#held.get(requestId);
    if (held !== undefined && ENDED.has(held.phase)) {
      held.cancelExpiry?.();
      this.#held.delete(requestId);
      this.#publish();
    }
  }

  #open(requestId: string): Held | undefined {
    const held = this.#held.get(requestId);
    if (held === undefined || held.phase !== "open") {
      return undefined;
    }
    if (this.#now() >= held.frame.expires) {
      this.#end(held, "expired");
      this.#publish();
      return undefined;
    }
    return held;
  }

  /** A request this device had not held, or the task asking again, is a new first hop of the sheet's timing. */
  #noticed(frame: PayFrame, held: Held | undefined): void {
    const live = frame.state === "open" || frame.state === "approved" || frame.state === "paying";
    if (held === undefined ? live : (frame.asked ?? 1) > (held.frame.asked ?? 1)) {
      this.#received(frame);
    }
  }

  /** A request, or the task asking again, reached this device: the first hop of the sheet's timing (the log says when, `wanted` and `shown` follow). */
  #received(frame: PayFrame): void {
    const asked = frame.asked ?? 1;
    paySheetClock.received(frame.requestId, asked);
    sheetLog({ step: "received", request: frame.requestId, asked, state: frame.state });
  }

  /** Whether an approval is on its way: the person has pressed Pay for a request that has not ended. */
  #approving(): boolean {
    return [...this.#held.values()].some((held) => APPROVING.has(held.phase));
  }

  /** The card store read again in `ms`: held back so the JavaScript thread is the sheet's first. */
  #readCardsAfter(ms: number): void {
    const cancel = this.#later(ms, () => {
      this.#reads.delete(cancel);
      // not under an approval on its way: the cards the person picked from are the ones that pay (the next request, or the next launch, reads them again)
      if (!this.#approving()) {
        void this.#cards.refresh();
      }
    });
    this.#reads.add(cancel);
  }

  #heard(event: PayEvent): void {
    switch (event.kind) {
      case "pay":
        this.#request(event.request);
        break;
      case "pay_gone": {
        const held = this.#held.get(event.requestId);
        if (held !== undefined && !ENDED.has(held.phase)) {
          this.#end(held, "gone");
        }
        break;
      }
      case "pay_request":
        this.#paying(event.request);
        break;
      case "pay_refused": {
        const held = this.#held.get(event.requestId);
        if (held !== undefined && held.phase === "sent") {
          // The approval is spent: the person types the code and approves again, or closes the card (rule 658).
          appLog.record("pay.approve", { request: event.requestId, outcome: "refused", code: event.code });
          this.#drop(held);
          held.phase = "open";
          held.problem = "refused";
        }
        break;
      }
      case "pay_stop":
        break;
      case "pay_sent": {
        const held = event.requestId === undefined ? undefined : this.#held.get(event.requestId);
        if (held !== undefined && event.frame === "approve" && held.phase === "sent" && (event.outcome === "closed" || event.outcome === "malformed")) {
          this.#drop(held);
          held.phase = "open";
          held.problem = "closed";
        }
        break;
      }
    }
    this.#stop = stopOf(this.#chat.payStop);
    this.#publish();
  }

  /** A request as your Sylo said it: a new one opens a card (and ends an older open one of the same task), a known one moves on. */
  #request(frame: PayFrame): void {
    const held = this.#held.get(frame.requestId);
    this.#noticed(frame, held);
    if (held === undefined) {
      if (frame.state === "open" || frame.state === "approved" || frame.state === "paying") {
        this.#opened(frame);
      }
      return;
    }
    held.frame = frame;
    if (ENDED.has(held.phase) || frame.state === "open") {
      return;
    }
    if (frame.state === "approved" || frame.state === "paying") {
      if (frame.mine === true) {
        held.phase = held.phase === "paying" ? "paying" : frame.state;
        held.problem = undefined;
      } else {
        // Another device's approval was taken: this one closes its card and drops the code it held (rule 658).
        this.#end(held, "elsewhere");
      }
      return;
    }
    if (SERVER_ENDS.has(frame.state)) {
      this.#end(held, frame.state as PayPhase);
    }
  }

  /** A request this device hadn't held: its card, ending an older open one of the same task, and closing itself when it lapses. */
  #opened(frame: PayFrame): void {
    const mine: PayPhase = frame.state === "approved" || frame.state === "paying" ? frame.state : "open";
    const held: Held = { frame, phase: frame.state === "open" || frame.mine === true ? mine : "elsewhere" };
    this.#held.set(frame.requestId, held);
    // The store read again, once the person has the sheet: a card kept on another device since is offered too, but the read is the JavaScript thread's work (a
    // round trip and the cards opened) and the sheet is what the person is waiting for (owner-pay-7: the sheet came up 4 to 6 s after the request reached the phone).
    this.#readCardsAfter(REFRESH_AFTER_MS);
    for (const other of this.#held.values()) {
      if (other !== held && other.frame.runId === frame.runId && !ENDED.has(other.phase)) {
        this.#end(other, "ended");
      }
    }
    held.cancelExpiry = this.#later(Math.max(0, frame.expires - this.#now()), () => {
      if (held.phase === "open" || held.phase === "checking") {
        this.#end(held, "expired");
        this.#publish();
      }
    });
    this.#trim();
  }

  /**
   * The held request your Sylo relayed for this device's approval (rule 659): checked against the recogniser this build has for the approval,
   * the host byte for byte, before the core sees it; then the core sends the card, once, and only the processor's answer goes back (rule 660).
   */
  #paying(request: PayRequestFrame): void {
    const held = this.#held.get(request.requestId);
    if (held?.answered === true) {
      return;
    }
    const { code, action, approval, picked } = held ?? {};
    if (held === undefined || code === undefined || action === undefined || approval === undefined || picked === undefined) {
      // No code held here any more (the app started again, or the card closed): nothing can be sent, and the person takes over.
      this.#fail(held, request.requestId, "no_code");
      return;
    }
    held.answered = true;
    held.phase = "paying";
    const recogniser = this.#recognisers.find((known) => known.id === held.frame.recogniser);
    if (recogniser === undefined || recogniser.host !== held.frame.host || !isPaymentAddress(recogniser, request.url)) {
      this.#fail(held, request.requestId, recogniser === undefined ? "wrong_recogniser" : "wrong_host");
      return;
    }
    const body = request.body === undefined ? new Uint8Array(0) : decodeBase64url(request.body);
    if (body === undefined) {
      this.#fail(held, request.requestId, "wrong_request");
      return;
    }
    const started = this.#now();
    let sending: Promise<Answer<CardPaid>> | undefined;
    try {
      sending = this.#cards.pay(picked, {
        action,
        approval,
        code,
        recogniser,
        request: { method: request.method, url: request.url, headers: request.headers, body },
        now: started,
      });
    } catch {
      // A call that threw may have sent: never tried again, the outcome unknown (crypto objects spec, rule 161).
      sending = Promise.resolve({ ok: true, sent: true });
    }
    // The send used the code up as it began, whatever it settles to; the approval and the action go with it.
    held.code = undefined;
    this.#drop(held);
    void this.#settled(held, request.requestId, sending, started);
  }

  /** The core's send, once it settles off the JavaScript thread, told to your Sylo; a send that rejected may have gone, so it counts as sent. */
  async #settled(held: Held, requestId: string, sending: Promise<Answer<CardPaid>> | undefined, started: number): Promise<void> {
    let paid: Answer<CardPaid> | undefined;
    try {
      paid = await sending;
    } catch {
      paid = { ok: true, sent: true };
    }
    this.#told(held, requestId, paid, this.#now() - started);
    this.#publish();
  }

  /** What the core's send came to, told to your Sylo once: the processor's answer, or the code nothing was sent for, or that it may have gone. */
  #told(held: Held, requestId: string, paid: Answer<CardPaid> | undefined, ms: number): void {
    if (paid === undefined) {
      this.#tellFailed(held, requestId, "card_gone", false, ms);
    } else if (!paid.ok) {
      this.#tellFailed(held, requestId, paid.code, false, ms);
    } else if (!paid.sent) {
      this.#tellFailed(held, requestId, "not_sent", false, ms);
    } else if (!("answer" in paid) || paid.answer === undefined) {
      // The card went and no answer came back to hand on, or one the core refused, told by its code: never sent again (rules 160 and 660).
      this.#tellFailed(held, requestId, "refused" in paid && paid.refused !== undefined ? paid.refused : "outcome_unknown", true, ms);
    } else {
      const { status, headers, body: answered } = paid.answer;
      appLog.record("pay.send", { request: requestId, outcome: "answered", status, ms });
      this.#chat.answerPay(requestId, {
        status,
        headers: headers.map(([name, value]) => [name, value]),
        ...(answered.length === 0 ? {} : { body: encodeBase64url(answered) }),
      });
    }
  }

  /** Nothing was sent for the held request: the code dropped, your Sylo told the core's code (rule 660). */
  #fail(held: Held | undefined, requestId: string, code: string): void {
    if (held !== undefined) {
      held.answered = true;
      held.code?.drop();
      held.code = undefined;
      this.#drop(held);
    }
    this.#tellFailed(held, requestId, code, false, 0);
    this.#publish();
  }

  #tellFailed(held: Held | undefined, requestId: string, code: string, sent: boolean, ms: number): void {
    appLog.record("pay.send", { request: requestId, outcome: sent ? "unknown" : "refused", code, ms, held: held !== undefined });
    this.#chat.failPay(requestId, code, sent);
  }

  /** Drops what an approval held: the code in the core, the action and the approval. */
  #drop(held: Held): void {
    held.code?.drop();
    held.code = undefined;
    held.action = undefined;
    held.approval = undefined;
  }

  #end(held: Held, phase: PayPhase): void {
    held.phase = phase;
    held.cancelExpiry?.();
    held.problem = undefined;
    this.#drop(held);
  }

  #problem(held: Held, problem: PayProblem): void {
    held.problem = problem;
    this.#publish();
  }

  #trim(): void {
    for (const [requestId, held] of this.#held) {
      if (this.#held.size <= MAX_CARDS) {
        return;
      }
      if (ENDED.has(held.phase)) {
        this.#held.delete(requestId);
      }
    }
  }

  /** What Pay with a card offers for the request (rule 656), or why it offers nothing; taking over is always there. */
  #offers(held: Held): Pick<PayCard, "cards" | "withheld"> {
    if (this.#stop.on) {
      return { cards: [], withheld: "stopped" };
    }
    const store = this.#cards.getSnapshot();
    if (store.presence === "none" && store.status === "ready") {
      return { cards: [], withheld: "no_check" };
    }
    if ((store.status !== "ready" && store.status !== "offline") || !store.sends) {
      return { cards: [], withheld: "unavailable" };
    }
    const recogniser = this.#recognisers.find((known) => known.id === held.frame.recogniser);
    if (recogniser === undefined || recogniser.host !== held.frame.host) {
      return { cards: [], withheld: "processor" };
    }
    return store.cards.length === 0 ? { cards: [], withheld: "no_cards" } : { cards: store.cards };
  }

  #cardOf(held: Held): PayCard {
    const { frame } = held;
    const offers = held.phase === "open" || held.phase === "checking" ? this.#offers(held) : { cards: [] };
    // This build's own recogniser says, never the request: one it doesn't have offers no card, so either answer reads the same.
    const recogniser = this.#recognisers.find((known) => known.id === frame.recogniser);
    return {
      requestId: frame.requestId,
      runId: frame.runId,
      phase: held.phase,
      site: hostOf(frame.top),
      merchant: frame.merchant,
      amount: frame.amount,
      amountFrom: recogniser !== undefined && isTokenRecogniser(recogniser) ? "page" : "processor",
      ...(frame.follows === undefined ? {} : { follows: frame.follows }),
      asked: frame.asked ?? 1,
      link: frame.link ?? "up",
      ...(frame.repeat === undefined ? {} : { repeat: frame.repeat }),
      currency: frame.currency,
      ...(frame.ship === undefined ? {} : { ship: frame.ship }),
      expires: frame.expires,
      ...offers,
      ...(held.picked === undefined ? {} : { picked: held.picked }),
      ...(frame.reason === undefined ? {} : { reason: frame.reason }),
      ...(held.problem === undefined ? {} : { problem: held.problem }),
    };
  }

  #publish(): void {
    this.#snapshot = [...this.#held.values()].map((held) => this.#cardOf(held));
    for (const listener of [...this.#listeners]) {
      listener();
    }
  }
}

/** What the biometric sheet says to pay `amount` at `site`. */
export const payPrompt = (amount: string, site: string): string => t`Pay ${amount} at ${site}`;

/** The amount in its currency, as the biometric sheet says it: written on the device from the request's own members. */
export function money(request: { readonly amount: number; readonly currency: string }): string {
  const digits = minorDigits(request.currency);
  try {
    return i18n.number(request.amount / 10 ** digits, { style: "currency", currency: request.currency });
  } catch {
    return `${(request.amount / 10 ** digits).toFixed(digits)} ${request.currency}`;
  }
}

/** How many minor units the currency has (ISO 4217): what the request's amount is counted in. */
export function minorDigits(currency: string): number {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
}

/** The words for a purchase the person already made: when the first ended (epoch milliseconds), and that this one is a second payment. Yesterday says "yesterday". `locale` is for tests. */
export function repeatWords(earlier: number, now: number = Date.now(), locale?: string | string[]): string {
  const at = new Date(earlier);
  const time =
    locale === undefined ? i18n.date(earlier, { hour: "numeric", minute: "2-digit" }) : at.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  return at.toDateString() === new Date(now).toDateString()
    ? t`You ordered this at ${time}. This is a second payment.`
    : t`You ordered this yesterday at ${time}. This is a second payment.`;
}
