// When your Sylo asks the backend to notify the person (backend API spec, rule 111). Two things do:
//
// 1. Something that waits on the person: a card (an approval, a choice, a routine), a confirm card, a sign-in or a payment request, a Vault
//    request, a browser task's hand-over, a coding session that waits. Every one goes through `Notifier.ask`, the one boundary, and pushes
//    exactly once per id once its 2 second window ends if it still waits. It is never held back by how many apps are connected, which is in front,
//    the gap between asks or the hourly limit: the server cannot know which device the person is holding, and the phone draws nothing while
//    Sylo is in front on it. Each push carries its own sealed notice, which names the ask (`ask`) and says it in one line from `askTitle`.
// 2. A message of your Sylo, or a task done, while none of their apps is connected. A burst collapses into one twice over: the asks of a short
//    window become one ask, of the strongest kind seen in it (a task, then a message), so a run that ends with a message sends one
//    notification and not two; and the asks themselves are at most one every 15 seconds, and while one is unread, at most 20 an hour. What it
//    keeps for that is the times of its asks in its own storage, content-free.
// The ask names a kind (`card`, `task` or `message`; the backend and the push service see only that) and, when keys allow, a notice: what it had to say,
// sealed to the person's devices (rules 108 and 109), so the push service and the backend carry words only they can open.
import { isProgressMessage, isQuietMessage, type ServerFrame } from "@sylo/protocol/client/frames";
import {
  NOTICE_APP_BODY_CHARS,
  NOTICE_APP_TITLE_CHARS,
  NOTICE_ITEM_CHARS,
  NOTICE_LINE_CHARS,
  NOTICE_MAX_ITEMS,
  type Notice,
  type NoticeItem,
  type NoticeScope,
  noticeLabel,
  noticePlaintext,
  noticeSchema,
  noticeText,
  REMOTE_SESSION_KEY,
} from "@sylo/protocol/client/notice";
import { appWords } from "@sylo/protocol/client/work-source";
import { AppDayCounts } from "./hub-apps/day-counts.ts";
import { errorName, type Log, logEvent } from "./log.ts";
import { codingNotice, type NoticeWords, noticeWords } from "./notice-words.ts";

export type NotifyKind = "message" | "card" | "task";

/** The kinds of a window that is weighed against the throttles: a task done outranks a message. An ask that waits on the person is never one of them. */
type QuietKind = Exclude<NotifyKind, "card">;
const STRENGTH = { message: 0, task: 1 } as const satisfies Record<QuietKind, number>;

/** How long an ask waits for the others of its burst, provisional: a run that ends and writes its message does so well inside it. */
export const NOTIFY_WINDOW_MS = 2000;
/**
 * The longest a quiet `message` window that a turn's frame opened is held open while the turn runs: a reply is an opener and an answer, written some
 * seconds apart, and the person is told once, with both. Past it a turn stuck that long is news, and the window asks with what it has.
 */
export const NOTIFY_TURN_HOLD_MS = 120_000;

/**
 * The longest a delegated reply's push is held while another task of the same turn is still working: a turn that started two tasks tells the person once,
 * with both replies. Past it the held replies ask with what they have. Not kept across a restart.
 */
export const NOTIFY_TASKS_HOLD_MS = 600_000;

/** The least time between two asks, and the most asks in any hour while the person hasn't opened an app since the last; both provisional. */
export const NOTIFY_EVERY_MS = 15_000;
export const NOTIFY_UNREAD_PER_HOUR = 20;
const HOUR_MS = 60 * 60_000;

/** When your Sylo last asked to notify, the times of its asks within the hour while unread, and whether no client connection has opened since: kept so a restart keeps a burst collapsed. */
const ASKED_KEY = "notify.asked";
const ASKS_KEY = "notify.asks";
const UNREAD_KEY = "notify.unread";
/**
 * When the oldest quiet ask still held back for a client connection counted as watching (which may have died with no close) was held, and when the newest of
 * each kind was: times and kinds, content-free, so the look when that connection would turn silent survives a hibernation (the words held are in memory only).
 */
const WATCHED_KEY = "notify.watched";
/** Whether the newest ask the backend took reached a device. */
const REACHED_KEY = "notify.reached";
/** The asks pushed, as `[id, when]` pairs: an ask pushes once, whatever is broadcast again or restarts. At most `PUSHED_MAX`, none older than a day. */
const PUSHED_KEY = "notify.pushed";
export const PUSHED_MAX = 256;
const PUSHED_KEPT_MS = 24 * HOUR_MS;
/** The most asks known to be waiting, by id, from the frames that opened and ended them. */
const WAITING_MAX = 256;
/** How long after a sign-in request ended `ended` (replaced by a newer one, or its box gone) a request of the same run still takes its card's place: the next one opens in the same breath. */
const SIGNIN_REPLACED_MS = 60_000;

/**
 * What a Hub tool app's notices are held to (`sylo.notify`, apps spec, rule 18): this many a UTC day for each app and across all apps, one each this many
 * milliseconds for each app, and none in the person's quiet hours (from `QUIET_FROM` o'clock to `QUIET_UNTIL` in the hours of the person's zone).
 */
export const APP_NOTICES_A_DAY = 10;
export const APP_NOTICES_A_DAY_ACROSS = 30;
export const APP_NOTICE_EVERY_MS = 5 * 60_000;
export const QUIET_FROM = 22;
export const QUIET_UNTIL = 8;
/** When each app's newest notice was sent, by app id: at most this many apps, none older than `APP_NOTICE_EVERY_MS`. Times and app ids only. */
const APP_LAST_KEY = "notify.app.last";
const MOST_APPS = 32;

/** The most run titles kept to name a task that finished, and pieces of one window kept to say it. */
const MAX_TITLES = 64;
/** The most live runs and turns remembered to hold a delegated reply's push: a run that never ends is forgotten after this many newer ones. */
const MAX_TURN_RUNS = 64;
const MAX_PIECES = 32;
const NAME_CHARS = 40;
/** The most code points of a routine's title in a card's line: a name, not a sentence. */
const ROUTINE_TITLE_CHARS = 60;
/** The most code points of a finished task's own line when the first line of its result goes under it. */
const TASK_HEAD_CHARS = 70;

/** What a window has to say, in the words a notice carries; `thread` is a side chat's id, absent for the main chat. */
type Piece =
  | { readonly kind: "message"; readonly item: NoticeItem; readonly thread: string | undefined; readonly runId?: string; readonly due: () => boolean }
  | { readonly kind: "task"; readonly text: string; readonly thread: string | undefined; readonly runId?: string; readonly due: () => boolean };

/** A quiet ask held back while a client connection counted as watching, as `#want` was given it. */
interface Watched {
  readonly kind: QuietKind;
  readonly due: () => boolean;
  readonly piece: (due: () => boolean) => Piece | undefined;
  readonly turnWrote: boolean;
  /** When it was held back: a connection heard after then had it. */
  readonly at: number;
}

/** What `WATCHED_KEY` keeps: when the oldest ask still held was held, and the newest of each kind. */
interface WatchMark {
  readonly since: number;
  readonly message?: number;
  readonly task?: number;
}

/** What a window asks for when it is quiet: the strongest kind, its words as they stand, and the words sealed earlier. */
interface QuietAsk {
  readonly kind: QuietKind;
  readonly notice: Notice | undefined;
  readonly earlier: { readonly json: string; readonly sealed: SealedNotice } | undefined;
}

/** A notice sealed for the ask: its id and its envelope, in base64url. */
export interface SealedNotice {
  readonly id: string;
  readonly envelope: string;
  /** The scope it was sealed under, which the backend is never told: words sealed under the conversation are not sealed again under `core`. */
  readonly scope?: NoticeScope;
}

