/**
 * A signed-in build's autonomy level: the person's one level, read and changed over the chat's own connection (client protocol, rules
 * 222 to 233). Your Sylo keeps it, sealed, and is held to it wherever a command is checked; it sends it in each connection's sync and to
 * every device whenever it changes. This file turns what the chat's session reads into what the screens draw (./source), and carries each
 * change the person asks for. It opens no connection, reads no record and keeps nothing on the device. Modelled on "What Sylo keeps"
 * (features/mepedia/keeping/live.ts), which holds a setting the same way.
 *
 *   const autonomy = new LiveAutonomy({ newId });   // ./live-link.ts makes the app's one, and links it to the session's chat
 *   autonomy.link(chat);                            // for as long as that chat is the session's
 *
 * WHAT IT WILL NOT DO
 * - Show what was pressed as if it were so. The level reads as your Sylo last answered it; a change shows as on its way until its
 *   answer. An answer that never comes ends in words, never in a spinner.
 * - Change a level that isn't the one the person was looking at. Every change names the version and the store's marker the drawn level
 *   was read at (rule 225), never ones read afresh as the person presses: a press drawn from a level that has moved on since sends
 *   nothing, and the screen says it changed.
 * - Send two changes at once: one goes, and nothing else is taken until it is answered.
 * - Show a level where there is none. Until one is read there is nothing to show; an older Sylo has none; a level your Sylo can't read
 *   is shown as that, never as a level.
 *
 * In memory only, and one session's: linking and unlinking let go of everything.
 */
import type { AutonomyLevel } from "@sylo/protocol/client/frames";

import type { AutonomyEvent, ChatSnapshot, ChatStore } from "@/core/chat/store";

import type { AutonomyDoes, AutonomyHeld, AutonomySaid, AutonomyShown, AutonomySource, AutonomyState, AutonomyStatus, AutonomyWhy } from "./source";

/** What this file needs of the chat: src/core's chat store has it. */
export type AutonomyLink = Pick<ChatStore, "autonomy" | "setAutonomy" | "onAutonomy" | "subscribe"> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen" | "status" | "isSyncHeld" | "isCompanion">;
};

export type LiveAutonomyOptions = {
  now?: () => number;
  /** A fresh random id for each change. */
  newId: () => string;
  /** Whether choosing the level it already holds is still sent: the person has something to say by it (a to-do they reopened waits on it). */
  sayAgain?: () => boolean;
};

/** How long the level may take to come before the screen says so in words. */
export const READ_GRACE_MS = 10_000;
/** How long a change may go unanswered on an open connection before the screen says it is still waiting. */
export const SLOW_MS = 20_000;

/** Lost, and not just between a restart's quick reconnects: the rule "What Sylo keeps" goes by. */
function isOffline(snapshot: Pick<ChatSnapshot, "isOpen" | "status">): boolean {
  if (snapshot.isOpen) return false;
  const status = snapshot.status;
  switch (status.kind) {
    case "no_credentials":
    case "wrong_protocol":
      return true;
    case "retrying":
      return status.attempt >= 2;
    case "connecting":
      return status.attempt >= 3;
    default:
      return false;
  }
}

/** What a drawn level was drawn from: the version and marker a change made from it names. */
type Drawn = { readonly version: number; readonly store: string };

type Op = { readonly opId: string; readonly level: AutonomyLevel; readonly sentAt: number };

export class LiveAutonomy implements AutonomySource {
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #sayAgain: () => boolean;
  readonly #listeners = new Set<() => void>();
  #chat: AutonomyLink | undefined;
  #unhear: (() => void) | undefined;
  #shown: AutonomyShown | undefined;
  #from = new WeakMap<AutonomyShown, Drawn>();
  #op: Op | undefined;
  #failed: AutonomyState["failed"];
  #said: AutonomySaid | undefined;
  #seq = 0;
  #waitingSince: number | undefined;
  #openSince: number | undefined;
  #offline = false;
  #held = false;
  #seen: AutonomyLink["autonomy"]["state"] | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #state: AutonomyState = { status: "loading" };

  constructor(options: LiveAutonomyOptions) {
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId;
    this.#sayAgain = options.sayAgain ?? (() => false);
  }

