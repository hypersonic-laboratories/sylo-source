// The person's own browser as a box: a connection the browser's extension opens to the edge (`sylo.host.chrome`), admitted as a linked host and
// then made into the WebSocket a second `BoxBridge` expects of a box. After `box_admit` the connection carries the box protocol's frames
// verbatim, which the bridge parses; this module reads none of them, only moves them and tells the far end when the bridge opens or closes.
// On the person's own computer the connection is the inner connection of the extension's home channel (the client protocol, rule 998): its
// proof and grant were checked as the channel opened, so it gets no welcome and its `box_admit` carries neither, only the grant's id.
import { desiredFrame } from "@sylo/protocol/box/desired";
import { isPageMoved, isViewGone, isViewMsg, readPageMoved, readViewGone } from "@sylo/protocol/box/view";
import { ID_PATTERN, MAX_FRAME_BYTES } from "@sylo/protocol/client/frames";
import { parseStrictJson, utf8Length } from "@sylo/protocol/json";
import type { BoxPort } from "../box-host.ts";
import type { Log } from "../log.ts";
import { type Admitted, admittedFrame, type EndReason, endFrame, type HandsAdmit, UNAVAILABLE, type Welcome } from "./chrome-grant.ts";
import { ChromeSessions, type GoneView } from "./chrome-session.ts";

/** How the Durable Object tells this kind of connection from a client's and a device host's. */
export const LINK_TAG = "box_link";
/** The first frame's size cap is the box frame's own. */
export const LINK_ADMIT_VERSION = 1;
const CLOSE_NORMAL = 1000;
const CLOSE_GOING_AWAY = 1001;
const CLOSE_POLICY = 1008;
/** Try again later: the edge could not check the proof now (it cannot reach the person's chain), which is no verdict on the link. */
const CLOSE_TRY_AGAIN = 1013;
/** The browser's connection is closed for good: another connection of its link stands, so it must not reconnect to take its place. */
export const CLOSE_OTHER_OPEN = 4001;
/** A connection of a link younger than this is never replaced by another of it: two browsers on one link would otherwise take it from each other for ever. */
export const REPLACE_AFTER_MS = 30_000;
const CLOSE_TOO_BIG = 1009;
const START = /^[A-Za-z0-9_-]{22}$/;
const SECRET = /^[A-Za-z0-9_-]{43}$/;
/** A view's id as the edge made it (`c` and 16 characters) and how many an extension may list in its answer. */
const VIEW_ID = /^c[A-Za-z0-9_-]{16}$/;
const MAX_VIEWS = 64;
const WINDOW_NAME = /^w[1-9][0-9]{0,2}$/;
const MAX_WINDOWS = 64;
/** A hands grant is at most 4096 bytes (crypto objects spec, rule 49), and a proof a few hundred: the text of each, in base64url. */
const MAX_GRANT_TEXT = 5462;
const MAX_PROOF_TEXT = 2048;
/** How long a refresh waits for the extension to connect again after its stale connection was let go of (it tries again within two seconds). */
export const REFRESH_WAIT_MS = 8_000;
export const OPEN_WIRE = '{"v":1,"type":"box_open"}';
/**
 * A connection with a view on it that the edge has heard nothing from for this long stalled (a network that left, a computer that slept): it counts as closed,
 * so its views are paused and the device told, as for any close. The extension asks every 2 seconds while it holds a view and counts the same silence.
 */
export const LINK_SILENT_MS = 5000;
/** How often the connections with a view on them are looked at. */
export const LINK_CHECK_MS = 1000;

/** What the connection keeps across hibernation: admitted or not, and as which host and start; a paired extension's challenge and grant end. */
interface Kept {
  readonly phase: "admit" | "open" | "gone";
  readonly hostId?: string;
  readonly start?: string;
  readonly at?: number;
  readonly challenge?: string;
  readonly exp?: number;
  /** Whether the extension of the connection keeps its views through a drop of the link (it listed them, `views`, in its answer to the welcome). */
  readonly keeps?: boolean;
  /**
   * Whether the extension of the connection is one of this change (it listed `windows`, so it read `sync`): only such an extension pings every 2 s while it holds a
   * view, so only it is held to `LINK_SILENT_MS`. An older one (pings every 20 s, a frame only when a picture goes) is let alone, as before.
   */
  readonly pings?: boolean;
  /**
   * Whether the extension of the connection keeps the answer to each call by its id for as long as its worker lives and answers a repeated id from it (it
   * said `calls` in its answer to the welcome), so a call that was out when the link dropped is asked again, by the same id, without acting twice.
   */
  readonly calls?: boolean;
  /** The grant the connection's token names, if it is a paired extension's: only that grant's proof admits it. */
  readonly tokenGrant?: string;
  /** The grant a home channel proved before this, its inner connection, was accepted (`acceptProven`): its `box_admit` must name it. */
  readonly proven?: string;
}

/** A paired extension's way in (chrome-grant.ts): the challenge it is welcomed with, and the check of its answer. */
export interface GrantPort {
  welcome(): Welcome;
  admit(frame: HandsAdmit, challenge: string): Promise<Admitted>;
  /** The grant is over, or the person disconnected the extension on its computer: its host is unlinked. */
  over(hostId: string, reason: EndReason | "left"): void;
  /** The extension's key is gone: the grant is over, recorded as lost (chrome-grant.ts `lost`). */
  lost(hostId: string): void;
}

