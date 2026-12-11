// Answering one approval card from the command line (client protocol, rules 94 to 99): the card named, or else the oldest open one once the
// thread has synced, or the next to open. An approval is signed by the dev user's own dev device from the card's action object; a decline
// needs no key. It then waits for what became of the card, and, when asked, for your Sylo's reply after it.
import type { ChatEvent, ChatSession, Step } from "@sylo/protocol/client/session";
import { type Approver, actionLines } from "./approver.ts";

/**
 * How long to wait before signing again after `approval_used_up`: a Sylo whose storage began less than two minutes before an approval's
 * `nbf` refuses it, as it may have been used before a loss of storage (crypto objects spec, rule 78), which a bench user's reset makes.
 */
const RESIGN_MS = 15_000;

export type CardChoice = "approve" | "decline";

export interface CardAnswerInput {
  readonly session: ChatSession;
  /** Sends what a step asks for: the connection's own `apply`. */
  readonly apply: (step: Step) => void;
  /** Signs approvals; a decline needs none. */
  readonly approver: Approver | undefined;
  readonly choice: CardChoice;
  /** The card to answer; the oldest open one when left out, as cards are answered in the order they came. */
  readonly cardId: string | undefined;
  readonly shouldWaitForReply: boolean;
  /** Prints lines for the person. */
  readonly say: (lines: readonly string[]) => void;
  /** How long to wait before signing again after `approval_used_up`; 15 seconds unless a test says. */
  readonly resignMs?: number;
}

export class CardAnswer {
  readonly #input: CardAnswerInput;
  #cardId: string | undefined;
  /** `looking` for the card, `answered` until it leaves open, `settled` (waiting for a reply after it), `done` or `failed`. */
  #state: "looking" | "answered" | "settled" | "done" | "failed" = "looking";
  #problem: string | undefined;
  /** The thread's highest seq when the card settled: a reply is a message of your Sylo's after it. */
  #settledAt = 0;
  #timer: NodeJS.Timeout | undefined;

  constructor(input: CardAnswerInput) {
    this.#input = input;
    this.#cardId = input.cardId;
  }

  get isDone(): boolean {
    return this.#state === "done";
  }

  get problem(): string | undefined {
    return this.#problem;
  }

  /** What it is waiting on, for a timeout's words. */
  get waitingFor(): string {
    switch (this.#state) {
      case "looking":
        return this.#cardId === undefined ? "an approval card" : `card ${this.#cardId} to open`;
      case "answered":
        return `card ${this.#cardId ?? ""} to be ${this.#input.choice === "approve" ? "carried out" : "declined"}`;
      default:
        return "your Sylo's reply";
    }
  }

  heard(step: Step): void {
    for (const event of step.events) {
      this.#event(event);
    }
    const { session } = this.#input;
    if (this.#state === "looking" && session.isOpen && !session.isSyncing) {
      this.#answer();
    }
  }

  stop(): void {
    clearTimeout(this.#timer);
  }

  #event(event: ChatEvent): void {
    if (event.kind === "message" && event.message.from === "sylo" && this.#state === "settled" && event.message.seq > this.#settledAt) {
      this.#state = "done";
      return;
    }
    const named = this.#cardId;
    if (named === undefined || (this.#state !== "looking" && this.#state !== "answered")) {
      return;
    }
    if (event.kind === "approval" && event.card.cardId === named && event.card.state !== "open") {
      this.#ended(event.card.state, event.card.outcome);
    } else if (event.kind === "approval_changed" && event.cardId === named && this.#input.choice === "approve") {
      this.#fail(`card ${named} changed while it was open: this device signs nothing under it`);
    } else if (event.kind === "approval_refused" && event.cardId === named && this.#state === "answered") {
      this.#refused(event.code);
    }
  }

  #answer(): void {
    const { session, approver, choice } = this.#input;
    const open = [...session.approvals.keys()].filter((id) => !session.changedApprovals.has(id));
    const cardId = this.#cardId ?? open[0];
    const card = cardId === undefined ? undefined : session.approvals.get(cardId);
    if (cardId === undefined || card === undefined) {
      return;
    }
    this.#cardId = cardId;
    if (choice === "approve" && session.changedApprovals.has(cardId)) {
      this.#fail(`card ${cardId} changed while it was open: this device signs nothing under it`);
      return;
    }
    const object = approver?.read(card.action);
    this.#input.say(object === undefined ? [`· card ${cardId} asks for an approval this device can't read`] : actionLines(cardId, object));
    if (choice === "decline") {
      this.#state = "answered";
      this.#input.say([`· declining card ${cardId}`]);
      queueMicrotask(() => this.#input.apply(session.decline(cardId)));
      return;
    }
    this.#sign(cardId);
  }

  #sign(cardId: string): void {
    const { session, approver } = this.#input;
    const card = session.approvals.get(cardId);
    if (approver === undefined || card === undefined) {
      this.#fail(approver === undefined ? "this terminal has no device to approve with" : `card ${cardId} is no longer open`);
      return;
    }
    const signed = approver.sign(card);
    if (!signed.ok) {
      this.#fail(`this device signs no approval of card ${cardId} (${signed.reason})`);
      return;
    }
    this.#state = "answered";
    this.#input.say([`· approving card ${cardId} with this terminal's dev device`]);
    queueMicrotask(() => this.#input.apply(session.approve(cardId, signed.approval)));
  }

  #refused(code: string): void {
    const cardId = this.#cardId;
    if (code !== "approval_used_up" || cardId === undefined) {
      this.#fail(`your Sylo refused the approval of card ${cardId ?? ""} (${code})`);
      return;
    }
    const wait = this.#input.resignMs ?? RESIGN_MS;
    this.#input.say([`· your Sylo's storage is new: signing card ${cardId} again in ${Math.round(wait / 1000)} s`]);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      if (this.#state === "answered") {
        this.#sign(cardId);
      }
    }, wait);
  }

  #ended(state: string, outcome: string | undefined): void {
    const cardId = this.#cardId ?? "";
    if (this.#state === "looking") {
      this.#fail(`card ${cardId} is ${state} already`);
      return;
    }
    const wanted = this.#input.choice === "approve" ? "approved" : "declined";
    if (state === "approved" && outcome === undefined) {
      return;
    }
    if (state !== wanted) {
      this.#fail(`card ${cardId} ended ${state}`);
      return;
    }
    if (state === "approved" && outcome !== "done") {
      this.#fail(`card ${cardId} was approved, and its action ${outcome === "failed" ? "failed" : "may not have gone through"}`);
      return;
    }
    clearTimeout(this.#timer);
    this.#settledAt = this.#input.session.highestSeq;
    this.#state = this.#input.shouldWaitForReply ? "settled" : "done";
  }

  #fail(problem: string): void {
    this.#state = "failed";
    this.#problem = problem;
    clearTimeout(this.#timer);
  }
}
