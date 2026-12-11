/**
 * A signed-in build's "What Sylo keeps": the person's one setting, read and changed over the chat's own connection (client protocol,
 * rules 155 to 165). Your Sylo keeps it, sealed, and is held to it wherever it writes a note; it sends it in each connection's sync
 * and to every device whenever it changes. This file turns what the chat's session reads into what the screen draws (./source), and
 * carries each change the person asks for. Nothing here opens a connection, reads a record or keeps anything on the device.
 *
 *   const keeping = new LiveKeeping({ newId });   // ./live-link.ts makes the app's one, and links it to the session's chat
 *   keeping.link(chat);                           // for as long as that chat is the session's
 *
 * WHAT IT WILL NOT DO
 * - Show what was pressed as if it were so. A switch reads as your Sylo last answered it; a change shows as on its way until its
 *   answer, and then the setting reads as your Sylo sent it. An answer that never comes ends in words, never in a spinner.
 * - Change a setting that isn't the one the person was looking at. Every change is asked for with the setting as it was drawn, and
 *   is sent as the whole setting made from that one, naming the version it was read at: never a version read afresh as the person
 *   presses. If the setting held has moved on since it was drawn, nothing is sent and the screen says it changed. Your Sylo checks
 *   the version again on its side, and answers `changed` with the setting as it is.
 * - Change a setting of another storage of your Sylo's. A version counts in one store, and your Sylo marks the store with every
 *   setting it sends (rule 176): the marker read with a setting is kept with what was drawn from it and named in the change, never
 *   read afresh. A change drawn under a marker the session no longer holds is sent nowhere, and one your Sylo holds another marker
 *   for is refused (`stale`); either way the screen says the setting was read again. A Sylo of the minor before marks none.
 * - Send two changes at once. Each is the whole setting from one version, so a second from the same version would only be refused:
 *   one goes, and nothing else is taken until it is answered.
 * - Send a topic your Sylo would refuse. A topic is checked with the protocol's own check (./change) before anything is sent.
 * - Show a setting where there is none. Until one is read there is nothing to show. An older Sylo has no setting: what was read
 *   before is let go and nothing is shown. A setting your Sylo can't read is never shown as one: the screen is given what setting
 *   it again would write, marked as that.
 *
 * A SETTING YOUR SYLO CAN'T READ
 * Your Sylo then adds no notes, and the one way to mend it from a device is to set the setting anew, naming the version its answer
 * carried (rule 162). `{ kind: "again" }` does that. What it writes is what the screen was given to show, one of three things:
 * - the setting this device last read under this session, exactly, when the record that can't be read is of the very version it
 *   read, in the very store (the marker your Sylo sends with it, where it sends one): it broke where it lay, and nothing happened
 *   in between that this device didn't see;
 * - when it is of any other version, the topics and "say" as last read with "Remember new things" OFF: the person may have turned
 *   remembering off on another device since, and setting it again must never be what turns it back on;
 * - when this device read none, a setting with remembering off, saying when it remembers on, and nothing left out.
 * Off, because that leaves your Sylo doing what it does while the setting can't be read (adding nothing) until the person turns on
 * what they want, by the switch that says so, where "on" would start it noting things on one press of a button that says nothing
 * of it.
 *
 * WHAT IS HELD, AND FOR HOW LONG
 * In memory only: the setting last read (its topics among it), the one change on its way, and what became of the last. A lost
 * connection keeps the setting last read, to show while it comes back, with every control off. All of it is one session's: linking
 * lets go of everything, and so does unlinking, so one account's topics never show under another's session. With no session linked
 * nothing is held and nothing asked is kept.
 *
 * Nothing here is logged or reported: the topics a person leaves out are theirs.
 */
import { type KeepingSetting, sameKeeping } from "@sylo/protocol/client/keeping";

import type { ChatSnapshot, ChatStore, KeepingEvent } from "@/core/chat/store";