/** The frame a paired extension sends when the person disconnects it. */
const LEAVE_WIRE = '{"v":1,"type":"box_leave"}';
/**
 * The frame a browser sends when the bar Chrome shows while Sylo works in it was closed (a press on Cancel, or Chrome itself: it reports both the same):
 * Sylo's work there is declined for the tasks working there. The same frame goes back once the edge has moved those tasks off it, after which the browser may be worked in again.
 */
export const DECLINED_WIRE = '{"v":1,"type":"box_declined"}';

/** What the link needs of the object. */
export interface LinkHost {
  acceptWebSocket(socket: WebSocket, tags: string[]): void;
  getWebSockets(tag: string): WebSocket[];
  /** When the runtime last answered a ping of this connection by itself (the extension's keepalive), which wakes nothing here. */
  getWebSocketAutoResponseTimestamp?(socket: WebSocket): Date | null;
}

export interface LinkOptions {
  readonly ctx: LinkHost;
  /**
   * The edge's half of the session with each paired Chrome, in the object's storage: the worker last admitted, what it said of itself, its views and windows. Absent, a store
   * in memory is used, as before the record was kept.
   */
  readonly sessions?: ChromeSessions;
  /** The same check a device host's `host_hello` passes (`Hosts.admit`), for a host of this platform. */
  admit(hostId: string, secret: string): Promise<boolean>;
  /**
   * An admitted connection of a host went (closed, or the host was unlinked), and whether another admitted connection of the same host stands. Never for one
   * that never passed admission, and never for one a newer connection replaced.
   */
  lost?(hostId: string, remaining: boolean): void;
  /**
   * An admitted connection stopped standing, whichever way: it closed, a newer connection of the host replaced it, the host was unlinked or the grant ended.
   * Told with the connection's own `start`, which a sealed view is bound to (its chunks pass only on that connection): the views opened on it are paused, and
   * served again when a connection with the same `start` is admitted (`admitted`), which is the same extension worker coming back. `final` when the link
   * is over for good (the host was unlinked, the grant ended or the person disconnected the extension): the views end with it. `keeps` is whether the extension
   * said it keeps its views through a drop; one that does not has none to come back to. `session` is whether the extension keeps the answer to each call by its id
   * (`calls`): the browser is then one session that silence does not end, and its views wait for it for as long as the session lasts, not for the views' own grace.
   */
  away?(start: string, final: boolean, keeps: boolean, session: boolean): void;
  /** A sealed view's chunk from the browser, passed on unread (`view_msg`); the bridge never sees it. */
  viewFrame?(text: string, start: string): void;
  /** Whether a view is open on the connection with this `start`: only such a connection is held to `LINK_SILENT_MS`. */
  viewing?(start: string): boolean;
  /** The browser's connection passed admission: it is online from here, under the `start` of its worker, which holds the `views` it lists (none listed: it keeps none). */
  admitted?(
    hostId: string,
    machine: string | undefined,
    start: string,
    views: readonly string[] | undefined,
    windows: readonly string[] | undefined,
    /** The same worker came back to an extension that resumes views: the session record holds its views and they are served again, even after the object restarted. */
    resumed: boolean,
    /** The views of the record the admission ended (a new worker, or views the extension no longer lists): their leases are over. */
    gone: readonly GoneView[],
  ): void;
  /** The browser ended a view itself (its tab closed, a sealed message would not open) and said so: the view's record goes too. */
  viewGone?(hostId: string, start: string, view: string): void;
  /** The browser said the page of one of its windows moved on by itself and settled `ago` ms ago (`page_moved`, content-free): a task handed that page goes on. */
  pageMoved?(hostId: string, start: string, window: string, ago: number): void;
  /** The bar Chrome shows for Sylo's work in this browser was closed (`DECLINED_WIRE`): the tasks working there go elsewhere, and the browser is told once they have. The link stays. */
  declined?(hostId: string): Promise<void> | void;
  /** Paired extensions: let in by a grant's proof rather than a secret. Without it, only a development link's secret admits. */
  readonly grants?: GrantPort;
  now(): number;
  /** How old a connection of a host must be for another of it to replace it; `REPLACE_AFTER_MS` when absent. */
  readonly replaceAfterMs?: number;
  /** How long `refreshLink` waits for a link to connect again; `REFRESH_WAIT_MS` when absent. */
  readonly refreshWaitMs?: number;
  readonly log: Log;
}

/** A bridge's open socket to the browser: the pair's server end, and whose connection it speaks for. */
interface Pair {
  readonly hostId: string;
  readonly start: string;
  readonly server: WebSocket;
}

export class MacLink implements BoxPort {
  readonly #options: LinkOptions;
  #pair: Pair | undefined;
  /** Waits for a connection of a link to be admitted, by `refreshLink`. Memory only. */
  readonly #admittedWaiters = new Set<(hostId: string) => void>();
  // Frames of the browser's connections go one at a time: the frame after `box_admit` waits for the admission, as a device host's do.
  #order: Promise<unknown> = Promise.resolve();
  /** When each connection was last heard from by a frame of its own; a ping the runtime answers is read from the runtime (`LinkHost`). Memory only. */
  readonly #heard = new WeakMap<WebSocket, number>();
  /** The look at the connections with a view on them, while any has one. */
  #watch: ReturnType<typeof setInterval> | undefined;
  /**
   * What the latest worker admitted for each browser link said of itself, kept after its connection is gone (a call is asked again of the worker that has it): its
   * `start`, whether it answers a repeated call id from what it kept, and the views, windows and closes of the session. In the object's storage, so a restart of the
   * object does not end the session.
   */
  readonly #sessions: ChromeSessions;

