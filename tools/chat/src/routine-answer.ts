// Signing one routine card from the command line, as the person's phone does after their yes (client protocol, rules 111 to 113): the card named,
// or else the newest open one that is not a seeded default (a `look` card, or one reading `connectors`) once the thread has synced, or the next to open. The dev user's own dev device signs the routine intent the card
// shows, puts its deposit and sends the intent; then it waits for the card to leave open. Nothing your Sylo or the model sends decides it.
import type { RoutineCardFrame } from "@sylo/protocol/client/frames";
import type { ChatEvent, ChatSession, Step } from "@sylo/protocol/client/session";
import type { Approver } from "./approver.ts";

/** What the card says, as a line for the terminal, written from the card's own members and never from your Sylo's words: its times are minutes into the day. */
function cardLines(cardId: string, card: RoutineCardFrame): string[] {
  const times = card.schedule.at.map((minute) => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`);
  return [`· routine card ${cardId}: at ${times.join(", ")} (${card.schedule.tz}), reading ${card.scopes.join(", ")}`];
}

/** A card a person asked for in their own words, not one your Sylo seeded (Morning plan, Heads-up: `look`, or reading `connectors`): the only kind signed unnamed. */
function isAskedFor(card: RoutineCardFrame): boolean {
  return card.look !== true && !card.scopes.includes("connectors");
}

export interface RoutineAnswerInput {
  readonly session: ChatSession;
  /** Sends what a step asks for: the connection's own `apply`. */
  readonly apply: (step: Step) => void;
  readonly approver: Approver | undefined;
  /** The card to sign; the newest open routine card that is no seeded default (not `look`, no `connectors`) when left out. */
  readonly cardId: string | undefined;
  readonly shouldWaitForReply: boolean;
  readonly say: (lines: readonly string[]) => void;
}

export class RoutineAnswer {
  readonly #input: RoutineAnswerInput;
  #cardId: string | undefined;
  /** `looking` for the card, `signing` until the intent is sent, `sent` until the card leaves open, `settled` (waiting for a reply), `done` or `failed`. */
  #state: "looking" | "signing" | "sent" | "settled" | "done" | "failed" = "looking";
  #problem: string | undefined;
  #settledAt = 0;

  constructor(input: RoutineAnswerInput) {
    this.#input = input;
    this.#cardId = input.cardId;
  }

  get isDone(): boolean {
    return this.#state === "done";
  }

  get problem(): string | undefined {
    return this.#problem;
  }

  get waitingFor(): string {
    switch (this.#state) {
      case "looking":
        return this.#cardId === undefined
          ? "a routine card that is not a seeded default (no look card, none reading connectors)"
          : `routine card ${this.#cardId} to open`;
      case "signing":
      case "sent":
        return `routine card ${this.#cardId ?? ""} to be signed`;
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
      void this.#sign();
    }
  }

  #event(event: ChatEvent): void {
    if (event.kind === "message" && event.message.from === "sylo" && this.#state === "settled" && event.message.seq > this.#settledAt) {
      this.#state = "done";
      return;
    }
    if (this.#cardId === undefined || (this.#state !== "sent" && this.#state !== "signing")) {
      return;
    }
    if (event.kind === "routine_card" && event.card.cardId === this.#cardId && event.card.state !== "open") {
      if (event.card.state !== "signed") {
        this.#fail(`routine card ${this.#cardId} ended ${event.card.state}`);
        return;
      }
      this.#settledAt = this.#input.session.highestSeq;
      this.#state = this.#input.shouldWaitForReply ? "settled" : "done";
    } else if (event.kind === "routine_card_changed" && event.cardId === this.#cardId) {
      this.#fail(`routine card ${this.#cardId} changed while it was open: this device signs nothing under it`);
    } else if (event.kind === "routine_refused" && event.cardId === this.#cardId) {
      this.#fail(`your Sylo refused the routine intent of card ${this.#cardId} (${event.code})`);
    }
  }

  async #sign(): Promise<void> {
    const { session, approver, say } = this.#input;
    const open = [...session.routineCards.keys()].filter((id) => !session.changedRoutineCards.has(id));
    const cardId = this.#cardId ?? open.filter((id) => isAskedFor(session.routineCards.get(id) as RoutineCardFrame)).at(-1);
    const card = cardId === undefined ? undefined : session.routineCards.get(cardId);
    if (cardId === undefined || card === undefined) {
      return;
    }
    this.#cardId = cardId;
    this.#state = "signing";
    if (session.changedRoutineCards.has(cardId)) {
      this.#fail(`routine card ${cardId} changed while it was open: this device signs nothing under it`);
      return;
    }
    if (approver === undefined) {
      this.#fail("this terminal has no device to sign with");
      return;
    }
    say(cardLines(cardId, card));
    const signed = await approver.signRoutine(card);
    if (!signed.ok) {
      this.#fail(`this device signs no intent of routine card ${cardId} (${signed.reason}${signed.code === undefined ? "" : `: ${signed.code}`})`);
      return;
    }
    if (session.changedRoutineCards.has(cardId) || !session.routineCards.has(cardId)) {
      this.#fail(`routine card ${cardId} changed while its deposit was being put: nothing was sent`);
      return;
    }
    say([`· signing routine card ${cardId} (routine ${signed.routine}) with this terminal's dev device${signed.deposited ? "" : " (no deposit was taken)"}`]);
    this.#state = "sent";
    this.#input.apply(session.signRoutine(cardId, signed.intent));
  }

  #fail(problem: string): void {
    this.#state = "failed";
    this.#problem = problem;
  }
}