export interface NotifierHost {
  /** Where events go: Workers Logs, and your Sylo's record (client protocol, rule 166). Workers Logs alone when absent. */
  readonly log?: Log;
  readonly kv: Pick<SyncKvStorage, "get" | "put" | "delete">;
  /** How many of the person's client connections are open: a host's, such as a Mac's, isn't one. */
  readonly clients: () => number;
  /** A host's registrable domain by the core's pinned public suffix list (the card on a device reads sites the same way); none without keys, and the host stands. */
  readonly siteOf?: (host: string) => string | undefined;
  /** The name the person gave their Sylo, which a notice's title is; none until they gave one. */
  readonly agent?: () => string | undefined;
  /**
   * The title of the routine a routine card or a routine's confirm card is about, when keys can open it now: the card's own draft, or the routine kept.
   * None without keys; never logged. It names what waits for the person in the notice, which only their devices open.
   */
  readonly routineTitle?: (ref: { readonly card: string } | { readonly routine: string }) => string | undefined;
  /**
   * What an open approval card says it is for, as words (`actionWords`: "sending an email to a@b.c"), when keys can open the card now. None without
   * keys or for a card that is gone; never logged. It names what waits for the person in the notice, which only their devices open.
   */
  readonly approvalWords?: (cardId: string, language?: string) => string | undefined;
  /** The primary tag of the language the person reads (`ko`, `es`), in the lab mode only; none otherwise, and the words are English. */
  readonly language?: () => string | undefined;
  /** The side chat a live run is in, from the runs' own record (it outlives this object's memory); none for the main chat or a run it does not know. */
  readonly runThread?: (runId: string) => string | undefined;
  /**
   * Whether every device of the person says it reads the key of a coding session in a notice (capability `notice_session`). A notice is one envelope for
   * all of their devices, so it carries the key only when none of them would fail to open it; none: never.
   */
  readonly sessionNotices?: () => boolean;
  /** Seals a notice to the person's devices under a fresh id (backend API spec, rule 108): none while the keys are not released or the notice does not fit. */
  readonly seal?: (notice: Notice) => SealedNotice | undefined;
  /** Asks the backend, with a sealed notice when one was made: whether it took the ask, and how many devices it reached. */
  readonly ask: (
    kind: NotifyKind,
    notice?: SealedNotice,
  ) => Promise<{ readonly ok: true; readonly sent: number } | { readonly ok: false; readonly code: string }>;
  /** The person's time zone (an IANA name), when known: the hours an app's notice is not sent in are theirs. UTC where none is known. */
  readonly zone?: () => string | undefined;
  /** Keeps the object alive until the ask is answered. */
  readonly keepAlive: (work: Promise<void>) => void;
  readonly now: () => number;
  /**
   * A quiet ask is held back while a client connection counts as watching, which may be one that died with no close: the host looks again when the last such
   * connection would turn silent (`watchedSince`, then `seen` or `unwatched`), and says whether it will. None, or false: it is dropped, as the app shows it.
   */
  readonly watching?: () => boolean;
  /** When a client connection that is not hidden was last heard (0 for none known): what was held back before then was its to show (`heardAt`). */
  readonly heard?: () => number;
  /** Waits out a window; a timer in a Durable Object. */
  readonly wait?: (ms: number) => Promise<void>;
  /** Whether a turn is running now: a window opened by a message the turn wrote is held while it does (`NOTIFY_TURN_HOLD_MS`). None: never held. */
  readonly turning?: () => boolean;
}

/**
 * The quiet notification a frame sent to the person's connections calls for: your Sylo's message, or a run that ended done (a run stopped or
 * failed says so in its own message, which asks as a message); none for the rest. What waits on the person is not one: it is an `Ask`.
 */
export function notifyKindOf(frame: ServerFrame): QuietKind | undefined {
  if (frame.type === "message") {
    // a task's progress line is the step chip in the chat, never a push, and a quiet message (a Heads-up that can wait) lands without one
    return frame.from === "sylo" && !isProgressMessage(frame.messageId) && !isQuietMessage(frame.messageId) ? "message" : undefined;
  }
  if (frame.type === "run_end") {
    return frame.outcome === "done" ? "task" : undefined;
  }
  return undefined;
}

/**
 * What an ask says it is, in the words the card itself shows (client protocol, rules 113, 228, 591, 746, 824): the input of `askTitle`. Never a
 * secret (a code, a password, a username, a card's number), a URL path, or a host the card does not show.
 */
export type AskWords =
  | { readonly kind: "approval"; readonly action?: string | undefined; readonly task?: string | undefined }
  | { readonly kind: "question"; readonly question: string }
  | { readonly kind: "routine"; readonly routine?: string | undefined }
  | { readonly kind: "confirm"; readonly command?: string | undefined; readonly routine?: string | undefined }
  | { readonly kind: "signin"; readonly site?: string | undefined }
  | { readonly kind: "payment" }
  | { readonly kind: "vault"; readonly ask: VaultAskWords }
  | { readonly kind: "handover"; readonly task?: string | undefined }
  | { readonly kind: "coding"; readonly line: string };

/** The part of a Vault request a notification line is made of: what it changes and a login's site, never a username, a card's name or a level. */
export type VaultAskWords =
  | { readonly what: "login"; readonly op: "add" | "edit"; readonly site?: string | undefined }
  /** A login your Sylo is making: the push says only that something waits, never the site. */
  | { readonly what: "login"; readonly op: "make" }
  | { readonly what: "card"; readonly op: "add" | "edit" }
  | { readonly what: "autonomy" }
  | { readonly what: "details" };