  constructor(options: LinkOptions) {
    this.#options = options;
    const memory = new Map<string, unknown>();
    this.#sessions =
      options.sessions ??
      new ChromeSessions({ get: (key) => memory.get(key), put: (key, value) => void memory.set(key, value), delete: (key) => memory.delete(key) });
  }

  /** Takes a new connection: it speaks `box_admit` first, or it is closed. */
  accept(socket: WebSocket, tokenGrant?: string): void {
    this.#options.ctx.acceptWebSocket(socket, [LINK_TAG]);
    const welcome = this.#options.grants?.welcome();
    keep(socket, {
      phase: "admit",
      ...(welcome === undefined ? {} : { challenge: welcome.challenge }),
      ...(tokenGrant === undefined ? {} : { tokenGrant }),
    });
    if (welcome !== undefined) {
      trySend(socket, welcome.frame);
    }
  }

  /**
   * Takes a home channel's inner connection, whose grant `hostId` the channel's proof verified until `exp` (the client protocol, rule 998):
   * no welcome, as its proof was the channel's; it speaks `box_admit` naming that grant first, or it is closed.
   */
  acceptProven(socket: WebSocket, proven: { readonly hostId: string; readonly exp: number }, tags: readonly string[]): void {
    this.#options.ctx.acceptWebSocket(socket, [LINK_TAG, ...tags]);
    keep(socket, { phase: "admit", proven: proven.hostId, exp: proven.exp });
  }

  /** The worker last admitted for the browser link `hostId`, connected or not: its `start`, and whether it answers a repeated call id from what it kept. */
  session(hostId: string): { readonly start: string; readonly calls: boolean } | undefined {
    return this.#sessions.worker(hostId);
  }

  /** What the browser link `hostId` said it speaks at the bridge's last hello, kept with its session. */
  minor(hostId: string): number | undefined {
    return this.#sessions.minor(hostId);
  }

  /** The bridge said hello for the link `hostId`: its minor is kept with the session, as a hint for an instance that has not spoken to the browser yet. */
  setMinor(hostId: string, minor: number): void {
    this.#sessions.setMinor(hostId, minor);
  }

  /** A grant ended: its connection is told why and closed at once, its bridge socket with it. */
  end(hostId: string, reason: EndReason): void {
    this.#sessions.forget(hostId);
    for (const open of this.#open()) {
      if (open.kept.hostId === hostId) {
        trySend(open.socket, endFrame(reason));
        this.#drop(open.socket, open.kept, CLOSE_POLICY, "grant ended");
      }
    }
  }

