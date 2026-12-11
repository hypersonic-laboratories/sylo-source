/**
 * A pretend chat that holds the autonomy level and confirm cards as your Sylo's session does (client protocol, rules 222 to 233), for the
 * dev states (./dev.ts, features/chat/dev/confirms.ts) and the tests: the parts of src/core's chat store the level's holder (./live) and
 * the confirm dock (features/chat/confirm) read and answer through. It answers a change the way your Sylo does: on its way, then done or
 * refused with a code, or never; and a confirm card's yes or no settles the card, or, too late, shows it as it ended (rule 229).
 *
 *   const chat = new PretendAutonomyChat({ level: "proactive", at: 1 });
 *   chat.answerIn = 900;          // ms before your Sylo answers a change (0: at once; undefined: only when `answer()` is called)
 *   chat.behaviour = "busy";      // how it answers: "done", or a refusal's code, or "never"
 *
 * Nothing here is in the app's real path: a signed-in session always wins over it.
 */
import type { AutonomyLevel, ConfirmCardFrame } from "@sylo/protocol/client/frames";
import type { AutonomyView } from "@sylo/protocol/client/session";

import type { AutonomyEvent, ChatSnapshot, ChatStore } from "@/core/chat/store";

export type PretendBehaviour = "done" | "busy" | "changed" | "stale" | "refused" | "no_keys" | "never" | "offline";

export type PretendAutonomyOptions = {
  /** The level held; undefined with `unavailable`. */
  level?: AutonomyLevel;
  /** When it was last set; undefined for never. */
  at?: number;
  /** `set` (default), or the view's other states. */
  state?: AutonomyView["state"];
  version?: number;
  /** With Transcendence: whether it was chosen with the words that say Sylo acts first (undefined: this Sylo doesn't say). */
  actsFirst?: boolean;
  /** A browser logged in through a phone: it reads the level and your Sylo refuses its changes with `device_required`. `unaware`: the chat doesn't say it is one. */
  companion?: boolean | "unaware";
};

/** The pretend Sylo's own word for the level it acts at (rule 224). */
const actsAt = (level: AutonomyLevel | undefined) => (level === "proactive" || level === "transcendence" ? "proactive" : "conservative");

export class PretendAutonomyChat {
  readonly #listeners = new Set<() => void>();
  readonly #heard = new Set<(event: AutonomyEvent) => void>();
  #state: AutonomyView["state"];
  #level: AutonomyLevel | undefined;
  #at: number | undefined;
  #actsFirst: boolean | undefined;
  #version: number;
  readonly #companion: boolean | "unaware";
  readonly #store = "pretend-store";
  readonly #ops = new Map<string, { level: AutonomyLevel; version: number; waiting: "result" | "keys" }>();
  readonly #cards = new Map<string, ConfirmCardFrame>();
  readonly #changed = new Set<string>();
  /** Every change asked, in order: what a test reads of what was sent. */
  readonly asked: { opId: string; level: AutonomyLevel; version: number; store: string }[] = [];
  /** Every confirm answer sent, in order. */
  readonly answered: { cardId: string; yes: boolean }[] = [];
  answerIn: number | undefined = 0;
  behaviour: PretendBehaviour = "done";
  /** Settles a confirm card this long after its answer; undefined: only when a test settles it. */
  confirmIn: number | undefined = 0;

  constructor(options: PretendAutonomyOptions = {}) {
    this.#state = options.state ?? "set";
    this.#level = options.level ?? (this.#state === "set" ? "proactive" : undefined);
    this.#at = options.at;
    this.#actsFirst = options.actsFirst;
    this.#version = options.version ?? (options.at === undefined ? 0 : 1);
    this.#companion = options.companion ?? false;
  }