/** A host name as a card shows one: letters, digits, dots and hyphens alone, so nothing of a URL (a path, a query, a user) can ride in it. */
const HOST = /^(?=.{3,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;

/**
 * The one line a push says an ask in, from the words the card shows: what waits for the person, never an id. An approval says what it is for
 * (`Needs your OK: sending an email to a@b.c`), else which task it is for, else only that an OK is wanted; a question says the question; a routine's
 * card and confirmation name the routine by its title where keys allow; a sign-in names the site; a payment says only that one waits; a Vault
 * request says what it changes and, for a login, the site; a hand-over names its task; a coding session says its fixed line.
 */
export function askTitle(words: AskWords, language?: string): string {
  const w = noticeWords(language);
  const line = ((): string => {
    switch (words.kind) {
      case "approval":
        return w.needsOk(firstOf(words.action) ?? firstOf(words.task) ?? "");
      case "question":
        return words.question;
      case "routine":
        return routineAsk(words.routine, language);
      case "confirm":
        return words.command !== undefined ? w.needsOk(words.command) : routineAsk(words.routine, language);
      case "signin":
        return words.site !== undefined && HOST.test(words.site) ? w.signIn(words.site) : w.signInNeeded;
      case "payment":
        return w.payment;
      case "vault":
        return vaultLine(words.ask, w);
      case "handover":
        return w.takeControl(firstOf(words.task) ?? "");
      case "coding":
        return words.line;
    }
  })();
  const label = noticeLabel(line.replace(/:\s*$/, ""), NOTICE_LINE_CHARS);
  return label === "" ? w.needsYou : label;
}

// The words of a title part, or none when nothing readable is left of them.
function firstOf(text: string | undefined): string | undefined {
  const label = text === undefined ? "" : noticeLabel(text, NOTICE_LINE_CHARS);
  return label === "" ? undefined : label;
}

// What a Vault request changes, as the card says it: its kind, and the site of a login that names one. Never the username, a card's name, a level's
// word or the fields of the details asked for: the card shows those, a notification does not need them.
function vaultLine(ask: VaultAskWords, w: NoticeWords): string {
  switch (ask.what) {
    case "login":
      if (ask.op === "make") {
        return w.needsYou;
      }
      return w.vaultLogin(ask.op, ask.site !== undefined && HOST.test(ask.site) ? ask.site : undefined);
    case "card":
      return w.vaultCard(ask.op);
    case "autonomy":
      return w.autonomy;
    case "details":
      return w.details;
  }
}

/** What an ask that waits on the person is: `id` is the card's, the request's or the hand-over's; `open` says whether it still waits when the window ends. */
export interface Ask {
  readonly id: string;
  /** The side chat the ask is in; absent for the main chat. */
  readonly thread?: string | undefined;
  /** The one line it is pushed as (`askTitle`). */
  readonly title: string;
  /** What the line is made of, for an ask whose caller cannot know the person's language: the notifier then says it in theirs (`askTitle`) and `title` stands as the English. */
  readonly words?: AskWords;
  readonly open: () => boolean;
  /** The key of the coding session the ask is about (a coding session's ask only): sealed into the notice when every device of the person says it reads one (`sessionNotices`). */
  readonly session?: string | undefined;
}

/** A Hub tool app's notice, as the desk asks for it: the app's own words (`title`, `body`) and the name the signed Hub entry gives it (`from`). */
export interface AppNote {
  readonly app: string;
  /** The app's name from the signed Hub index, never from the app. */
  readonly from: string;
  readonly title: string;
  readonly body?: string | undefined;
  /** Whether the app still stands, asked again once the window has ended: a removed, held or updated app sends nothing. */
  readonly open: () => boolean;
}

/** How a notice of an app went: sent, held back for a time (`retryAfter`, in seconds), or refused. */
export type AppNoteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "rate_limited"; readonly retryAfter: number }
  | { readonly ok: false; readonly code: "too_large" | "invalid" | "unavailable" };

const limited = (retryAfter: number): AppNoteResult => ({ ok: false, code: "rate_limited", retryAfter: Math.max(1, Math.ceil(retryAfter)) });

export class Notifier {
  readonly #host: NotifierHost;
  readonly #log: Log;
  /** What was asked for in the window now open, if one is: each quiet kind, and whether it is still due when the window ends. */
  #window: { readonly kind: QuietKind; readonly due: () => boolean }[] | undefined;
  /** Whether the window's end is waited for now. */
  #scheduled: boolean = false;
  /** When the window now open opened, and whether a message a turn wrote is in it: such a window is held while the turn runs. */
  #openedAt: number = 0;
  #turnWindow: boolean = false;
  /** Ends the hold on a window at once (the turn ended, or an ask joined it); none when the window is not held now. */
  #release: (() => void) | undefined;
  /** The asks that wait on the person, in the window now open, by id: each is pushed when it ends, if it still waits. */
  readonly #pending = new Map<string, { readonly ask: Ask; sealed: SealedNotice | undefined }>();
  /** The ids the frames say wait now, oldest first: an ask frame opens one and the same ask's next state ends it. */
  readonly #waiting = new Set<string>();
  /**
   * The sign-in of each run that waits, by run id: the id of its first request (the card's, which the push names) and, once a request ended `ended`, when. A run has one
   * card that a newer request takes the place of, so the newer request is told under that id and pushes nothing more; the id leaves with the card's end or the run's.
   */
  readonly #signinCards = new Map<string, { readonly id: string; readonly site: string | undefined; ended: number | undefined }>();
  /** The asks pushed, by id and when; read from storage once and kept in step with it. */
  #pushedIds: Map<string, number> | undefined;
  /** The quiet asks held back while a client connection counted as watching, oldest first and bounded: weighed again by `unwatched`, dropped by `seen`. */
  #watched: Watched[] = [];
  /** `WATCHED_KEY` as read once: null when nothing is held. */
  #mark: WatchMark | null | undefined;
  /** What the window now open has to say, oldest first and bounded: a burst that fills it loses its oldest words. */
  #pieces: Piece[] = [];
  /**
   * The newest notice sealed for each quiet kind while the window was open. A routine's keys are dropped when it ends, which is before the window
   * does, so the words are sealed as they come and the ask uses them, sealed afresh only if they changed.
   */
  readonly #sealedBy = new Map<QuietKind, { readonly json: string; readonly sealed: SealedNotice }>();
  // The name the host last gave in this window: a routine's name is set only while its run is, which the window outlives.
  #named: string | undefined;
  /** The title and chat of the runs that started, by run id and in order started, so a run that ended says what it finished. */
  readonly #titles = new Map<string, { readonly title: string; readonly thread: string | undefined }>();
  /** The turn that started each run that is live, by run id (`run_start.turn`, capability `reply_tasks`), until it ends: a delegated reply is one push, with the task's words. */
  readonly #runTurns = new Map<string, string>();
  /** The opener of a turn that started a task, as pushes of its own: withdrawn once the task starts, by turn. An opener never pushes alone. */
  readonly #openers = new Map<string, { gone: boolean }[]>();
  /** The messages of a turn held while another task of it works, by turn and in order; asked together when its last task ends or `NOTIFY_TASKS_HOLD_MS` passes. */
  readonly #heldReplies = new Map<string, ServerFrame[]>();
  // A host's lookup of a routine's title that throws is no reason to lose the notification: it then says "a routine".
  readonly #routineTitle = (ref: TitleRef): string | undefined => {
    try {
      return this.#host.routineTitle?.(ref);
    } catch {
      return undefined;
    }
  };

  constructor(host: NotifierHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
  }

  /**
   * A frame went out to the person's connections. One that opens or ends something that waits on the person (`askOf`) asks, or ends the ask, whoever
   * is connected; a message or a run that ended done may call for a quiet notification, which with a client connection open it does not. `open`,
   * when given, says besides whether an ask still waits (a payment request is open only while its desk holds it).
   */
  noticed(frame: ServerFrame, open?: () => boolean): void {
    if (frame.type === "run_start") {
      this.#remember(frame.runId, noticeLabel(frame.title, NOTICE_LINE_CHARS), frame.thread);
      if (frame.turn !== undefined) {
        this.#started(frame.runId, frame.turn);
      }
      return;
    }
    if (frame.type === "signin") {
      this.#signin(frame, open);
      return;
    }
    if (frame.type === "run_end") {
      this.#signinOver(frame.runId);
    }
    const asked = this.#askOf(frame);
    if (asked !== undefined) {
      if (asked.open) {
        const { id } = asked;
        this.#opened(id);
        this.ask({ ...asked.ask, open: () => this.#waiting.has(id) && (open?.() ?? true) });
      } else {
        this.#ended(asked.id);
      }
      // A run that ended done is also a task done.
      if (frame.type !== "run_end") {
        return;
      }
    }
    // A task a turn started ends in its own reply message, which is the push: the end adds no "task done" of its own.
    if (frame.type === "run_end" && this.#taskEnded(frame.runId)) {
      return;
    }
    const kind = notifyKindOf(frame);
    if (kind === undefined) {
      return;
    }
    if (frame.type === "message" && frame.from === "sylo" && frame.turn !== undefined) {
      this.#turnMessage(frame, kind);
      return;
    }
    this.#want(kind, this.#noClients, (inDue) => this.#pieceOf(frame, kind, inDue));
  }

  // A task of `turn` started: the turn's opener is no push of its own (it is withdrawn from the window it is in), and what the turn writes next while a task works is not pushed.
  #started(runId: string, turn: string): void {
    this.#runTurns.delete(runId);
    this.#runTurns.set(runId, turn);
    for (const oldest of this.#runTurns.keys()) {
      if (this.#runTurns.size <= MAX_TURN_RUNS) {
        break;
      }
      this.#runTurns.delete(oldest);
    }
    for (const opener of this.#openers.get(turn) ?? []) {
      opener.gone = true;
    }
    this.#openers.delete(turn);
  }

  // A run ended; whether a turn started it. When it was the turn's last live task, the replies held for the turn are asked now.
  #taskEnded(runId: string): boolean {
    const turn = this.#runTurns.get(runId);
    if (turn === undefined) {
      return false;
    }
    this.#runTurns.delete(runId);
    if (!this.#working(turn)) {
      this.#freed(turn);
    }
    return true;
  }

  // Whether a task `turn` started is live, other than `besides`.
  #working(turn: string, besides?: string): boolean {
    for (const [runId, each] of this.#runTurns) {
      if (each === turn && runId !== besides) {
        return true;
      }
    }
    return false;
  }

  // A message a turn is named for. Its own words (no run) while a task of the turn works are not a push, and before one starts are an opener, which the task's
  // start withdraws: the reply is the push. A task's reply (it names its run) is one while another task of the turn works is held for it.
  #turnMessage(frame: Extract<ServerFrame, { type: "message"; from: "sylo" }>, kind: QuietKind): void {
    const turn = frame.turn;
    if (turn === undefined) {
      return;
    }
    if (frame.runId === undefined) {
      if (this.#working(turn)) {
        return;
      }
      const opener: { gone: boolean } = { gone: false };
      this.#openers.delete(turn);
      this.#openers.set(turn, [...(this.#openers.get(turn) ?? []), opener].slice(-MAX_PIECES));
      for (const oldest of this.#openers.keys()) {
        if (this.#openers.size <= MAX_TURN_RUNS) {
          break;
        }
        this.#openers.delete(oldest);
      }
      // a window a turn's message opened is held while the turn runs
      this.#want(
        kind,
        () => !opener.gone && this.#noClients(),
        (inDue) => this.#pieceOf(frame, kind, inDue),
        true,
      );
      return;
    }
    // Only a task's reply waits for the other tasks of its turn: anything else a task says (its question, a hand-over line) may wait on the person and is never held.
    if (!frame.messageId.startsWith(`reply-${frame.runId}`)) {
      this.#want(kind, this.#noClients, (inDue) => this.#pieceOf(frame, kind, inDue));
      return;
    }
    if (this.#working(turn, frame.runId)) {
      this.#hold(turn, frame);
      return;
    }
    // the turn's other replies held before this one go first, in order
    this.#freed(turn);
    this.#want(kind, this.#noClients, (inDue) => this.#pieceOf(frame, kind, inDue));
  }

  #hold(turn: string, frame: ServerFrame): void {
    const held = this.#heldReplies.get(turn);
    this.#heldReplies.set(turn, [...(held ?? []), frame].slice(-MAX_PIECES));
    if (held !== undefined) {
      return;
    }
    const wait = this.#host.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.#host.keepAlive(
      wait(NOTIFY_TASKS_HOLD_MS).then(
        () => this.#freed(turn),
        () => this.#freed(turn),
      ),
    );
  }

  // The replies held for `turn` are asked now, together.
  #freed(turn: string): void {
    const frames = this.#heldReplies.get(turn);
    if (frames === undefined) {
      return;
    }
    this.#heldReplies.delete(turn);
    for (const frame of frames) {
      const kind = notifyKindOf(frame);
      if (kind !== undefined) {
        this.#want(kind, this.#noClients, (inDue) => this.#pieceOf(frame, kind, inDue));
      }
    }
  }

  /**
   * The turn ended (client protocol, rule 172): a window it held open is weighed now, with everything the turn wrote in it. Nothing when no window is held.
   */
  turnEnded(): void {
    this.#release?.();
  }

  /**
   * Something happened that calls for a quiet notification of `kind` (a to-do your Sylo completed from what it saw, say), which no frame says. With
   * no client connection open it joins the window now open or opens one; the window's end is when the ask is weighed against the throttles.
   */
  wants(kind: QuietKind, due: () => boolean = this.#noClients): void {
    this.#want(kind, due, () => undefined);
  }

  /**
   * Something waits on the person (backend API spec, rule 111): a `card` push at the end of the window, if `ask.open()` still says it waits. Never
   * gated on the connections open, the devices in front, the gap between asks or the hour's limit (the phone draws nothing while Sylo is in front on
   * it), and once per id: the same ask again, from another frame, a restart or a call that repeats, pushes nothing.
   */
  ask(ask: Ask): void {
    if (this.#pushed().has(ask.id) || this.#pending.has(ask.id) || !ask.open()) {
      return;
    }
    this.#pending.set(ask.id, { ask, sealed: this.#sealAsk(ask) });
    this.#schedule();
    // a window held for a turn's reply does not hold what waits on the person
    this.#release?.();
  }

  /** Something waits on the person (a coding session): its own words, the notice exactly `text`. */
  says(ask: Omit<Ask, "title">, text: string): void {
    this.ask({ ...ask, title: askTitle({ kind: "coding", line: codingNotice(text, this.#language()) }) });
  }

  /**
   * Something waits on the person on their phone now (a Vault request, client protocol rule 824): the push at once, past the window, and once per
   * id as any ask. True once the backend says it reached a device; for an ask pushed before, what the newest one reached.
   */
  async reach(ask: Omit<Ask, "open">): Promise<boolean> {
    const { kv } = this.#host;
    if (this.#pushed().has(ask.id)) {
      return kv.get(REACHED_KEY) === true;
    }
    const reached = await this.#push({ ...ask, open: () => true }, undefined);
    return reached && kv.get(REACHED_KEY) === true;
  }

  /**
   * A Hub tool app's one notice (`sylo.notify`, apps spec, rule 18), the one boundary an app's words pass to reach the person. The words are cleaned and bounded
   * here, the app's day, the day of all apps, the five minutes between two of one app and the person's quiet hours are held before anything is sealed, and the
   * notifier's own gap and hourly limit are shared with its quiet kinds. The notice is sealed (`app`, with `from` the signed entry's name, never the app's) and
   * asked of the backend as a `message` once its window has ended, on its own and never in a burst of messages, whatever connection is open. With no keys
   * to seal with nothing is sent: never a push without its seal, and never one in the clear.
   */
  async app(note: AppNote): Promise<AppNoteResult> {
    const title = oneLine(note.title);
    const body = oneLine(note.body ?? "");
    // Words with something to read: a title of joiners and marks alone would draw as nothing.
    if (!/[\p{L}\p{N}\p{P}\p{S}]/u.test(title)) {
      return { ok: false, code: "invalid" };
    }
    if ([...title].length > NOTICE_APP_TITLE_CHARS || [...body].length > NOTICE_APP_BODY_CHARS) {
      return { ok: false, code: "too_large" };
    }
    const now = this.#host.now();
    const held = this.#appHeld(note.app, now);
    if (held !== undefined) {
      return held;
    }
    const { kv } = this.#host;
    const lasts = recentApps(kv.get(APP_LAST_KEY), now);
    const asked: unknown = kv.get(ASKED_KEY);
    const wasUnread = kv.get(UNREAD_KEY) === true;
    const recent = recentAsks(kv.get(ASKS_KEY), now);
    const days = new AppDayCounts(() => this.#host.now(), kv);
    const untilMidnight = (DAY_MS - (now % DAY_MS)) / 1000;
    if (days.total("notify") >= APP_NOTICES_A_DAY_ACROSS || !days.take(note.app, "notify", APP_NOTICES_A_DAY)) {
      return limited(untilMidnight);
    }
    const agent = noticeText(this.#host.agent?.() ?? "", NAME_CHARS) || this.#words().agent;
    const from = [...oneLine(note.from)].slice(0, NOTICE_APP_TITLE_CHARS).join("").trim() || note.app;
    const notice = fit(noticeSchema.safeParse({ v: 1, kind: "app", agent, at: now, app: note.app, from, title, ...(body === "" ? {} : { body }) }));
    const sealed = notice === undefined ? undefined : this.#seal(notice);
    if (sealed === undefined) {
      days.give(note.app, "notify");
      return { ok: false, code: "unavailable" };
    }
    // Held before the window, so a second notice that arrives meanwhile finds the gap taken; given back below when nothing was sent.
    kv.put(APP_LAST_KEY, { ...lasts, [note.app]: now });
    kv.put(ASKED_KEY, now);
    kv.put(UNREAD_KEY, true);
    kv.put(ASKS_KEY, [...recent, now].slice(-NOTIFY_UNREAD_PER_HOUR));
    // Nothing was sent: the day, the five minutes, the gap and the hour are given back, as the quiet asks' hour is for an ask the backend did not take.
    const undo = (): void => {
      days.give(note.app, "notify");
      if (kv.get(ASKED_KEY) === now) {
        if (typeof asked === "number") {
          kv.put(ASKED_KEY, asked);
        } else {
          kv.delete(ASKED_KEY);
        }
      }
      const others = recentApps(kv.get(APP_LAST_KEY), this.#host.now());
      delete others[note.app];
      kv.put(APP_LAST_KEY, others);
      kv.put(
        ASKS_KEY,
        recentAsks(kv.get(ASKS_KEY), this.#host.now()).filter((at) => at !== now),
      );
      if (!wasUnread) {
        kv.delete(UNREAD_KEY);
      }
    };
    const wait = this.#host.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const done = (async (): Promise<AppNoteResult> => {
      await wait(NOTIFY_WINDOW_MS);
      if (!note.open()) {
        undo();
        return { ok: false, code: "unavailable" };
      }
      if (!(await this.#sendAsk("message", sealed))) {
        undo();
        return { ok: false, code: "unavailable" };
      }
      return { ok: true };
    })();
    this.#host.keepAlive(
      done.then(
        () => undefined,
        () => undefined,
      ),
    );
    return done;
  }

  // What holds an app's notice back now, before anything is counted or sealed: the person's quiet hours, the app's own 5 minutes, the notifier's gap and its hour.
  #appHeld(app: string, now: number): AppNoteResult | undefined {
    const { kv } = this.#host;
    const quiet = quietSeconds(now, this.#host.zone?.());
    if (quiet !== undefined) {
      return limited(quiet);
    }
    const last = recentApps(kv.get(APP_LAST_KEY), now)[app];
    if (last !== undefined) {
      return limited((last + APP_NOTICE_EVERY_MS - now) / 1000);
    }
    const asked: unknown = kv.get(ASKED_KEY);
    if (typeof asked === "number" && now - asked < NOTIFY_EVERY_MS) {
      return limited((asked + NOTIFY_EVERY_MS - now) / 1000);
    }
    const recent = recentAsks(kv.get(ASKS_KEY), now);
    const oldest = recent[0];
    return kv.get(UNREAD_KEY) === true && recent.length >= NOTIFY_UNREAD_PER_HOUR && oldest !== undefined
      ? limited((oldest + HOUR_MS - now) / 1000)
      : undefined;
  }

  /** A client connection opened: whatever was notified is read, so the next quiet ask waits only the gap, and what was held back for a watching one is read too. */
  opened(): void {
    this.#host.kv.delete(UNREAD_KEY);
    this.#host.kv.delete(ASKS_KEY);
    this.seen();
  }

  /** When the oldest quiet ask still held back for a client connection counted as watching was held (at the earliest); none when nothing is. */
  watchedSince(): number | undefined {
    return this.#readMark()?.since;
  }

  /** A client connection in front was last heard at `at`: what was held back before then was its to show, and is not asked; what came after stays held. */
  heardAt(at: number): void {
    const mark = this.#readMark();
    if (mark === null || at <= mark.since) {
      return;
    }
    this.#watched = this.#watched.filter((each) => each.at >= at);
    const message = mark.message !== undefined && mark.message >= at ? mark.message : undefined;
    const task = mark.task !== undefined && mark.task >= at ? mark.task : undefined;
    if (message === undefined && task === undefined) {
      this.#watched = [];
      this.#clearMark();
      return;
    }
    // the oldest left, or after a hibernation lost them, no older than the time heard
    this.#putMark({
      since: this.#watched.length > 0 ? Math.min(...this.#watched.map((each) => each.at)) : Math.max(mark.since, at),
      ...(message === undefined ? {} : { message }),
      ...(task === undefined ? {} : { task }),
    });
  }

  /** Whether the phones were asked for a sign-in request's card already: nothing about the request can push again while it stays open. */
  signinPushed(frame: Extract<ServerFrame, { type: "signin" }>): boolean {
    return this.#pushed().has(this.#signinCards.get(frame.runId)?.id ?? frame.requestId);
  }

  /** A connection that counted as watching was heard after what was held back, or one opened: the person had it in front, and nothing held is asked. */
  seen(): void {
    if (this.#watched.length > 0 || this.#readMark() !== null) {
      this.#watched = [];
      this.#clearMark();
    }
  }

  /**
   * Every connection that counted as watching when something was held back has gone silent, with nothing heard on it since: what was held is weighed now, as
   * it would have been with no one there. Once: it is no longer held.
   */
  unwatched(): void {
    this.#releaseWatched(true);
  }

  readonly #noClients = (): boolean => this.#host.clients() === 0;

  // An ask frame opened: the ask waits until a frame says it does not. Bounded, the oldest let go first.
  #opened(id: string): void {
    this.#waiting.delete(id);
    this.#waiting.add(id);
    for (const oldest of this.#waiting) {
      if (this.#waiting.size <= WAITING_MAX) {
        break;
      }
      this.#waiting.delete(oldest);
    }
  }

  // An ask frame ended: it no longer waits, and a hand-over that comes again is a new ask (the same run waits for the person again).
  #ended(id: string): void {
    this.#waiting.delete(id);
    this.#pending.delete(id);
    if (this.#pushed().delete(id)) {
      this.#savePushed();
    }
  }

  // The site a sign-in request's page is on, as the device's card keys it: the registrable domain, so a move between hosts of one site (www.evernote.com to
  // accounts.evernote.com) is the same card and the same push; the host when no domain can be read.
  #siteOf(origin: string): string | undefined {
    const host = hostOf(origin);
    return host === undefined ? undefined : (this.#host.siteOf?.(host) ?? host);
  }

  // A sign-in request of a run (client protocol, rules 591 and 596). The run has one card on a device, kept in place while requests of the run replace one another, so the
  // push is the card's: told under the id of the run's first request, once. A request that ended `ended` leaves the card standing for the one that follows it at once; any
  // other end (an answer, a decline, taking over, a lapse) ends the card, and so does the run.
  #signin(frame: Extract<ServerFrame, { type: "signin" }>, open?: () => boolean): void {
    const now = this.#host.now();
    let card = this.#signinCards.get(frame.runId);
    if (card !== undefined && frame.state === "open" && card.ended !== undefined && now - card.ended > SIGNIN_REPLACED_MS) {
      // the card stood with nothing replacing it: this is a later need
      this.#signinOver(frame.runId);
      card = undefined;
    }
    // a push stands for one site: another site's request is a need of its own
    if (card !== undefined && frame.state === "open" && card.site !== this.#siteOf(frame.top)) {
      this.#signinOver(frame.runId);
      card = undefined;
    }
    const id = card?.id ?? frame.requestId;
    if (frame.state === "open") {
      this.#signinCards.set(frame.runId, { id, site: this.#siteOf(frame.top), ended: undefined });
      for (const oldest of this.#signinCards.keys()) {
        if (this.#signinCards.size <= WAITING_MAX) {
          break;
        }
        this.#signinCards.delete(oldest);
      }
      this.#opened(id);
      this.ask({
        id,
        thread: this.#threadOf(frame.runId),
        title: askTitle({ kind: "signin", site: hostOf(frame.top) }, this.#language()),
        open: () => this.#waiting.has(id) && (open?.() ?? true),
      });
    } else if (frame.state === "ended" && card !== undefined) {
      this.#signinCards.set(frame.runId, { id, site: card.site, ended: now });
      // nothing waits until the next request opens, but what was pushed stays pushed: the next is the same card
      this.#waiting.delete(id);
      this.#pending.delete(id);
    } else {
      this.#signinOver(frame.runId);
      this.#ended(id);
    }
  }

  // The run's sign-in card is over: its id no longer stands for a request that follows.
  #signinOver(runId: string): void {
    const card = this.#signinCards.get(runId);
    if (card !== undefined) {
      this.#signinCards.delete(runId);
      this.#ended(card.id);
    }
  }

  // The ask a frame is, with the words it shows when it opens one, or that it ended one; none for a frame that is neither.
  #askOf(
    frame: ServerFrame,
  ): { readonly id: string; readonly open: false } | { readonly id: string; readonly open: true; readonly ask: Omit<Ask, "open"> } | undefined {
    const say = (id: string, thread: string | undefined, words: () => AskWords, open: boolean) =>
      open ? { id, open: true as const, ask: { id, thread, title: askTitle(words(), this.#language()) } } : { id, open: false as const };
    switch (frame.type) {
      case "card":
        if (frame.kind === "choice") {
          return say(frame.cardId, frame.thread, () => ({ kind: "question", question: frame.title }), frame.state === "open");
        }
        if (frame.kind === "routine") {
          return say(frame.cardId, frame.thread, () => ({ kind: "routine", routine: this.#routineTitle({ card: frame.cardId }) }), frame.state === "open");
        }
        return say(
          frame.cardId,
          frame.thread,
          () => ({ kind: "approval", action: this.#approvalWords(frame.cardId), task: this.#taskOf(frame.runId) }),
          frame.state === "open",
        );
      case "confirm_card":
        return say(
          frame.cardId,
          frame.thread,
          () => ({
            kind: "confirm",
            command: frame.what === "command" ? frame.command : undefined,
            routine: frame.routine === undefined ? undefined : this.#routineTitle({ routine: frame.routine }),
          }),
          frame.state === "open",
        );
      case "pay":
        return say(frame.requestId, this.#threadOf(frame.runId), () => ({ kind: "payment" }), frame.state === "open");
      case "run_update":
        // A hand-over that waits on a Vault request (`vault`) is that request's ask, which is told as a sign-in or a payment is.
        if (frame.vault === true) {
          return undefined;
        }
        // Opening a browser for the person (rule 505, `open`) is an offer: the card there is not an ask that waits.
        return say(
          frame.runId,
          this.#threadOf(frame.runId),
          () => ({ kind: "handover", task: this.#taskOf(frame.runId) }),
          frame.state === "waiting" && frame.handover === true && frame.open !== true,
        );
      case "run_end":
        return { id: frame.runId, open: false };
      default:
        return undefined;
    }
  }

  #approvalWords(cardId: string): string | undefined {
    try {
      return this.#host.approvalWords?.(cardId, this.#language());
    } catch {
      return undefined;
    }
  }

  // The person's language as the host reads it now; none in the default mode or when the host cannot say.
  #language(): string | undefined {
    try {
      return this.#host.language?.();
    } catch {
      return undefined;
    }
  }

  #words(): NoticeWords {
    return noticeWords(this.#language());
  }

  // The side chat a run is in: the runs' own record first, then what this object saw start; none for the main chat.
  #threadOf(runId: string | undefined): string | undefined {
    if (runId === undefined) {
      return undefined;
    }
    try {
      return this.#host.runThread?.(runId) ?? this.#titles.get(runId)?.thread;
    } catch {
      return this.#titles.get(runId)?.thread;
    }
  }

  // The title of the task a run is, when it started in this object's memory.
  #taskOf(runId: string | undefined): string | undefined {
    const title = runId === undefined ? undefined : this.#titles.get(runId)?.title;
    return title === "" ? undefined : title;
  }

  // The asks pushed, from storage once: anything else it holds reads as none, and an entry older than a day is let go.
  #pushed(): Map<string, number> {
    if (this.#pushedIds === undefined) {
      const kept: unknown = this.#host.kv.get(PUSHED_KEY);
      const now = this.#host.now();
      const pairs = Array.isArray(kept) ? kept : [];
      this.#pushedIds = new Map(
        pairs.filter(
          (pair): pair is [string, number] =>
            Array.isArray(pair) && typeof pair[0] === "string" && typeof pair[1] === "number" && now - pair[1] < PUSHED_KEPT_MS,
        ),
      );
    }
    return this.#pushedIds;
  }

  #savePushed(): void {
    const ids = this.#pushed();
    const now = this.#host.now();
    for (const [id, at] of ids) {
      if (ids.size <= PUSHED_MAX && now - at < PUSHED_KEPT_MS) {
        break;
      }
      ids.delete(id);
    }
    this.#host.kv.put(PUSHED_KEY, [...ids]);
  }

  // `piece` makes what the ask has to say, once it is known the ask is due.
  #want(kind: QuietKind, due: () => boolean, piece: (due: () => boolean) => Piece | undefined, turnWrote = false, again = false): void {
    if (!due()) {
      // a connection counted as watching may have died with no close: what it holds back is weighed again when it would turn silent
      if (!again && this.#host.clients() > 0 && this.#host.watching?.() === true) {
        const at = this.#host.now();
        this.#watched = [...this.#watched, { kind, due, piece, turnWrote, at }].slice(-MAX_PIECES);
        const mark = this.#readMark();
        this.#putMark({ ...mark, since: Math.min(mark?.since ?? at, at), ...(kind === "message" ? { message: at } : { task: at }) });
      }
      return;
    }
    // what was held back for connections that have since gone silent goes with this, before it (its words, when a hibernation has not lost them)
    if (!again && this.#host.clients() === 0) {
      this.#heldGoWith();
    }
    const said = piece(due);
    if (said !== undefined) {
      this.#pieces = [...this.#pieces, said].slice(-MAX_PIECES);
    }
    this.#sealNow(kind);
    // A message of the run changes what its task says.
    if (said?.kind === "message" && said.runId !== undefined && this.#pieces.some((each) => each.kind === "task" && each.runId === said.runId)) {
      this.#sealNow("task");
    }
    if (this.#window === undefined) {
      this.#window = [];
      this.#openedAt = this.#host.now();
      // only a window a turn's message opened is held for the turn: a run's or a task's push is not delayed by a turn that joins it later
      this.#turnWindow = turnWrote;
    }
    this.#window.push({ kind, due });
    this.#schedule();
  }

  // What is held goes with a later ask. The look at the silence may be late (an alarm still driving a task holds it back): what an app was heard after
  // is dropped first, as that look drops it.
  #heldGoWith(): void {
    if (this.#watched.length > 0 || this.#readMark() !== null) {
      this.heardAt(this.#host.heard?.() ?? 0);
      this.#releaseWatched(false);
    }
  }

  // What was held back for watching connections is weighed as if it came now. When a hibernation lost the words (`orKind`), the kind alone is asked, as without keys.
  #releaseWatched(orKind: boolean): void {
    const held = this.#watched;
    const mark = this.#readMark();
    // the strongest kind held: a task, then a message
    let kind: QuietKind | undefined;
    if (mark?.task !== undefined) {
      kind = "task";
    } else if (mark?.message !== undefined) {
      kind = "message";
    }
    this.#watched = [];
    this.#clearMark();
    for (const each of held) {
      this.#want(each.kind, each.due, each.piece, each.turnWrote, true);
    }
    if (held.length === 0 && orKind && kind !== undefined && this.#host.clients() === 0) {
      this.#host.keepAlive(
        this.#askQuiet({ kind, notice: undefined, earlier: undefined }).catch((error: unknown) => this.#log("notify.refused", { code: errorName(error) })),
      );
    }
  }

  #putMark(mark: WatchMark): void {
    this.#mark = mark;
    this.#host.kv.put(WATCHED_KEY, mark);
  }

  #readMark(): WatchMark | null {
    if (this.#mark === undefined) {
      const kept: unknown = this.#host.kv.get(WATCHED_KEY);
      const read = (key: "since" | QuietKind): number | undefined => {
        const value = typeof kept === "object" && kept !== null ? (kept as Record<string, unknown>)[key] : undefined;
        return typeof value === "number" ? value : undefined;
      };
      const since = read("since");
      const message = read("message");
      const task = read("task");
      this.#mark =
        since === undefined || (message === undefined && task === undefined)
          ? null
          : { since, ...(message === undefined ? {} : { message }), ...(task === undefined ? {} : { task }) };
    }
    return this.#mark;
  }

  #clearMark(): void {
    if (this.#readMark() !== null) {
      this.#host.kv.delete(WATCHED_KEY);
      this.#mark = null;
    }
  }

  // The window's end is waited for once: what gathered by then is weighed together.
  #schedule(): void {
    if (this.#scheduled) {
      return;
    }
    this.#scheduled = true;
    const wait = this.#host.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.#host.keepAlive(
      wait(NOTIFY_WINDOW_MS)
        .then(() => this.#held(wait))
        .then(() => this.#flush())
        .catch((error: unknown) => this.#log("notify.refused", { code: errorName(error) })),
    );
  }

  // A window a turn's message opened is held past its end while the turn runs, so the opener and the answer of one reply are one push, up to
  // `NOTIFY_TURN_HOLD_MS` from the window's opening. Something that waits on the person is never held behind it: an ask that joins ends the hold.
  async #held(wait: (ms: number) => Promise<void>): Promise<void> {
    const left = this.#openedAt + NOTIFY_TURN_HOLD_MS - this.#host.now();
    if (!this.#turnWindow || this.#host.turning?.() !== true || this.#pending.size > 0 || left <= 0) {
      return;
    }
    await new Promise<void>((resolve) => {
      const done = (): void => {
        if (this.#release === done) {
          this.#release = undefined;
        }
        resolve();
      };
      this.#release = done;
      void wait(left).then(done, done);
    });
  }

  // The window ended: the asks that still wait are pushed, each once; and if none was, the quiet kind that is strongest and still due is asked once,
  // unless the throttles say wait (a person who was asked for is not also told of the message beside it, as the strongest kind of a burst always won).
  // What each takes of the window is taken before either waits on the backend, so a window that opens meanwhile is its own.
  async #flush(): Promise<void> {
    this.#scheduled = false;
    this.#turnWindow = false;
    const asks = [...this.#pending.values()].map((each) => ({ ask: each.ask, sealed: each.sealed ?? this.#sealAsk(each.ask) }));
    this.#pending.clear();
    const quiet = this.#takeQuiet();
    let told = false;
    for (const { ask, sealed } of asks) {
      const taken = await this.#push(ask, sealed).catch((error: unknown) => {
        this.#log("notify.refused", { code: errorName(error) });
        return false;
      });
      told = taken || told;
    }
    if (!told && quiet !== undefined) {
      await this.#askQuiet(quiet).catch((error: unknown) => this.#log("notify.refused", { code: errorName(error) }));
    }
  }

  // The notice an ask pushes with: the card's line and the ask's id, for the chat it is in. None when keys don't allow now: it then goes with the fixed words.
  #sealAsk(ask: Ask): SealedNotice | undefined {
    const named = this.#host.agent?.();
    if (named !== undefined && named !== "") {
      this.#named = named;
    }
    const agent = noticeText(named || this.#named || "", NAME_CHARS) || this.#words().agent;
    const notice = fit(
      noticeSchema.safeParse({
        v: 1,
        kind: "card",
        agent,
        at: this.#host.now(),
        ...(ask.thread === undefined ? {} : { thread: ask.thread }),
        ask: ask.id,
        ...(ask.session !== undefined && REMOTE_SESSION_KEY.test(ask.session) && this.#host.sessionNotices?.() === true ? { session: ask.session } : {}),
        text: ask.words === undefined ? ask.title : askTitle(ask.words, this.#language()),
      }),
    );
    return notice === undefined ? undefined : this.#seal(notice);
  }

  // Pushes one ask: marked pushed before the backend is asked, so the same ask again cannot push twice while this one is out; unmarked when the
  // backend did not take it, so the person is still told if it comes again. True once the backend took it.
  async #push(ask: Ask, sealed: SealedNotice | undefined): Promise<boolean> {
    if (this.#pushed().has(ask.id) || !ask.open()) {
      return false;
    }
    this.#pushed().set(ask.id, this.#host.now());
    this.#savePushed();
    const taken = await this.#sendAsk("card", sealed ?? this.#sealAsk(ask));
    if (!taken) {
      this.#pushed().delete(ask.id);
      this.#savePushed();
    }
    return taken;
  }

  #remember(runId: string, title: string, thread: string | undefined): void {
    this.#titles.delete(runId);
    this.#titles.set(runId, { title, thread });
    for (const oldest of this.#titles.keys()) {
      if (this.#titles.size <= MAX_TITLES) {
        break;
      }
      this.#titles.delete(oldest);
    }
  }

  // What a frame that calls for a notification says, in plain words; none when nothing readable is left of it.
  #pieceOf(frame: ServerFrame, kind: QuietKind, due: () => boolean): Piece | undefined {
    if (frame.type === "message" && frame.from === "sylo") {
      const text = noticeText(frame.text, NOTICE_ITEM_CHARS, true);
      return text === ""
        ? undefined
        : { kind: "message", item: { seq: frame.seq, text }, thread: frame.thread, ...(frame.runId === undefined ? {} : { runId: frame.runId }), due };
    }
    if (frame.type === "run_end" && kind === "task") {
      const run = this.#titles.get(frame.runId);
      const words = this.#words();
      const text = run === undefined || run.title === "" ? words.finishedTask : noticeLabel(words.finished(run.title), NOTICE_LINE_CHARS);
      return { kind: "task", text, thread: run?.thread, runId: frame.runId, due };
    }
    return undefined;
  }

  // Seals what the window says of `kind` so far, if keys allow now; when they don't, the notice sealed before stays.
  #sealNow(kind: QuietKind): void {
    const notice = this.#noticeFor(kind);
    if (notice === undefined) {
      return;
    }
    const json = sameWords(notice);
    const sealed = this.#seal(notice);
    // Words sealed under the conversation stay so: a session's words are not sealed again under `core`, whose holders include a routine's release.
    if (sealed !== undefined && !widens(this.#sealedBy.get(kind)?.sealed, sealed)) {
      this.#sealedBy.set(kind, { json, sealed });
    }
  }

  // The notice the strongest kind calls for, from the pieces of its kind that are still due, or none when they say nothing: the ask then goes as
  // it did before notices, with the fixed alert alone.
  #noticeFor(kind: QuietKind): Notice | undefined {
    const named = this.#host.agent?.();
    if (named !== undefined && named !== "") {
      this.#named = named;
    }
    const agent = noticeText(named || this.#named || "", NAME_CHARS) || this.#words().agent;
    // When it was sealed, inside the seal: a phone shows no words of one replayed long after (rule 111).
    const at = this.#host.now();
    const pieces = this.#pieces.filter((piece) => piece.kind === kind && piece.due());
    let notice: unknown;
    if (kind === "message") {
      const messages = pieces.filter((piece) => piece.kind === "message");
      const thread = messages.at(-1)?.thread;
      const items = messages
        .filter((piece) => piece.thread === thread)
        .map((piece) => piece.item)
        .slice(-NOTICE_MAX_ITEMS);
      notice = { v: 1, kind, agent, at, ...(thread === undefined ? {} : { thread }), items };
    } else {
      notice = this.#lineNotice(kind, agent, at, pieces.at(-1));
    }
    return fit(noticeSchema.safeParse(notice));
  }

  // A task's notice: the newest piece's line; a task with no piece of its own is a to-do completed from what your Sylo saw.
  #lineNotice(kind: QuietKind, agent: string, at: number, newest: Piece | undefined): unknown {
    if (newest === undefined) {
      return kind === "task" ? { v: 1, kind, agent, at, text: this.#words().finishedTodo } : undefined;
    }
    if (newest.kind === "message") {
      return undefined;
    }
    const text = this.#withResult(newest.text, newest.runId);
    return { v: 1, kind, agent, at, ...(newest.thread === undefined ? {} : { thread: newest.thread }), text };
  }

  // A task's line, and under it the first line of the message the run itself wrote in the window, cut short: what it found, not only that it
  // finished. With none, the line alone.
  #withResult(line: string, runId: string | undefined): string {
    // By the run's id: another message of the chat in the window is not this task's result.
    const result = this.#pieces.filter((piece) => piece.kind === "message" && runId !== undefined && piece.runId === runId && piece.due()).at(-1);
    const first = result?.kind === "message" ? result.item.text.split("\n").find((each) => each.trim() !== "") : undefined;
    if (first === undefined) {
      return line;
    }
    const head = noticeText(line, TASK_HEAD_CHARS);
    const found = noticeLabel(first, NOTICE_LINE_CHARS - [...head].length - 1);
    return found === "" ? line : `${head}\n${found}`;
  }

  // The quiet kind the window asks for: the strongest asked for in it that is still due, with its words as they stand now. Takes the window's words.
  #takeQuiet(): QuietAsk | undefined {
    const due = (this.#window ?? []).filter((each) => each.due());
    this.#window = undefined;
    const kind = due.reduce<QuietKind | undefined>(
      (strongest, { kind: each }) => (strongest === undefined || STRENGTH[each] > STRENGTH[strongest] ? each : strongest),
      undefined,
    );
    const taken = kind === undefined ? undefined : { kind, notice: this.#noticeFor(kind), earlier: this.#sealedBy.get(kind) };
    this.#pieces = [];
    this.#sealedBy.clear();
    this.#named = undefined;
    return taken;
  }

  // The quiet ask, once, unless the throttles say wait. An ask is no longer due once an app opened meanwhile.
  async #askQuiet({ kind, notice, earlier }: QuietAsk): Promise<void> {
    const { kv } = this.#host;
    const now = this.#host.now();
    const asked: unknown = kv.get(ASKED_KEY);
    if (typeof asked === "number" && now - asked < NOTIFY_EVERY_MS) {
      return;
    }
    const wasUnread = kv.get(UNREAD_KEY) === true;
    const recent = recentAsks(kv.get(ASKS_KEY), now);
    if (wasUnread && recent.length >= NOTIFY_UNREAD_PER_HOUR) {
      return;
    }
    // Both are written before the ask, so a window that ends while it is out waits for it. The minute holds whatever the answer: it was an ask.
    kv.put(ASKED_KEY, now);
    kv.put(UNREAD_KEY, true);
    kv.put(ASKS_KEY, [...recent, now].slice(-NOTIFY_UNREAD_PER_HOUR));
    const taken = await this.#sendAsk(kind, this.#sealedFor(notice, earlier));
    // An ask the backend didn't take notified nobody: it doesn't count against the hour's limit, and when nothing was unread before it, nothing is
    // now, so the next waits the minute, not the hour.
    if (!taken) {
      kv.put(ASKS_KEY, recent);
      if (!wasUnread) {
        kv.delete(UNREAD_KEY);
      }
    }
  }

  // Nothing readable to say means no notice at all; words that changed since they were sealed are sealed again.
  #sealedFor(notice: Notice | undefined, earlier: { readonly json: string; readonly sealed: SealedNotice } | undefined): SealedNotice | undefined {
    if (notice === undefined) {
      return undefined;
    }
    if (earlier?.json === sameWords(notice)) {
      return earlier.sealed;
    }
    // Words that changed and can't be sealed again: a message's or a task's earlier words were still written, so they go.
    const again = this.#seal(notice);
    if (again !== undefined && !widens(earlier?.sealed, again)) {
      return again;
    }
    return earlier?.sealed;
  }

  /** Asks the backend, and whether it took the ask. */
  async #sendAsk(kind: NotifyKind, sealed: SealedNotice | undefined): Promise<boolean> {
    try {
      const { answer, withWords } = await this.#send(kind, sealed);
      this.#log(answer.ok ? "notify.asked" : "notify.refused", answer.ok ? { kind, sent: answer.sent, sealed: withWords } : { kind, code: answer.code });
      if (answer.ok) {
        this.#host.kv.put(REACHED_KEY, answer.sent > 0);
      }
      return answer.ok;
    } catch (error) {
      this.#log("notify.refused", { kind, code: errorName(error) });
      return false;
    }
  }

  // A backend from before notices (rule 108) refuses the body whole, as unknown or too long: the person still hears of it, without the words.
  async #send(kind: NotifyKind, sealed: SealedNotice | undefined) {
    const answer = await this.#host.ask(kind, sealed === undefined ? undefined : { id: sealed.id, envelope: sealed.envelope });
    if (answer.ok || sealed === undefined || (answer.code !== "invalid_request" && answer.code !== "too_large")) {
      return { answer, withWords: sealed !== undefined };
    }
    this.#log("notify.refused", { kind, code: answer.code });
    return { answer: await this.#host.ask(kind, undefined), withWords: false };
  }

  // Sealing needs released keys and a notice that fits: neither is a reason to hold the ask back, which then goes without words.
  #seal(notice: Notice): SealedNotice | undefined {
    try {
      return this.#host.seal?.(notice);
    } catch (error) {
      this.#log("notify.unsealed", { code: errorName(error) });
      return undefined;
    }
  }
}