  // (the connection that goes is reported `lost` with no other standing: admission keeps one connection per host, a newer one having replaced the older)
  #drop(socket: WebSocket, kept: Kept, code: number, reason: string): void {
    this.#closePair(kept.hostId, kept.start, CLOSE_GOING_AWAY);
    keep(socket, { phase: "gone" });
    try {
      socket.close(code, reason);
    } catch {
      // Closed meanwhile.
    }
    // (a stale connection let go of so the extension connects again is a pause; the rest are the end of the link)
    this.#away(kept, code !== CLOSE_TRY_AGAIN);
    if (kept.hostId !== undefined) {
      // The grant is over: no connection of its host stands after this.
      this.#options.lost?.(kept.hostId, false);
    }
  }

  /**
   * Looks at the connections that have a view on them once a second, for as long as one does: the object is awake then (pictures flow), and with none the
   * look stops, so a browser linked with nothing to show never keeps it from resting. A connection with no frame and no answered ping for `LINK_SILENT_MS`
   * is let go of the way a lost one is: the browser's extension, which counts the same silence, connects again, and its views are served on that.
   */
  #watching(): void {
    if (this.#watch !== undefined) {
      return;
    }
    this.#watch = setInterval(() => {
      const viewed = this.#open().filter(
        (each) => each.kept.start !== undefined && each.kept.pings === true && this.#options.viewing?.(each.kept.start) === true,
      );
      if (viewed.length === 0) {
        if (this.#watch !== undefined) {
          clearInterval(this.#watch);
        }
        this.#watch = undefined;
        return;
      }
      const now = this.#options.now();
      for (const each of viewed) {
        if (now - this.#lastHeard(each.socket, each.kept) >= LINK_SILENT_MS) {
          // In the order of the frames, as a close is: a frame or an admission being handled settles first, and a connection that went meanwhile is let alone.
          void this.#inOrder(async () => {
            const kept = keptOf(each.socket);
            if (kept.phase !== "open" || kept.pings !== true || this.#options.now() - this.#lastHeard(each.socket, kept) < LINK_SILENT_MS) {
              return;
            }
            this.#options.log("box.link", { result: "silent", side: "browser" });
            this.#drop(each.socket, kept, CLOSE_TRY_AGAIN, "silent");
          });
        }
      }
    }, LINK_CHECK_MS);
  }

  /** The latest of the connection's frames, its answered pings and its admission. */
  #lastHeard(socket: WebSocket, kept: Kept): number {
    const answered = this.#options.ctx.getWebSocketAutoResponseTimestamp?.(socket)?.getTime();
    return Math.max(this.#heard.get(socket) ?? 0, answered ?? 0, kept.at ?? 0);
  }

  /** An admitted connection stopped standing: its views are told (`LinkOptions.away`). */
  #away(kept: Kept, final: boolean): void {
    if (kept.start !== undefined) {
      this.#options.away?.(kept.start, final, kept.keeps === true, kept.calls === true);
    }
  }

  /** Whether a connection of the object is this kind. */
  owns(tags: readonly string[]): boolean {
    return tags.includes(LINK_TAG);
  }

  /** The browsers whose connections stand admitted, with when each was admitted: what a restart finds again as it wakes. */
  connectedSince(): { readonly hostId: string; readonly at: number }[] {
    return this.#open().flatMap((each) => (each.kept.hostId === undefined ? [] : [{ hostId: each.kept.hostId, at: each.kept.at ?? 0 }]));
  }

  /**
   * The start and way in of the admitted connection of the link `want`, the one the person chose; the bridge connects to it as to a box. No
   * connection of another link is ever used, and none is used for no link named.
   */
  endpoint(want?: string): { readonly start: string; upgrade(path?: string): Promise<Response> } | undefined {
    if (want === undefined) {
      return undefined;
    }
    const open = this.#open()
      .filter((each) => each.kept.hostId === want)
      .sort((left, right) => (right.kept.at ?? 0) - (left.kept.at ?? 0))[0];
    const start = open?.kept.start;
    const hostId = open?.kept.hostId;
    if (open === undefined || start === undefined || hostId === undefined) {
      return undefined;
    }
    return { start, upgrade: async () => this.#upgrade(open.socket, hostId, start) };
  }

  /**
   * The link `want` had a way in that answered nothing (the bridge's open went unanswered): its connections may be stale, sockets nobody closed that
   * still count as the browser being online. They are let go of the way a lost connection is (the browser is offline until it connects again, which
   * its extension does by itself after a 1013), and the next admitted connection of the link is waited for, for `REFRESH_WAIT_MS` or until `signal`
   * ends. A link with no connection is only waited for.
   */
  async refreshLink(want: string | undefined, signal: AbortSignal): Promise<void> {
    if (want === undefined) {
      return;
    }
    const waiting = this.#admission(want, signal);
    for (const stale of this.#open().filter((each) => each.kept.hostId === want)) {
      this.#options.log("box.link", { result: "stale", side: "browser" });
      this.#drop(stale.socket, stale.kept, CLOSE_TRY_AGAIN, "no answer");
    }
    await waiting;
  }

  // Resolves when a connection of `hostId` is admitted, or after `REFRESH_WAIT_MS`, or when `signal` ends.
  #admission(hostId: string, signal: AbortSignal): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    const done = (): void => {
      clearTimeout(timer);
      this.#admittedWaiters.delete(admitted);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const admitted = (id: string): void => {
      if (id === hostId) {
        done();
      }
    };
    const timer = setTimeout(done, this.#options.refreshWaitMs ?? REFRESH_WAIT_MS);
    this.#admittedWaiters.add(admitted);
    signal.addEventListener("abort", done, { once: true });
    return promise;
  }

  /**
   * Resolves true when a connection of one of the links `wants` is admitted within `ms` (or `signal` ends: false), and false when none is. It waits for a
   * new admission and never answers for a link that already stands: the caller reads `connected` first.
   */
  async admitted(wants: readonly string[], ms: number, signal?: AbortSignal): Promise<boolean> {
    if (wants.length === 0 || ms <= 0 || signal?.aborted === true) {
      return false;
    }
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const done = (admitted: boolean): void => {
      clearTimeout(timer);
      this.#admittedWaiters.delete(waiter);
      signal?.removeEventListener("abort", abort);
      resolve(admitted);
    };
    const waiter = (hostId: string): void => {
      if (wants.includes(hostId)) {
        done(true);
      }
    };
    const abort = (): void => done(false);
    const timer = setTimeout(() => done(false), ms);
    this.#admittedWaiters.add(waiter);
    signal?.addEventListener("abort", abort, { once: true });
    return promise;
  }

  /** Whether the link `want` has an admitted connection. */
  connected(want?: string): boolean {
    return this.endpoint(want) !== undefined;
  }

  /** The links with an admitted connection now, the most recently connected first (a link with several connections by its newest). */
  connectedHosts(): readonly string[] {
    const newest = new Map<string, number>();
    for (const each of this.#open()) {
      const hostId = each.kept.hostId;
      if (hostId !== undefined) {
        newest.set(hostId, Math.max(newest.get(hostId) ?? 0, each.kept.at ?? 0));
      }
    }
    return [...newest].sort((left, right) => right[1] - left[1]).map(([hostId]) => hostId);
  }

  /**
   * The Chrome `hostId` is told what it should have (`box_desired`), from its session record, on its newest admitted connection: after a task, a view or a lease
   * ended or a lease was attached. False while it is not linked or does not say `desired`; it is told the same at its next admission.
   */
  tellDesired(hostId: string): boolean {
    const open = this.#open()
      .filter((each) => each.kept.hostId === hostId)
      .sort((left, right) => (right.kept.at ?? 0) - (left.kept.at ?? 0))[0];
    // (not while a window is being opened there: the state would not list it, and its claim tells the Chrome the state that does)
    if (open === undefined || !this.#sessions.desires(hostId) || this.#sessions.opening(hostId)) {
      return false;
    }
    trySend(open.socket, desiredFrame(this.#sessions.desired(hostId)));
    return true;
  }

  /** Writes a frame to the newest admitted browser connection, outside the bridge's pair; false when none is admitted. */
  sendRaw(text: string, start?: string): boolean {
    const open = this.#open()
      .filter((each) => start === undefined || each.kept.start === start)
      .sort((left, right) => (right.kept.at ?? 0) - (left.kept.at ?? 0))[0];
    if (open === undefined) {
      return false;
    }
    trySend(open.socket, text);
    this.#watching();
    return true;
  }

  /** A frame from a connection. */
  message(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    return this.#inOrder(() => this.#message(socket, message));
  }

  async #message(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    this.#heard.set(socket, this.#options.now());
    const kept = keptOf(socket);
    if (typeof message !== "string") {
      socket.close(CLOSE_POLICY, "text only");
      return;
    }
    if (message.length > MAX_FRAME_BYTES || (message.length * 3 > MAX_FRAME_BYTES && utf8Length(message) > MAX_FRAME_BYTES)) {
      this.#options.log("box.link", { result: "refused", reason: "too_large", side: "browser" });
      socket.close(CLOSE_TOO_BIG, "too large");
      return;
    }
    if (kept.phase === "admit") {
      const lost = lostFrame(message);
      if (lost !== undefined) {
        this.#lost(socket, lost, kept);
        return;
      }
      await this.#admit(socket, message, kept);
      return;
    }
    if (kept.phase === "open" && message === LEAVE_WIRE && kept.exp !== undefined && kept.hostId !== undefined) {
      this.#options.grants?.over(kept.hostId, "left");
      this.#drop(socket, kept, CLOSE_NORMAL, "left");
      return;
    }
    // A paired extension is checked against its grant's end on each frame it sends, which is at least every 20 seconds.
    if (kept.phase === "open" && kept.exp !== undefined && kept.hostId !== undefined && kept.exp <= this.#options.now()) {
      this.end(kept.hostId, "expired");
      this.#options.grants?.over(kept.hostId, "expired");
      return;
    }
    if (kept.phase !== "open") {
      return;
    }
    if (message === DECLINED_WIRE) {
      await this.#declined(socket, kept);
      return;
    }
    this.#pass(kept, message);
  }

  /** An admitted connection's frame: a sealed view's chunk goes to the view, anything else to the bridge's socket for it. */
  #pass(kept: Kept, message: string): void {
    if (isViewMsg(message)) {
      if (kept.start !== undefined) {
        this.#options.viewFrame?.(message, kept.start);
        this.#watching();
      }
      return;
    }
    if (isViewGone(message)) {
      // (the browser's own word that it ended a view: nothing of the box's, so it never reaches the bridge's socket)
      const view = readViewGone(message);
      if (view !== undefined && kept.start !== undefined && kept.hostId !== undefined) {
        this.#options.viewGone?.(kept.hostId, kept.start, view);
      }
      return;
    }
    if (isPageMoved(message)) {
      // (the browser's note that a page moved: nothing of the box's either)
      const moved = readPageMoved(message);
      if (moved !== undefined && kept.start !== undefined && kept.hostId !== undefined) {
        this.#options.pageMoved?.(kept.hostId, kept.start, moved.window, moved.ago);
      }
      return;
    }
    if (this.#pair !== undefined && this.#pair.hostId === kept.hostId && this.#pair.start === kept.start) {
      this.#pair.server.send(message);
    }
  }

  /**
   * The bar for Sylo's work in the browser was closed: the tasks working there are moved off it first, and then it is told, so that from then
   * on a call that reaches it is one of a task the person sent there again. The connection stays.
   */
  async #declined(socket: WebSocket, kept: Kept): Promise<void> {
    if (kept.hostId === undefined) {
      return;
    }
    await this.#options.declined?.(kept.hostId);
    this.#options.log("box.link", { result: "declined", side: "browser" });
    trySend(socket, DECLINED_WIRE);
  }

  /**
   * A paired extension says its key is gone, in place of the answer to the welcome it can no longer make. Only the grant its own connection's token names:
   * the token is what says which grant this connection may speak for, and the frame carries no other word of authority, so a frame for another grant, or on
   * a connection whose token names none, is refused. The grant ends as lost, and the connection closes: nothing else of it is admitted.
   */
  #lost(socket: WebSocket, hostId: string, current: Kept): void {
    if (current.tokenGrant === undefined || current.tokenGrant !== hostId || current.proven !== undefined) {
      this.#options.log("box.link", { result: "refused", reason: "lost_unnamed", side: "browser" });
      socket.close(CLOSE_POLICY, "refused");
      return;
    }
    this.#options.log("box.link", { result: "lost", side: "browser" });
    this.#options.grants?.lost(hostId);
    keep(socket, { phase: "gone" });
    socket.close(CLOSE_NORMAL, "lost");
  }

  /** A connection closed: the bridge's socket for it closes with 1001, so the bridge sees the box go. */
  closed(socket: WebSocket): Promise<void> {
    return this.#inOrder(async () => {
      const kept = keptOf(socket);
      if (kept.phase !== "open") {
        return;
      }
      this.#closePair(kept.hostId, kept.start, CLOSE_GOING_AWAY);
      this.#options.log("box.link", { result: "closed", side: "browser" });
      this.#away(kept, false);
      if (kept.hostId !== undefined) {
        const remaining = this.#open().some((each) => each.socket !== socket && each.kept.hostId === kept.hostId);
        this.#options.lost?.(kept.hostId, remaining);
      }
    });
  }

  /** The host was unlinked: every connection that speaks for it is closed, and the bridge's socket on it goes first, as its close would send it. */
  closeHost(hostId: string, code: number): void {
    this.#sessions.forget(hostId);
    let lost = false;
    for (const each of this.#open()) {
      if (each.kept.hostId === hostId) {
        this.#closePair(each.kept.hostId, each.kept.start, CLOSE_GOING_AWAY);
        keep(each.socket, { phase: "gone" });
        try {
          each.socket.close(sendable(code), "unlinked");
        } catch {
          // Already closed.
        }
        this.#options.log("box.link", { result: "unlinked", side: "browser" });
        this.#away(each.kept, true);
        lost = true;
      }
    }
    if (lost) {
      this.#options.lost?.(hostId, false);
    }
  }

  #inOrder(task: () => Promise<void>): Promise<void> {
    const result = this.#order.then(task);
    this.#order = result.catch(() => undefined);
    return result;
  }

  /** What a socket keeps of an admitted browser: who it is, when, what it said it does, and when its grant runs out. */
  #openKept(frame: AdmitFrame, exp: number | undefined): Kept {
    return {
      phase: "open",
      hostId: frame.hostId,
      start: frame.start,
      at: this.#options.now(),
      ...(frame.views === undefined ? {} : { keeps: true }),
      ...(frame.windows === undefined ? {} : { pings: true }),
      ...(frame.calls === true ? { calls: true } : {}),
      ...(exp === undefined ? {} : { exp }),
    };
  }

  /**
   * A second connection of the same host replaces the older one once, when the older has stood a while: the bridge's socket on it goes first,
   * as its close would send it, and it is closed for good. A younger one stands and the newcomer is the one refused, so two browsers on one
   * link settle on one instead of taking it from each other in a loop. True when the newcomer was refused.
   */
  #replacing(socket: WebSocket, frame: { readonly hostId: string; readonly start: string }): boolean {
    const olders = this.#open().filter((each) => each.kept.hostId === frame.hostId);
    const after = this.#options.replaceAfterMs ?? REPLACE_AFTER_MS;
    // (a connection of the same worker, which the extension makes anew after a stall it noticed before the edge did, takes its own old one's place at once)
    if (olders.some((older) => older.kept.start !== frame.start && this.#options.now() - (older.kept.at ?? 0) < after)) {
      this.#options.log("box.link", { result: "refused", reason: "open_elsewhere", side: "browser" });
      socket.close(CLOSE_OTHER_OPEN, "open elsewhere");
      return true;
    }
    for (const older of olders) {
      this.#closePair(older.kept.hostId, older.kept.start, CLOSE_GOING_AWAY);
      keep(older.socket, { phase: "gone" });
      older.socket.close(CLOSE_OTHER_OPEN, "replaced");
      this.#options.log("box.link", { result: "replaced", side: "browser" });
      // A replaced connection is never reported `lost` (a newer one stands), but the views opened on it are bound to it: paused, and served again by the
      // newer connection when it has the same start.
      this.#away(older.kept, false);
    }
    return false;
  }

  async #admit(socket: WebSocket, message: string, current: Kept): Promise<void> {
    const frame = readAdmit(message);
    if (frame === undefined) {
      this.#options.log("box.link", { result: "refused", reason: "frame", side: "browser" });
      socket.close(CLOSE_POLICY, "refused");
      return;
    }
    const passed = await this.#passes(socket, frame, current);
    if (!passed.ok) {
      // A proof the edge could not check now is no refusal of the link: it closes with a code the extension tries again on. A refusal that is
      // final (the grant ended, or the person forgot the browser) came after `box_end`, which makes the extension forget its pairing at once; a
      // 1008 with no `box_end` is one the extension tries again on slowly, and only a run of them ends its link.
      socket.close(passed.retry === true ? CLOSE_TRY_AGAIN : CLOSE_POLICY, passed.retry === true ? "try again" : "refused");
      return;
    }
    const { exp } = passed;
    if (this.#replacing(socket, frame)) {
      return;
    }
    keep(socket, this.#openKept(frame, exp));
    // The record is decided and written before anything is told to the extension: whatever happens after, the next admission finds it.
    const admission = this.#sessions.admit(frame.hostId, {
      start: frame.start,
      calls: frame.calls === true,
      resumes: frame.resumes === true,
      desired: frame.desired === true,
      listed: frame.views,
      windows: frame.windows,
      now: this.#options.now(),
    });
    this.#options.log("box.link", { result: "admitted", side: "browser" });
    // An extension that says `desired` is told the whole of what it should have (every view with its holder and shape, the live windows), which it applies as
    // written: whatever was lost while the link was down is corrected here. (A development link, which is told no `box_admitted`, gets the desired state on its own.)
    // One that only resumes is told which of its views the edge holds, as before, and is asked to close what ends.
    const resumes = frame.resumes === true;
    // (not while a window is being opened or a hand-over is out for it: the state would not list what they make, and the Chrome would close it; the change tells the state when it is over)
    const desired = frame.desired === true && !this.#sessions.opening(frame.hostId) ? this.#sessions.desired(frame.hostId, frame.windows) : undefined;
    if (exp !== undefined) {
      trySend(socket, admittedFrame(exp, undefined, resumes ? admission.keep : undefined, desired));
    } else if (desired !== undefined) {
      trySend(socket, desiredFrame(desired));
    }
    this.#options.admitted?.(frame.hostId, frame.machine, frame.start, frame.views, frame.windows, admission.resumed, admission.gone);
    this.#watching();
    for (const waiter of [...this.#admittedWaiters]) {
      waiter(frame.hostId);
    }
  }

  /** Whether the frame's way in holds: a paired extension's grant and proof, or a development link's secret; a token that names a grant admits only that grant's. */
  async #passes(
    socket: WebSocket,
    frame: AdmitFrame,
    current: Kept,
  ): Promise<{ readonly ok: true; readonly exp?: number } | { readonly ok: false; readonly retry?: true }> {
    if (current.proven !== undefined || "channel" in frame) {
      return this.#provenPasses(frame, current);
    }
    if ("secret" in frame) {
      // A paired extension's token names a grant: no secret admits it.
      return current.tokenGrant === undefined && (await this.#options.admit(frame.hostId, frame.secret)) ? { ok: true } : { ok: false };
    }
    const grants = this.#options.grants;
    if (grants === undefined || current.challenge === undefined || (current.tokenGrant !== undefined && current.tokenGrant !== frame.hostId)) {
      return { ok: false };
    }
    const admitted = await grants.admit({ hostId: frame.hostId, grant: frame.grant, proof: frame.proof }, current.challenge);
    if (!admitted.ok) {
      if ("ended" in admitted) {
        trySend(socket, endFrame(admitted.ended));
      }
      return "refused" in admitted && admitted.refused === UNAVAILABLE ? { ok: false, retry: true } : { ok: false };
    }
    return { ok: true, exp: admitted.exp };
  }

  /** A home channel's inner connection is admitted by what its channel proved, and by nothing else; nothing else by a proof it doesn't carry. */
  #provenPasses(frame: AdmitFrame, current: Kept): { readonly ok: true; readonly exp: number } | { readonly ok: false } {
    if (current.proven !== undefined && "channel" in frame && frame.hostId === current.proven) {
      return { ok: true, exp: current.exp ?? 0 };
    }
    this.#options.log("box.link", { result: "refused", reason: "not_proven", side: "browser" });
    return { ok: false };
  }

  #open(): { readonly socket: WebSocket; readonly kept: Kept }[] {
    return this.#options.ctx
      .getWebSockets(LINK_TAG)
      .map((socket) => ({ socket, kept: keptOf(socket) }))
      .filter((each) => each.kept.phase === "open");
  }

  // The bridge's side of the connection: the pair's client end goes to the bridge, the server end is pumped to and from the browser.
  #upgrade(mac: WebSocket, hostId: string, start: string): Response {
    // A bridge that takes a new socket first lets go of its old one; the browser is told, so it closes the box it opened for it.
    const old = this.#pair;
    if (old !== undefined) {
      this.#closePair(old.hostId, old.start, CLOSE_GOING_AWAY, old.hostId === hostId && old.start === start ? mac : undefined);
    }
    const { 0: client, 1: server } = new WebSocketPair();
    server.accept();
    const pair: Pair = { hostId, start, server };
    this.#pair = pair;
    server.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        trySend(mac, event.data);
      }
    });
    server.addEventListener("close", (event) => {
      if (this.#pair === pair) {
        this.#pair = undefined;
        trySend(mac, closeWire(event.code));
      }
      try {
        server.close(sendable(event.code));
      } catch {
        // Already closed.
      }
    });
    trySend(mac, OPEN_WIRE);
    this.#options.log("box.link", { result: "opened", side: "bridge" });
    return new Response(null, { status: 101, webSocket: client });
  }

  // Closing the bridge's socket from this side is the browser going, so no `box_close` is sent for it unless `tell` names the connection that is
  // staying.
  #closePair(hostId: string | undefined, start: string | undefined, code: number, tell?: WebSocket): void {
    const pair = this.#pair;
    if (pair === undefined || pair.hostId !== hostId || pair.start !== start) {
      return;
    }
    this.#pair = undefined;
    if (tell !== undefined) {
      trySend(tell, closeWire(code));
    }
    try {
      pair.server.close(code);
    } catch {
      // Already closed.
    }
  }
}

