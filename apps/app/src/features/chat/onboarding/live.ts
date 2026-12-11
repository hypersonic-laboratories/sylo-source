/**
 * The app's one live holder of where the guided start stands (client protocol, rules 284 to 296), and its link to the session's chat.
 *
 *   const unlink = linkOnboarding(chat);   // session/SessionBridge.tsx, beside the sticker book's link
 *   useOnboardingMarker()                  // ./use-onboarding: the marker as your Sylo last said it, or undefined (no guided start)
 *
 * The marker is the server's word and the only thing a card draws its step from (rule 294). The holder keeps it as `chat.onboarding` gives it,
 * reads it again after each `onboarding` event, and lets it go with the connection. It also keeps what became of each step's Not now
 * (./answers): a tap sends once and the card is spent until the result comes.
 */
import type { OnboardingFrame, OnboardingStep } from "@sylo/protocol/client/frames";

import type { ChatStore } from "@/core/chat/store";
import { appLog } from "@/core/diagnostics/app-log";
import { newId } from "../../../core/platform/random";

import { type AnswerResult, type Answers, answered, NO_ANSWERS, tapped } from "./answers";
import { lookupHere, type PlaceLookup } from "./place";
import { afterLookup, placeNotSavedNote } from "./view";

/** What the holder reads of a chat: the guided start's seam on `ChatStore`, and whether it is a browser's companion connection. */
export type OnboardingLink = Pick<ChatStore, "onboarding" | "skipOnboarding" | "onOnboarding" | "getSnapshot" | "setPlace">;

/**
 * Where the place step's own work stands, held here and not in the card so a card that mounts again (the permission dialog sends the app away) still shows it:
 * the phone looking, a place on its way to your Sylo, or the typed field open (with a note, and the words to start it from).
 */
export type PlaceStage =
  | { readonly stage: "idle" }
  | { readonly stage: "looking" }
  | { readonly stage: "sending"; readonly typed: boolean }
  | { readonly stage: "typing"; readonly note: string | undefined; readonly prefill: string | undefined };

const IDLE_PLACE: PlaceStage = { stage: "idle" };

/** The content-free steps of the place step the app's log keeps (no words of the place, no position). */
export type PlaceLogStage = "located" | "geocoded" | "no_geocode" | "denied" | "sent" | "queued" | "refused" | "timed_out";

/** What a card reads: replaced, never changed in place, so a screen can subscribe to it. */
export type OnboardingState = {
  readonly marker: OnboardingFrame | undefined;
  readonly answers: Answers;
  /** A browser's companion connection: the place step is told from a device there (rule 994). */
  readonly companion: boolean;
  /** Whether a chat is linked. */
  readonly linked: boolean;
  readonly placeStage: PlaceStage;
};

const NOTHING: OnboardingState = { marker: undefined, answers: NO_ANSWERS, companion: false, linked: false, placeStage: IDLE_PLACE };

/** How long a Not now waits for its result before the card gives its taps back: a server that never answers must not leave the card dimmed. */
export const ANSWER_TIMEOUT_MS = 10_000;

export class LiveOnboarding {
  #chat: OnboardingLink | undefined;
  #unhear: (() => void) | undefined;
  #state: OnboardingState = NOTHING;
  readonly #listeners = new Set<() => void>();
  readonly #newId: () => string;
  readonly #timeoutMs: number;
  /** The timer of each Not now still waiting for its result, by op. */
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #locate: (seen: () => void) => Promise<PlaceLookup>;
  readonly #log: (stage: PlaceLogStage, ms: number) => void;
  readonly #now: () => number;
  /** The wait of the place sent and not yet kept. */
  #placeTimer: ReturnType<typeof setTimeout> | undefined;
  #placeStart = 0;
  /** The words the place now waiting went with, for the typed field if it is not kept. */
  #placeText = "";

  constructor(
    options: {
      newId?: () => string;
      timeoutMs?: number;
      locate?: (seen: () => void) => Promise<PlaceLookup>;
      log?: (stage: PlaceLogStage, ms: number) => void;
      now?: () => number;
    } = {},
  ) {
    this.#newId = options.newId ?? newId;
    this.#timeoutMs = options.timeoutMs ?? ANSWER_TIMEOUT_MS;
    this.#locate = options.locate ?? ((seen) => lookupHere(seen));
    this.#log = options.log ?? ((stage, ms) => appLog.record("onboarding.place", { stage, ms }));
    this.#now = options.now ?? Date.now;
  }

  /** Reads `chat`'s guided start from now on, instead of any chat before it. `companion` overrides what the chat says it is (dev states only). */
  link(chat: OnboardingLink, options: { companion?: boolean } = {}): void {
    this.#unhear?.();
    this.#stopTimers();
    this.#stopPlaceTimer();
    const same = this.#chat === chat;
    this.#chat = chat;
    const companion = options.companion ?? chat.getSnapshot().isCompanion === true;
    this.#set({ marker: chat.onboarding, answers: NO_ANSWERS, companion, linked: true, placeStage: same ? this.#state.placeStage : IDLE_PLACE });
    if (same && this.#state.placeStage.stage === "sending") this.#waitForPlace();
    this.#unhear = chat.onOnboarding((event) => {
      if (this.#chat !== chat) return;
      if (event.kind === "onboarding") {
        const marker = chat.onboarding;
        const kept = marker?.place === "set" || marker?.place === "skipped";
        if (kept) this.#stopPlaceTimer();
        this.#set({ ...this.#state, marker, placeStage: kept ? IDLE_PLACE : this.#state.placeStage });
      } else {
        this.#settle(event);
      }
    });
  }

