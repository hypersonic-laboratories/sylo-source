// Picking options on one choice card from the command line (client protocol, rules 35 and 36): the card named, or else the oldest open one once
// the thread has synced, or the next to open. The options are named by their places on the card, as a person taps them without knowing their
// ids; the answer goes as the person's message, and it then waits until the card has it, and, when asked, for your Sylo's reply after it.
import type { ChatEvent, ChatSession, Step } from "@sylo/protocol/client/session";

export interface ChoiceAnswerInput {
  readonly session: ChatSession;
  /** Sends what a step asks for: the connection's own `apply`. */
  readonly apply: (step: Step) => void;
  /** The options to pick, by their places on the card, from 1. */
  readonly places: readonly number[];
  /** The card to answer; the oldest open one when left out, as cards are answered in the order they came. */
  readonly cardId: string | undefined;
  readonly shouldWaitForReply: boolean;
  /** Prints lines for the person. */
  readonly say: (lines: readonly string[]) => void;
}

export class ChoiceAnswer {
  readonly #input: ChoiceAnswerInput;
  #cardId: string | undefined;
  /** `looking` for the card, `answered` until it leaves open, `settled` (waiting for a reply after it), `done` or `failed`. */
  #state: "looking" | "answered" | "settled" | "done" | "failed" = "looking";
  #problem: string | undefined;
  /** The thread's highest seq when the card settled: a reply is a message of your Sylo's after it. */
  #settledAt = 0;

  constructor(input: ChoiceAnswerInput) {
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
        return this.#cardId === undefined ? "a choice card" : `card ${this.#cardId} to open`;
      case "answered":
        return `card ${this.#cardId ?? ""} to take the answer`;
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

  #event(event: ChatEvent): void {
    if (event.kind === "message" && event.message.from === "sylo" && this.#state === "settled" && event.message.seq > this.#settledAt) {
      this.#state = "done";
      return;
    }
    if (event.kind === "not_sent" && this.#state === "answered") {
      this.#fail(`the answer to card ${this.#cardId ?? ""} wasn't sent (${event.problem})`);
      return;
    }
    if (event.kind !== "card" || event.card.cardId !== this.#cardId || event.card.state === "open") {
      return;
    }
    if (this.#state === "looking") {
      this.#fail(`card ${event.card.cardId} is ${event.card.state} already`);
    } else if (this.#state === "answered") {
      this.#settledAt = this.#input.session.highestSeq;
      this.#state = this.#input.shouldWaitForReply ? "settled" : "done";
    }
  }

  #answer(): void {
    const { session, places } = this.#input;
    const card = this.#cardId === undefined ? [...session.cards.values()][0] : session.cards.get(this.#cardId);
    if (card === undefined) {
      return;
    }
    this.#cardId = card.cardId;
    const missing = places.find((place) => place > card.options.length);
    if (missing !== undefined) {
      this.#fail(`card ${card.cardId} has ${card.options.length} options: none at place ${missing}`);
      return;
    }
    if (!card.multiple && places.length > 1) {
      this.#fail(`card ${card.cardId} takes one option`);
      return;
    }
    const picked = places.map((place) => card.options[place - 1]).filter((option) => option !== undefined);
    this.#state = "answered";
    this.#input.say([`· picking ${picked.map((option) => `"${option.label}"`).join(", ")} on card ${card.cardId}`]);
    queueMicrotask(() =>
      this.#input.apply(
        session.answerCard(
          card.cardId,
          picked.map((option) => option.id),
        ),
      ),
    );
  }

  #fail(problem: string): void {
    this.#state = "failed";
    this.#problem = problem;
  }
}