function closeWire(code: number): string {
  return JSON.stringify({ v: 1, type: "box_close", code });
}

function trySend(socket: WebSocket, text: string): void {
  try {
    socket.send(text);
  } catch {
    // The far end is gone; its close arrives on its own.
  }
}

/** A code a close frame may carry: one the peer sent that can't be sent back answers 1000. */
function sendable(code: number): number {
  return code >= 1000 && code <= 4999 && code !== 1004 && code !== 1005 && code !== 1006 && code !== 1015 ? code : CLOSE_NORMAL;
}

// `machine` is an opaque id the browser gives for the computer it runs on, the same in the Mac app there (the client protocol, rule 825).
// `views` are the ids of the views an extension holds, listed when it keeps them through a drop of the link and the welcome said the edge reads them.
// A home channel's `box_admit` carries neither a secret nor a grant and proof: its channel proved the grant its `hostId` names (`channel`).
type AdmitFrame =
  | {
      readonly hostId: string;
      readonly secret: string;
      readonly start: string;
      readonly machine?: string;
      readonly views?: readonly string[];
      readonly windows?: readonly string[];
      readonly calls?: true;
      readonly resumes?: true;
      readonly desired?: true;
    }
  | {
      readonly hostId: string;
      readonly grant: string;
      readonly proof: string;
      readonly start: string;
      readonly machine?: string;
      readonly views?: readonly string[];
      readonly windows?: readonly string[];
      readonly calls?: true;
      readonly resumes?: true;
      readonly desired?: true;
    }
  | {
      readonly hostId: string;
      readonly channel: true;
      readonly start: string;
      readonly machine?: string;
      readonly views?: readonly string[];
      readonly windows?: readonly string[];
      readonly calls?: true;
      readonly resumes?: true;
      readonly desired?: true;
    };