  /** Lets go of `chat`'s, if it is the one held: a card then shows with no marker. */
  unlink(chat: OnboardingLink): void {
    if (this.#chat !== chat) return;
    this.#unhear?.();
    this.#unhear = undefined;
    this.#chat = undefined;
    this.#stopTimers();
    this.#stopPlaceTimer();
    this.#set(NOTHING);
  }

  get state(): OnboardingState {
    return this.#state;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /**
   * Not now for `step`: one `onboarding_answer`, sent once for each card, then spent until its result comes (rule 295). False when nothing was
   * sent, because there is no chat, or this step's card is answering or spent.
   */
  skip(step: OnboardingStep): boolean {
    const chat = this.#chat;
    if (chat === undefined) return false;
    const opId = this.#newId();
    const next = tapped(this.#state.answers, step, opId);
    if (next === undefined) return false;
    // before the send: a chat that can't send it answers at once, and the answer finds the op
    this.#set({ ...this.#state, answers: next });
    if (!chat.skipOnboarding(opId, step)) {
      this.#settle({ opId, outcome: "offline" });
      return false;
    }
    // the result may have come before the send returned: only a result still waited for needs a timer
    if (this.#state.answers.ops.has(opId))
      this.#timers.set(
        opId,
        setTimeout(() => this.#settle({ opId, outcome: "offline" }), this.#timeoutMs),
      );
    return true;
  }

  /**
   * Enable location: the permission, one position and the phone's geocoder, then the place sent as one `place_set`, all kept here so the card may mount again
   * meanwhile. It ends in the marker reaching `set`, or in the typed field with a note (no place made, a send refused, or no `set` within the answer timeout).
   */
  async locatePlace(): Promise<void> {
    const chat = this.#chat;
    if (chat === undefined || this.#state.placeStage.stage !== "idle") return;
    this.#placeStart = this.#now();
    this.#setStage({ stage: "looking" });
    const lookup = await this.#locate(() => this.#logPlace("located"));
    if (this.#chat !== chat || this.#stage() !== "looking") return;
    this.#logPlace("text" in lookup ? "geocoded" : "denied" in lookup ? "denied" : "no_geocode");
    const next = afterLookup(lookup);
    if ("send" in next) {
      this.#sendPlace(next.send, false);
    } else {
      this.#setStage({ stage: "typing", note: next.type.note, prefill: undefined });
    }
  }

  /** Type it in: the typed field, with the words to start it from. */
  typePlace(prefill: string | undefined): void {
    if (this.#state.placeStage.stage === "idle") this.#setStage({ stage: "typing", note: undefined, prefill });
  }

  /** The person's place, as words, typed by them: one `place_set`, the same frame the routines page sends. False when nothing was sent (no chat, or one that can't carry it). */
  tellPlace(text: string): boolean {
    if (this.#chat === undefined) return false;
    this.#placeStart = this.#now();
    return this.#sendPlace(text, true);
  }

  #sendPlace(text: string, typed: boolean): boolean {
    const chat = this.#chat;
    if (chat === undefined) return false;
    const open = chat.getSnapshot().isOpen === true;
    this.#setStage({ stage: "sending", typed });
    if (!chat.setPlace(text)) {
      this.#logPlace("refused");
      this.#setStage({ stage: "typing", note: placeNotSavedNote(), prefill: text });
      return false;
    }
    this.#logPlace(open ? "sent" : "queued");
    // a send the marker never answers (a dropped one, a locked Sylo, a connection that stayed away) must leave the typed field, not an idle card
    this.#placeText = text;
    this.#waitForPlace();
    return true;
  }

  #waitForPlace(): void {
    this.#stopPlaceTimer();
    this.#placeTimer = setTimeout(() => {
      this.#placeTimer = undefined;
      if (this.#stage() !== "sending") return;
      this.#logPlace("timed_out");
      this.#setStage({ stage: "typing", note: placeNotSavedNote(), prefill: this.#placeText });
    }, this.#timeoutMs);
  }

  #stopPlaceTimer(): void {
    clearTimeout(this.#placeTimer);
    this.#placeTimer = undefined;
  }

  /** Read afresh: the stage may have moved while a lookup was awaited. */
  #stage(): PlaceStage["stage"] {
    return this.#state.placeStage.stage;
  }

  #setStage(placeStage: PlaceStage): void {
    this.#set({ ...this.#state, placeStage });
  }

  #logPlace(stage: PlaceLogStage): void {
    this.#log(stage, Math.max(0, this.#now() - this.#placeStart));
  }

  /** A result for an op, or its timeout: the taps back and the card saying so, or the card spent. */
  #settle(result: AnswerResult): void {
    clearTimeout(this.#timers.get(result.opId));
    this.#timers.delete(result.opId);
    const answers = answered(this.#state.answers, result);
    if (answers !== this.#state.answers) this.#set({ ...this.#state, answers });
  }

  #stopTimers(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }

  #set(state: OnboardingState): void {
    this.#state = state;
    for (const listener of [...this.#listeners]) listener();
  }
}

export const liveOnboarding = new LiveOnboarding();

/** Reads `chat`'s guided start for as long as it is the session's. Returns the unlink. */
export function linkOnboarding(chat: OnboardingLink, options: { companion?: boolean } = {}): () => void {
  liveOnboarding.link(chat, options);
  return () => liveOnboarding.unlink(chat);
}