import { isAlreadySo, settingAfter } from "./change";
import type { KeepingChange, KeepingDoes, KeepingHeld, KeepingSaid, KeepingShown, KeepingSource, KeepingState, KeepingStatus, KeepingWhy } from "./source";

/** What this file needs of the chat: src/core's chat store has it. */
export type KeepingLink = Pick<ChatStore, "keeping" | "setKeeping" | "onKeeping" | "subscribe"> & {
  getSnapshot(): Pick<ChatSnapshot, "isOpen" | "status" | "isSyncHeld">;
};

export type LiveKeepingOptions = {
  now?: () => number;
  /** A fresh random id for each change. */
  newId: () => string;
};

/** How long the setting may take to come before the screen says so in words, in place of its bones. */
export const READ_GRACE_MS = 10_000;
/** How long a change may go unanswered on an open connection before the screen says it is still waiting. */
export const SLOW_MS = 20_000;

/**
 * What setting it again starts over with where this device read no setting to write back: remembering off, so your Sylo goes on
 * adding nothing until the person turns it on (see the header).
 */
export const STARTS_OVER: KeepingSetting = Object.freeze({ remember: false, say: true, leaveOut: Object.freeze([]) as readonly string[] });

/** Lost, and not just between a restart's quick reconnects: the rule the chat's own presence goes by (features/chat/thread-map.ts). */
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

/** The setting last read under this session: what your Sylo sent, the version a change of it names, and the marker of the store that version counts in. */
type Read = { readonly setting: KeepingSetting; readonly version: number; readonly at?: number; readonly store?: string };

/**
 * What a drawn setting was drawn from: the version a change made from it names, the marker that version was read under (none from a
 * Sylo that marks none), and whether it is a setting to write anew.
 */
type Drawn = { readonly version: number; readonly anew: boolean; readonly store?: string };

type Op = { readonly opId: string; readonly change: KeepingChange; readonly sentAt: number };

export class LiveKeeping implements KeepingSource {
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #listeners = new Set<() => void>();
  #chat: KeepingLink | undefined;
  #unhear: (() => void) | undefined;
  #read: Read | undefined;
  #shown: KeepingShown | undefined;
  /** What each setting handed to the screen was drawn from. A setting drawn under one session names nothing under the next. */
  #from = new WeakMap<KeepingShown, Drawn>();
  #op: Op | undefined;
  #failed: KeepingState["failed"];
  #said: KeepingSaid | undefined;
  #seq = 0;
  /** The setting read otherwise while a change from here was on its way, and nothing has been said of it yet. */
  #movedUnder = false;
  /** When the wait for a connection began: this device lost its Sylo, and has read no setting since. */
  #waitingSince: number | undefined;
  /** When the connection that is open now began to wait for its setting. */
  #openSince: number | undefined;
  #offline = false;
  #held = false;
  /** How the session's own view of the setting stood when last published: a connection opening on an older Sylo says so by no event. */
  #seen: KeepingLink["keeping"]["state"] | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #state: KeepingState = { status: "loading" };

  constructor(options: LiveKeepingOptions) {
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId;
  }