const BASE64URL = /^[A-Za-z0-9_-]+$/;

/** The windows an admit lists, when it lists a list of window names; a list that is no such list is left out, as a `machine` is: the browser is admitted and the edge rebuilds nothing from it. */
function windowsOf(windows: unknown): { readonly windows?: string[] } {
  return Array.isArray(windows) && windows.length <= MAX_WINDOWS && windows.every((name) => typeof name === "string" && WINDOW_NAME.test(name))
    ? { windows: windows as string[] }
    : {};
}

/** What an admission says of the browser besides who it is: each member only when it is well formed, and `calls` and `resumes` only ever as `true`. */
function saidOf(from: Record<"machine" | "views" | "windows" | "calls" | "resumes" | "desired", unknown>): {
  readonly machine?: string;
  readonly views?: string[];
  readonly windows?: string[];
  readonly calls?: true;
  readonly resumes?: true;
  readonly desired?: true;
} {
  const { machine, views, windows, calls, resumes, desired } = from;
  return {
    ...(typeof machine === "string" && ID_PATTERN.test(machine) ? { machine } : {}),
    ...(views === undefined ? {} : { views: views as string[] }),
    ...windowsOf(windows),
    // (`calls` is only ever `true`; anything else says nothing, as a `machine` that is no id does)
    ...(calls === true ? { calls: true as const } : {}),
    // (`resumes` is only ever `true` too: the extension says it resumes the views the edge lists as held)
    ...(resumes === true ? { resumes: true as const } : {}),
    // (`desired` too: the extension says it applies the edge's desired state)
    ...(desired === true ? { desired: true as const } : {}),
  };
}