  /** As src/core's chat store, for the parts that read it. */
  asChat(): ChatStore {
    return this as unknown as ChatStore;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** The chat's connection as src/core's snapshot says it: open, unless the level's view says this device isn't connected. */
  getSnapshot(): Pick<ChatSnapshot, "isOpen" | "status" | "isSyncHeld" | "isCompanion"> {
    const offline = this.#state === "offline";
    return {
      isOpen: !offline,
      status: offline ? { kind: "retrying", attempt: 3, delayMs: 8000, wasOpened: true } : { kind: "connecting", attempt: 0 },
      isSyncHeld: false,
      ...(this.#companion === true ? { isCompanion: true as const } : {}),
    };
  }

  readonly onAutonomy = (listener: (event: AutonomyEvent) => void): (() => void) => {
    this.#heard.add(listener);
    return () => this.#heard.delete(listener);
  };

  get takesAutonomy(): boolean {
    return this.#state !== "offline" && this.#state !== "unsupported";
  }

  get autonomy(): AutonomyView {
    const ops = new Map(this.#ops);
    if (this.#state === "offline" || this.#state === "unsupported" || this.#state === "waiting") return { state: this.#state, ops };
    if (this.#state === "unavailable") return { state: "unavailable", version: this.#version, store: this.#store, acts: "conservative", ops };
    const level = this.#level ?? "proactive";
    return {
      state: "set",
      version: this.#version,
      store: this.#store,
      level,
      acts: actsAt(level),
      ...(this.#at === undefined ? {} : { at: this.#at }),
      ...(level === "transcendence" && this.#actsFirst !== undefined ? { actsFirst: this.#actsFirst } : {}),
      ops,
    };
  }

  setAutonomy(opId: string, level: AutonomyLevel, version: number, store: string): boolean {
    this.asked.push({ opId, level, version, store });
    if (this.#companion) {
      this.#tell({ kind: "autonomy_result", opId, outcome: "refused", code: "device_required" });
      return true;
    }
    if (!this.takesAutonomy || this.behaviour === "offline") {
      this.#tell({ kind: "autonomy_result", opId, outcome: "offline" });
      return true;
    }
    this.#ops.set(opId, { level, version, waiting: this.behaviour === "no_keys" ? "keys" : "result" });
    this.#tell({ kind: "autonomy" });
    if (this.answerIn !== undefined && this.behaviour !== "never" && this.behaviour !== "no_keys") {
      if (this.answerIn === 0) this.answer(opId);
      else setTimeout(() => this.answer(opId), this.answerIn);
    }
    return true;
  }

  /** Your Sylo answers change `opId` as `behaviour` says. */
  answer(opId: string): void {
    const op = this.#ops.get(opId);
    if (op === undefined) return;
    this.#ops.delete(opId);
    if (this.behaviour === "done" || this.behaviour === "never" || this.behaviour === "no_keys") {
      this.#state = "set";
      this.#level = op.level;
      // choosing Transcendence from this build is choosing it with the words that say Sylo acts first
      this.#actsFirst = op.level === "transcendence" ? true : undefined;
      this.#version += 1;
      this.#at = Date.now();
      this.#tell({ kind: "autonomy" }, { kind: "autonomy_result", opId, outcome: "done" }, { kind: "autonomy" });
      return;
    }
    if (this.behaviour === "changed") {
      // another device set it first
      this.#level = op.level === "conservative" ? "proactive" : "conservative";
      this.#version += 1;
      this.#at = Date.now();
    }
    this.#tell({ kind: "autonomy_result", opId, outcome: "refused", code: this.behaviour === "offline" ? "refused" : this.behaviour }, { kind: "autonomy" });
  }

  /** Another device set the level. */
  setElsewhere(level: AutonomyLevel): void {
    this.#state = "set";
    this.#level = level;
    this.#version += 1;
    this.#at = Date.now();
    this.#tell({ kind: "autonomy" });
  }

  /** The level comes (a `waiting` connection's sync, or a Sylo that wakes). */
  arrive(options: PretendAutonomyOptions = {}): void {
    this.#state = options.state ?? "set";
    this.#level = options.level ?? this.#level ?? "proactive";
    if (options.at !== undefined) this.#at = options.at;
    this.#tell({ kind: "autonomy" });
  }

  // ───────────────────────────────────────── confirm cards

  get confirmCards(): ReadonlyMap<string, ConfirmCardFrame> {
    return this.#cards;
  }

  get changedConfirmCards(): ReadonlySet<string> {
    return this.#changed;
  }

  /** Your Sylo asks first: a card opens. */
  open(card: Omit<ConfirmCardFrame, "type" | "state">): void {
    const frame: ConfirmCardFrame = { type: "confirm_card", state: "open", ...card };
    this.#cards.set(frame.cardId, frame);
    this.#tell({ kind: "confirm_card", card: frame });
  }

  /** The card comes again with other flags while open (rule 228): no yes goes under it from here on. */
  change(cardId: string): void {
    const card = this.#cards.get(cardId);
    if (card === undefined) return;
    this.#changed.add(cardId);
    this.#tell({ kind: "confirm_card", card });
  }

  /** The card ends (rule 229): confirmed, declined, expired or closed. */
  settle(cardId: string, state: Exclude<ConfirmCardFrame["state"], "open">): void {
    const card = this.#cards.get(cardId) ?? this.#ended.get(cardId);
    if (card === undefined) return;
    this.#cards.delete(cardId);
    this.#changed.delete(cardId);
    const ended: ConfirmCardFrame = { ...card, state };
    this.#ended.set(cardId, ended);
    this.#tell({ kind: "confirm_card", card: ended });
  }

  readonly #ended = new Map<string, ConfirmCardFrame>();

  /** The card ends at your Sylo, and no device has been told yet: an answer sent now comes too late, and is shown the card as it ended. */
  endUntold(cardId: string, state: Exclude<ConfirmCardFrame["state"], "open">): void {
    const card = this.#cards.get(cardId);
    if (card === undefined) return;
    this.#cards.delete(cardId);
    this.#ended.set(cardId, { ...card, state });
  }

  confirm(cardId: string, yes: boolean): boolean {
    const open = this.#cards.get(cardId);
    if (open === undefined) {
      // a late answer: your Sylo shows the card as it ended (rule 229)
      const ended = this.#ended.get(cardId);
      if (ended === undefined) return false;
      this.answered.push({ cardId, yes });
      this.#tell({ kind: "confirm_card", card: ended });
      return true;
    }
    if (yes && this.#changed.has(cardId)) return false;
    this.answered.push({ cardId, yes });
    const state = yes ? "confirmed" : "declined";
    if (this.confirmIn === 0) this.settle(cardId, state);
    else if (this.confirmIn !== undefined) setTimeout(() => this.settle(cardId, state), this.confirmIn);
    return true;
  }

  #tell(...events: AutonomyEvent[]): void {
    for (const event of events) for (const listener of [...this.#heard]) listener(event);
    for (const listener of [...this.#listeners]) listener();
  }
}