/** Whether sealing `again` would put words sealed under the conversation (`earlier`) under `core`. */
function widens(earlier: SealedNotice | undefined, again: SealedNotice): boolean {
  return earlier?.scope === "conversation" && again.scope === "core";
}

/** What two notices are compared by, to tell whether words sealed earlier still say it: everything but when each was made. */
function sameWords(notice: Notice): string {
  return JSON.stringify({ ...notice, at: 0 });
}

const DAY_MS = 86_400_000;

// An app's words as the person is shown them: a lone surrogate goes, then the one cleaner every text an app writes passes (`appWords`: the format and
// default-ignorable characters, so a right-to-left override, a filler, a variation selector or a joiner), line breaks and tabs become a space, any other
// control character goes, and the result is one trimmed line.
function oneLine(text: string): string {
  const whole = text.isWellFormed() ? text : text.toWellFormed().replaceAll("\ufffd", "");
  return appWords(whole)
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** When an app's notice may go again, if `at` is within the quiet hours of `zone` (UTC where unknown or not a zone): the seconds until they end; none outside them. */
export function quietSeconds(at: number, zone: string | undefined): number | undefined {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone ?? "UTC",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(at);
  } catch {
    return quietSeconds(at, undefined);
  }
  const part = (type: string): number => Number(parts.find((each) => each.type === type)?.value ?? 0);
  const into = part("hour") * 3600 + part("minute") * 60 + part("second");
  if (part("hour") >= QUIET_FROM) {
    return 24 * 3600 - into + QUIET_UNTIL * 3600;
  }
  return part("hour") < QUIET_UNTIL ? QUIET_UNTIL * 3600 - into : undefined;
}