  /** Reads `chat`'s level from now on, in place of any linked before. */
  link(chat: AutonomyLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    this.#letGo();
    this.#chat = chat;
    const unhear = chat.onAutonomy((event) => this.#heard(event));
    // the connection coming and going changes what the screen says, and no autonomy event says so while it only retries
    const unwatch = chat.subscribe(() => this.#connectionMoved());
    this.#unhear = () => {
      unhear();
      unwatch();
    };
    const snapshot = chat.getSnapshot();
    this.#offline = isOffline(snapshot);
    this.#held = snapshot.isSyncHeld;
    this.#publish();
  }

  /** Lets go of the chat linked, or of `chat` if it is the one, and of everything read from or asked of it. */
  unlink(chat?: AutonomyLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    this.#unhear?.();
    this.#unhear = undefined;
    this.#chat = undefined;
    this.#letGo();
    this.#publish();
  }

  #letGo(): void {
    this.#shown = undefined;
    this.#from = new WeakMap();
    this.#op = undefined;
    this.#failed = undefined;
    this.#said = undefined;
    this.#waitingSince = undefined;
    this.#openSince = undefined;
    this.#offline = false;
    this.#held = false;
    this.#seen = undefined;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getState = (): AutonomyState => this.#state;

  readonly does: AutonomyDoes = {
    choose: (shown, level) => this.#choose(shown, level),
    settle: () => {
      if (this.#failed === undefined) return;
      this.#failed = undefined;
      this.#publish();
    },
  };

  #connectionMoved(): void {
    const chat = this.#chat;
    if (chat === undefined) return;
    const snapshot = chat.getSnapshot();
    const offline = isOffline(snapshot);
    const held = snapshot.isSyncHeld;
    if (offline === this.#offline && held === this.#held && chat.autonomy.state === this.#seen) return;
    this.#offline = offline;
    this.#held = held;
    this.#publish();
  }

  #heard(event: AutonomyEvent): void {
    if (event.kind === "autonomy_result") this.#answered(event);
    // a confirm card is the dock's (features/chat/confirm), not the level's
    else if (event.kind === "autonomy") this.#publish();
  }

  /**
   * Your Sylo's answer to the change on its way. A change turned down while the level already reads as asked (sent again after a lost
   * connection, carried out the first time) is said as made: "it wasn't changed" would be untrue of a level that is where the person put it.
   */
  #answered(event: Extract<AutonomyEvent, { kind: "autonomy_result" }>): void {
    const op = this.#op;
    if (op === undefined || op.opId !== event.opId) return;
    this.#op = undefined;
    const view = this.#chat?.autonomy;
    // only a level someone set counts: one never set reads Proactive without anyone having chosen it
    const so = view?.state === "set" && view.level === op.level && view.at !== undefined;
    if (event.outcome === "done" || (so && (event.outcome === "refused" || event.outcome === "unknown"))) {
      this.#failed = undefined;
      this.#said = { seq: ++this.#seq, kind: "done", level: op.level };
    } else {
      const why = whyOf(event);
      this.#failed = { level: op.level, why };
      // the answer itself says the level moved: it is drawn as it is now without a second sentence saying so
      if ((why === "changed" || why === "reread") && view !== undefined) this.#shown = this.#draw(view) ?? this.#shown;
    }
    this.#publish();
  }

  #choose(shown: AutonomyShown, level: AutonomyLevel): void {
    const chat = this.#chat;
    if (chat === undefined || this.#op !== undefined) return;
    const drawn = this.#from.get(shown);
    if (drawn === undefined) return;
    const status = this.#state.status;
    if (status !== "ready" && status !== "unavailable") return;
    if (shown !== this.#shown) {
      // drawn from a level that has moved on since: the press was aimed at what it read then
      const now = this.#shown === undefined ? undefined : this.#from.get(this.#shown);
      this.#failed = { level, why: now !== undefined && now.store !== drawn.store ? "reread" : "changed" };
      this.#publish();
      return;
    }
    // the level already as asked: nothing to send, and nothing to say but that it is so, unless the person's choosing it again is what a to-do waits on
    // (a Transcendence chosen under the older wording is sent again when pressed: that is how the person says yes to the new meaning)
    if (status === "ready" && shown.level === level && shown.at !== undefined && shown.actsFirst !== false && !this.#sayAgain()) {
      this.#failed = undefined;
      this.#said = { seq: ++this.#seq, kind: "done", level };
      this.#publish();
      return;
    }
    const opId = this.#newId();
    this.#failed = undefined;
    this.#op = { opId, level, sentAt: this.#now() };
    // an answer may come before this returns (not connected: at once), and is taken then; one the session wouldn't send ends in words
    if (!chat.setAutonomy(opId, level, drawn.version, drawn.store) && this.#op?.opId === opId) {
      this.#op = undefined;
      this.#failed = { level, why: "refused" };
    }
    this.#publish();
  }