/**
 * The first frame: a development link's host and secret, a paired extension's grant and proof, or on a home channel neither (exactly the
 * members of one of the three).
 */
function readAdmit(message: string): AdmitFrame | undefined {
  const json = parseStrictJson(message);
  if (!json.ok || typeof json.value !== "object" || json.value === null || Array.isArray(json.value)) {
    return undefined;
  }
  const { v, type, hostId, secret, grant, proof, start, machine, views, windows, calls, resumes, desired, ...rest } = json.value as Record<string, unknown>;
  const valid =
    v === LINK_ADMIT_VERSION &&
    type === "box_admit" &&
    Object.keys(rest).length === 0 &&
    typeof hostId === "string" &&
    ID_PATTERN.test(hostId) &&
    typeof start === "string" &&
    START.test(start);
  if (
    !valid ||
    (views !== undefined && !(Array.isArray(views) && views.length <= MAX_VIEWS && views.every((id) => typeof id === "string" && VIEW_ID.test(id))))
  ) {
    return undefined;
  }
  // A `machine` that is no id is left out and the browser admitted without it: an edge that refused one would have the extension forget its pairing.
  const said = saidOf({ machine, views, windows, calls, resumes, desired });
  if (typeof secret === "string" && SECRET.test(secret) && grant === undefined && proof === undefined) {
    return { hostId, secret, start, ...said };
  }
  if (secret === undefined && grant === undefined && proof === undefined) {
    return { hostId, channel: true, start, ...said };
  }
  const isProven =
    secret === undefined &&
    typeof grant === "string" &&
    grant.length <= MAX_GRANT_TEXT &&
    BASE64URL.test(grant) &&
    typeof proof === "string" &&
    proof.length <= MAX_PROOF_TEXT &&
    BASE64URL.test(proof);
  return isProven ? { hostId, grant, proof, start, ...said } : undefined;
}