/** The newest notice of each app within `APP_NOTICE_EVERY_MS`, from what storage kept: anything else reads as none. */
function recentApps(kept: unknown, now: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof kept !== "object" || kept === null) {
    return out;
  }
  for (const [app, at] of Object.entries(kept).slice(0, MOST_APPS)) {
    if (typeof at === "number" && at <= now && now - at < APP_NOTICE_EVERY_MS) {
      out[app] = at;
    }
  }
  return out;
}

/** The times of asks within the last hour, from what storage kept: anything else reads as none. */
function recentAsks(kept: unknown, now: number): number[] {
  return Array.isArray(kept) ? kept.filter((at): at is number => typeof at === "number" && now - at < HOUR_MS && at <= now) : [];
}

// A notice that parsed and whose padded plain bytes fit the room an envelope leaves; a message's oldest items give way first.
function fit(parsed: ReturnType<typeof noticeSchema.safeParse>): Notice | undefined {
  if (!parsed.success) {
    return undefined;
  }
  let notice = parsed.data;
  while (noticePlaintext(notice) === undefined) {
    if (notice.kind !== "message" || notice.items.length <= 1) {
      return undefined;
    }
    notice = { ...notice, items: notice.items.slice(1) };
  }
  return notice;
}

type TitleRef = { readonly card: string } | { readonly routine: string };

// What waits for the person when it is a routine: its title where keys can open it, which reads as what they asked for; otherwise just "a routine".
function routineAsk(title: string | undefined, language: string | undefined): string {
  const words = noticeWords(language);
  const named = title === undefined ? "" : noticeLabel(title, ROUTINE_TITLE_CHARS);
  return words.needsOk(named === "" ? words.aRoutine : named);
}

// The host a sign-in request's page is on, as its card shows the site: the host alone, never the origin's path, query or user.
function hostOf(origin: string): string | undefined {
  try {
    return new URL(origin).hostname;
  } catch {
    return undefined;
  }
}