  /** The level the screen is given, made anew only when what it would draw, or what a change of it would name, differs. */
  #draw(view: AutonomyLink["autonomy"]): AutonomyShown | undefined {
    if ((view.state !== "set" && view.state !== "unavailable") || view.version === undefined || view.store === undefined) return undefined;
    const level = view.state === "set" ? view.level : undefined;
    const at = view.state === "set" ? view.at : undefined;
    const actsFirst = view.state === "set" && level === "transcendence" ? view.actsFirst : undefined;
    const was = this.#shown;
    const from = was === undefined ? undefined : this.#from.get(was);
    if (
      was !== undefined &&
      from !== undefined &&
      from.version === view.version &&
      from.store === view.store &&
      was.level === level &&
      was.at === at &&
      was.actsFirst === actsFirst
    ) {
      return was;
    }
    const shown: AutonomyShown = {
      ...(level === undefined ? {} : { level }),
      ...(at === undefined ? {} : { at }),
      ...(actsFirst === undefined ? {} : { actsFirst }),
    };
    this.#from.set(shown, { version: view.version, store: view.store });
    return shown;
  }

  #status(view: AutonomyLink["autonomy"] | undefined, now: number): AutonomyStatus {
    const state = view?.state ?? "offline";
    if (state !== "waiting") this.#openSince = undefined;
    switch (state) {
      case "set":
        this.#waitingSince = undefined;
        return this.#chat?.getSnapshot().isCompanion === true ? "browser" : "ready";
      case "unavailable":
        this.#waitingSince = undefined;
        return this.#chat?.getSnapshot().isCompanion === true ? "browser" : "unavailable";
      case "unsupported":
        this.#waitingSince = undefined;
        return "older";
      case "waiting":
        // a sealed Sylo without keys sends its presence alone: the level comes with the rest, once a device brings keys
        if (this.#held) {
          this.#openSince = undefined;
          this.#waitingSince = undefined;
          return "locked";
        }
        this.#openSince ??= now;
        return now - this.#openSince >= READ_GRACE_MS ? "silent" : "loading";
      default:
        if (this.#chat !== undefined && this.#offline) {
          this.#waitingSince = undefined;
          return "offline";
        }
        this.#waitingSince ??= now;
        return now - this.#waitingSince >= READ_GRACE_MS ? "offline" : "loading";
    }
  }

  #publish(): void {
    const view = this.#chat?.autonomy;
    this.#seen = view?.state;
    const now = this.#now();
    const before = this.#shown;
    const drawn = view === undefined ? undefined : this.#draw(view);
    // an older Sylo, or no session: nothing read before is a level there
    if (drawn !== undefined || view === undefined || view.state === "unsupported") this.#shown = drawn;
    // read otherwise than this device was showing it, with no change from here on its way: another device's, said once
    if (before !== undefined && this.#shown !== undefined && this.#shown !== before && this.#shown.level !== before.level && this.#op === undefined) {
      this.#said = { seq: ++this.#seq, kind: "moved" };
    }
    const status = this.#status(view, now);
    const op = this.#op;
    let held: AutonomyHeld | undefined;
    if (op !== undefined) {
      if (view === undefined || view.state === "offline") held = "offline";
      else if (view.ops.get(op.opId)?.waiting === "keys") held = "locked";
      else if (now - op.sentAt >= SLOW_MS) held = "slow";
    }
    const next: AutonomyState = {
      status,
      ...(this.#shown === undefined ? {} : { shown: this.#shown }),
      ...(op === undefined ? {} : { doing: { level: op.level, ...(held === undefined ? {} : { held }) } }),
      ...(this.#failed === undefined ? {} : { failed: this.#failed }),
      ...(this.#said === undefined ? {} : { said: this.#said }),
    };
    this.#wake(now);
    // why: a connection that comes back publishes several times with nothing moved, and each one told the Vault step, which made every screen
    // that reads the run book draw again (features/chat/cards/browser/vault-bind.ts)
    if (sameState(this.#state, next)) return;
    this.#state = next;
    for (const listener of [...this.#listeners]) listener();
  }

  /** Wakes when the next thing time changes is due: the wait for a level outrunning its grace, a change turning slow. */
  #wake(now: number): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const due: number[] = [];
    for (const since of [this.#waitingSince, this.#openSince]) {
      if (since !== undefined && now - since < READ_GRACE_MS) due.push(since + READ_GRACE_MS);
    }
    if (this.#op !== undefined && now - this.#op.sentAt < SLOW_MS) due.push(this.#op.sentAt + SLOW_MS);
    if (due.length === 0) return;
    this.#timer = setTimeout(() => this.#publish(), Math.max(0, Math.min(...due) - now) + 20);
  }
}

/** Whether two states draw the same screen: the level, a failure and what was said are each made anew only when they differ. */
function sameState(a: AutonomyState, b: AutonomyState): boolean {
  return (
    a.status === b.status &&
    a.shown === b.shown &&
    a.failed === b.failed &&
    a.said === b.said &&
    a.doing?.level === b.doing?.level &&
    a.doing?.held === b.doing?.held &&
    (a.doing === undefined) === (b.doing === undefined)
  );
}

/** What your Sylo's answer to a change means for the person, where it wasn't made (rule 225's codes). */
function whyOf(event: Extract<AutonomyEvent, { kind: "autonomy_result" }>): AutonomyWhy {
  if (event.outcome === "offline" || event.outcome === "unknown") return event.outcome;
  switch (event.code) {
    case "busy":
      return "busy";
    case "changed":
      return "changed";
    // a browser logged in through a phone holds no keys and sets nothing (rule 253)
    case "device_required":
      return "device";
    // the change named the marker of a store your Sylo no longer holds (rule 176): it read its level again
    case "stale":
      return "reread";
    default:
      return "refused";
  }
}