/** The grant a `box_lost` frame names, when it is exactly the frame an extension sends for a key it lost. */
function lostFrame(message: string): string | undefined {
  if (!message.includes("box_lost")) {
    return undefined;
  }
  const json = parseStrictJson(message);
  if (!json.ok || typeof json.value !== "object" || json.value === null || Array.isArray(json.value)) {
    return undefined;
  }
  const { v, type, hostId, reason, ...rest } = json.value as Record<string, unknown>;
  return v === LINK_ADMIT_VERSION &&
    type === "box_lost" &&
    reason === "key_gone" &&
    Object.keys(rest).length === 0 &&
    typeof hostId === "string" &&
    ID_PATTERN.test(hostId)
    ? hostId
    : undefined;
}

function keep(socket: WebSocket, kept: Kept): void {
  socket.serializeAttachment(kept);
}

function keptOf(socket: WebSocket): Kept {
  const read: unknown = socket.deserializeAttachment();
  if (typeof read !== "object" || read === null) {
    return { phase: "admit" };
  }
  const { phase, hostId, start, at, challenge, exp, tokenGrant, keeps, pings, calls, proven } = read as Record<string, unknown>;
  return {
    phase: phase === "open" || phase === "gone" ? phase : "admit",
    ...(typeof hostId === "string" ? { hostId } : {}),
    ...(typeof start === "string" ? { start } : {}),
    ...(typeof at === "number" ? { at } : {}),
    ...(typeof challenge === "string" ? { challenge } : {}),
    ...(typeof exp === "number" ? { exp } : {}),
    ...(keeps === true ? { keeps } : {}),
    ...(pings === true ? { pings } : {}),
    ...(calls === true ? { calls } : {}),
    ...(typeof tokenGrant === "string" ? { tokenGrant } : {}),
    ...(typeof proven === "string" ? { proven } : {}),
  };
}