  /** Reads `chat`'s setting from now on, in place of any linked before. */
  link(chat: KeepingLink): void {
    if (this.#chat === chat) return;
    this.unlink();
    // whatever was held while no session was linked is not this session's to show: the person signing in may be another
    this.#letGo();
    this.#chat = chat;
    const unhear = chat.onKeeping((event) => this.#heard(event));
    // the connection coming and going changes what the screen says, and no keeping event says so while it is only retrying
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

  /** Lets go of the chat linked, or of `chat` if it is the one: the setting read from it, and everything asked of it, go with it. */
  unlink(chat?: KeepingLink): void {
    if (this.#chat === undefined || (chat !== undefined && chat !== this.#chat)) return;
    this.#unhear?.();
    this.#unhear = undefined;
    this.#chat = undefined;
    this.#letGo();
    this.#publish();
  }

  /** Lets go of everything held: the setting read and what was drawn from it, the change on its way, and what was said of the last. */
  #letGo(): void {
    this.#read = undefined;
    this.#shown = undefined;
    this.#from = new WeakMap();
    this.#op = undefined;
    this.#failed = undefined;
    this.#said = undefined;
    this.#movedUnder = false;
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

  readonly getState = (): KeepingState => this.#state;

  readonly does: KeepingDoes = {
    change: (shown, change) => this.#change(shown, change),
    settle: () => {
      if (this.#failed === undefined) return;
      this.#failed = undefined;
      this.#publish();
    },
  };

  /**
   * Whether this device shows "Remembered" under a reply (`say`), by the setting last read under this session. Until one is read it
   * does, as it does where there is no setting at all: a receipt is hidden only because the person's setting says so.
   */
  get says(): boolean {
    return this.#read?.setting.say ?? true;
  }

  // ───────────────────────────────────────── what your Sylo says

  #connectionMoved(): void {
    const chat = this.#chat;
    if (chat === undefined) return;
    const snapshot = chat.getSnapshot();
    const offline = isOffline(snapshot);
    const held = snapshot.isSyncHeld;
    if (offline === this.#offline && held === this.#held && chat.keeping.state === this.#seen) return;
    this.#offline = offline;
    this.#held = held;
    this.#publish();
  }

  #heard(event: KeepingEvent): void {
    if (event.kind === "keeping_result") this.#answered(event);
    else this.#publish();
  }

  /**
   * Your Sylo's answer to the change on its way; an answer to any other is nobody's here.
   *
   * A change is said to be made when your Sylo says so, and also when it turns the change down while the setting it keeps already
   * reads as asked: a change sent again after a lost connection is refused (`changed`, or `busy`) when another device has changed
   * something else since the first sending was carried out, and "it wasn't changed" would then be untrue of a switch that is where
   * the person put it. Only a setting read on this connection counts for that, never one last read on another.
   */
  #answered(event: Extract<KeepingEvent, { kind: "keeping_result" }>): void {
    const op = this.#op;
    if (op === undefined || op.opId !== event.opId) return;
    this.#op = undefined;
    const under = this.#movedUnder;
    this.#movedUnder = false;
    const view = this.#chat?.keeping;
    const so = view?.state === "set" && view.setting !== undefined && isAlreadySo(view.setting, op.change);
    if (event.outcome === "done" || (so && (event.outcome === "refused" || event.outcome === "unknown"))) {
      this.#failed = undefined;
      this.#said = { seq: ++this.#seq, kind: "done", change: op.change };
    } else {
      const why = whyOf(event);
      this.#failed = { change: op.change, why };
      // the setting moved while this change was on its way, and the answer says nothing of that (`changed` does, in its own words).
      // Unless it moved to what was asked from here (this very change carried out, its answer lost), it was another device's doing,
      // and is said as that now
      const mine = this.#read !== undefined && isAlreadySo(this.#read.setting, op.change);
      if (under && why !== "changed" && !mine) this.#said = { seq: ++this.#seq, kind: "moved" };
    }
    this.#publish();
  }

  // ───────────────────────────────────────── what the person asks

  #change(shown: KeepingShown, change: KeepingChange): void {
    const chat = this.#chat;
    // with no session there is nobody to ask, and nothing asked is kept for the next one
    if (chat === undefined || this.#op !== undefined) return;
    const drawn = this.#from.get(shown);
    if (drawn === undefined) return;
    // only a setting that is your Sylo's now, or one it says it can't read, is changed: not one shown as last read
    const status = this.#state.status;
    if (status !== "ready" && status !== "unavailable") return;
    // a setting that can't be read takes one thing, being set again; a setting that can takes anything but that. That goes for what
    // is held now as for what the press was drawn from: a switch drawn before the setting broke changes nothing, and says nothing
    // (the page says why over its controls)
    const again = change.kind === "again";
    if (drawn.anew !== again || (status === "unavailable") !== again) return;
    if (shown !== this.#shown) {
      // drawn from a setting that has moved on since: the press was aimed at what it read then. Under another marker it was not
      // changed on a device: your Sylo read it again, and its versions count afresh
      const now = this.#shown === undefined ? undefined : this.#from.get(this.#shown);
      this.#failed = { change, why: now !== undefined && now.store !== drawn.store ? "reread" : "changed" };
      this.#publish();
      return;
    }
    const after = settingAfter(shown.setting, change);
    if (after === undefined) return;
    if ("problem" in after) {
      this.#failed = { change, why: after.problem };
      this.#publish();
      return;
    }
    const opId = this.#newId();
    this.#failed = undefined;
    this.#op = { opId, change, sentAt: this.#now() };
    // an answer may come before this returns (not connected: at once), and is taken then. A change the session wouldn't send at all
    // ends here, in words, as if your Sylo had turned it down.
    // under the marker the drawn setting was read with: the session sends nothing under one it no longer holds (rule 176)
    if (!chat.setKeeping(opId, after.setting, drawn.version, drawn.store) && this.#op?.opId === opId) {
      this.#op = undefined;
      this.#failed = { change, why: "refused" };
    }
    this.#publish();
  }

  // ───────────────────────────────────────── what the screen reads

  /**
   * Takes in the setting the session holds now, when it holds one; whether it reads otherwise than the one held before, and then
   * whether that is another device's change (`moved`) or your Sylo reading it again under another store's marker (`reread`).
   */
  #take(view: KeepingLink["keeping"]): "moved" | "reread" | undefined {
    if (view.state === "unsupported") {
      // an older Sylo has no setting: one read before (from a newer one) holds nothing there
      this.#read = undefined;
      return undefined;
    }
    if (view.state !== "set" || view.setting === undefined || view.version === undefined) return undefined;
    const before = this.#read;
    const read: Read = {
      setting: view.setting,
      version: view.version,
      ...(view.at === undefined ? {} : { at: view.at }),
      ...(view.store === undefined ? {} : { store: view.store }),
    };
    const same = before !== undefined && before.version === read.version && before.at === read.at && before.store === read.store;
    if (before !== undefined && same && sameKeeping(before.setting, read.setting)) return undefined;
    this.#read = read;
    if (before === undefined || sameKeeping(before.setting, read.setting)) return undefined;
    return before.store === read.store ? "moved" : "reread";
  }

  /** The setting the screen is given, made anew only when what it would draw, or what a change of it would name, differs. */
  #draw(setting: KeepingSetting, drawn: Drawn, more: { at?: number | undefined; anew?: "last" | "older" | "fresh" }): KeepingShown {
    const was = this.#shown;
    const from = was === undefined ? undefined : this.#from.get(was);
    if (
      was !== undefined &&
      from !== undefined &&
      from.version === drawn.version &&
      from.store === drawn.store &&
      from.anew === drawn.anew &&
      was.at === more.at &&
      was.anew === more.anew &&
      sameKeeping(was.setting, setting)
    ) {
      return was;
    }
    const shown: KeepingShown = { setting, ...(more.at === undefined ? {} : { at: more.at }), ...(more.anew === undefined ? {} : { anew: more.anew }) };
    this.#from.set(shown, drawn);
    return shown;
  }

  #status(view: KeepingLink["keeping"] | undefined, now: number): KeepingStatus {
    const state = view?.state ?? "offline";
    // two waits, each with its own clock: for a connection, from when this device lost its Sylo; and for the setting, from when the
    // connection that is open now opened. A connection that took its time to open is not one whose setting never came
    if (state !== "waiting") this.#openSince = undefined;
    switch (state) {
      case "set":
        this.#waitingSince = undefined;
        return "ready";
      case "unavailable":
        this.#waitingSince = undefined;
        return "unavailable";
      case "unsupported":
        this.#waitingSince = undefined;
        return "older";
      case "waiting":
        // a sealed Sylo without keys sends its presence alone: the setting comes with the rest, once a device brings keys
        if (this.#held) {
          this.#openSince = undefined;
          this.#waitingSince = undefined;
          return "locked";
        }
        this.#openSince ??= now;
        if (now - this.#openSince >= READ_GRACE_MS) return "silent";
        return this.#read === undefined ? "loading" : "checking";
      default:
        if (this.#chat !== undefined && this.#offline) {
          this.#waitingSince = undefined;
          return "offline";
        }
        // between connections, or not linked yet: on its way for a while, then words
        this.#waitingSince ??= now;
        if (now - this.#waitingSince >= READ_GRACE_MS) return "offline";
        return this.#read === undefined ? "loading" : "checking";
    }
  }

  #publish(): void {
    const chat = this.#chat;
    const view = chat?.keeping;
    this.#seen = view?.state;
    const now = this.#now();
    const moved = view === undefined ? undefined : this.#take(view);
    // changed somewhere else while this device showed it. With a change on its way from here nothing is said yet: its answer says
    // whether this is that change made, or another's that it lost to. Read again by your Sylo, it is said as that, once: where a
    // change from here was just turned down for it, that sentence has said so already
    if (moved === "reread" && this.#op === undefined) {
      if (this.#failed?.why !== "reread") this.#said = { seq: ++this.#seq, kind: "moved", reread: true };
    } else if (moved !== undefined && this.#op === undefined) this.#said = { seq: ++this.#seq, kind: "moved" };
    else if (moved !== undefined) this.#movedUnder = true;
    const status = this.#status(view, now);
    const read = this.#read;
    if (status === "unavailable" && view?.version !== undefined) {
      // the very record this device read: the same version of the same store. Under another marker the number may be another
      // setting's (rule 176), so it is no more this device's reading than a later version is, and is written with remembering off
      const isLast = read !== undefined && read.version === view.version && read.store === view.store;
      const anew = read === undefined ? "fresh" : isLast ? "last" : "older";
      const setting = read === undefined ? STARTS_OVER : anew === "last" ? read.setting : { ...read.setting, remember: false };
      this.#shown = this.#draw(setting, { version: view.version, anew: true, ...(view.store === undefined ? {} : { store: view.store }) }, { anew });
    } else if (read !== undefined) {
      this.#shown = this.#draw(
        read.setting,
        { version: read.version, anew: false, ...(read.store === undefined ? {} : { store: read.store }) },
        { at: read.at },
      );
    } else {
      this.#shown = undefined;
    }
    const op = this.#op;
    let held: KeepingHeld | undefined;
    if (op !== undefined) {
      // the session's own word for it, which is current inside the very step that closed the connection (the chat's snapshot follows)
      if (view === undefined || view.state === "offline") held = "offline";
      else if (view.ops.get(op.opId)?.waiting === "keys") held = "locked";
      else if (now - op.sentAt >= SLOW_MS) held = "slow";
    }
    this.#state = {
      status,
      ...(this.#shown === undefined ? {} : { shown: this.#shown }),
      ...(op === undefined ? {} : { doing: { change: op.change, ...(held === undefined ? {} : { held }) } }),
      ...(this.#failed === undefined ? {} : { failed: this.#failed }),
      ...(this.#said === undefined ? {} : { said: this.#said }),
    };
    this.#wake(now);
    for (const listener of [...this.#listeners]) listener();
  }

  /** Wakes when the next thing time changes is due: the wait for a setting outrunning its grace, a change turning slow. */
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

/** What your Sylo's answer to a change means for the person, where it wasn't made. */
function whyOf(event: Extract<KeepingEvent, { kind: "keeping_result" }>): KeepingWhy {
  if (event.outcome === "offline" || event.outcome === "unknown") return event.outcome;
  switch (event.code) {
    case "busy":
      return "busy";
    case "changed":
      return "changed";
    // the change named the marker of a store your Sylo no longer holds: the session's own word for it, or your Sylo's (rule 176)
    case "stale":
      return "reread";
    default:
      return "refused";
  }
}
