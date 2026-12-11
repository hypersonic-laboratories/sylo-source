// The service worker's one outbound WebSocket to your Sylo's edge. A paired extension is let in by its grant: the edge sends a challenge, the
// extension answers with the grant and a proof its session key signed, and only then does the edge carry the box's frames. A development link
// names a host and a secret instead. The edge token only routes the connection and lasts minutes, so it is renewed from the pairing's session
// before each connection. The grant's `exp` is checked here against this computer's clock, and a grant the edge says ended is forgotten.
import type { SyloCrypto } from "@sylo/crypto";
import { type Desired, type DesiredView, readDesired, readDesiredFrame } from "@sylo/protocol/box/desired";
import { RESULT_KEPT_MS } from "@sylo/protocol/box/ops";
import { isViewMsg } from "@sylo/protocol/box/view";
import { SignInClient } from "../../app/src/core/auth/sign-in-client.ts";
import type { BrokerLog, Calls } from "../../browser/src/broker/calls.ts";
import { Wire } from "./bridge.ts";
import {
  ENDED_KEY,
  forgetLink,
  HELD_KEY,
  isLink,
  LEAVE_GIVE_UP_MS,
  LINK_KEY,
  type Link,
  type LinkStore,
  ownLink,
  REFUSED_KEY,
  readStoredLink,
  UNDO_GUARD_MS,
  UNDO_MS,
} from "./link.ts";
import type { OwnAddress } from "./pair-build.ts";
import type { PairHost } from "./pair-host.ts";
import { admitFrame, proveHands, readWelcome, type Welcome } from "./pair-prove.ts";
import { readPinnedHead } from "./pinned-head.ts";
import { closeAction, elsewhereWait, linkChange, linkLeft, linkWait, nextRetry, refusedWait, spread } from "./policy.ts";
import type { LinkWriter } from "./view-wire.ts";

const SUBPROTOCOLS = ["sylo", "sylo.host.chrome"];
/**
 * How often a linked worker shows it is in use. Chrome stops an idle extension worker after 30 seconds, and a stopped worker closes the link and loses
 * the views on it, so the worker is touched well inside that for as long as a link is kept, whether or not a task is running.
 */
const KEEPALIVE_MS = 20_000;
/** How often the edge is asked while a view is held, and how long the edge may say nothing before the link is taken as gone (the edge counts the same silence). */
const VIEW_PING_MS = 2000;
const LINK_SILENT_MS = 5000;
/** How often the connection's pings and silence are looked at. */
const LINK_TICK_MS = 1000;
/**
 * How soon a link that was working is tried again after its connection closed: a blink of the network, an edge restart, a sleep. The views wait for it
 * (`VIEW_GRACE_MS`), and Claude in Chrome's bar is back in under a second, so this is not the doubling wait of a link that has not got through.
 */
const RECONNECT_MS = 300;
/**
 * How often a link is tried while views wait for it, or while this Chrome holds a window of a task's. A view waits `VIEW_GRACE_MS` for its link, and the doubling
 * wait (2, 4, 8, 16, 32 s) would try less often than that grace can spare: a network that is back after 40 seconds would be used after the views ended. A
 * task's window outlives the views' grace: it lasts as long as the session does, so the link is tried as often for as long as the session lasts: the ten
 * minutes the edge holds it (`RESULT_KEPT_MS`, which is also how long an answer is kept), counted from when the link was lost. After that, or with nothing
 * waiting, the doubling stands: a window a task left behind must not keep a Chrome that is offline for hours, or an edge that is down, at one try in two seconds.
 */
const WAITING_RETRY_MS = 2000;
/** A link that stood for less than this before it closed is flapping, not blinking: it is tried again by the doubling wait. */
const STOOD_MS = 3000;
/** How long the Sylo app's answer about this computer is remembered when it gave none: asked again on a later connection, not on every reconnect. */
const NO_MACHINE_MS = 5 * 60_000;
/** A token this close to its end is renewed first, so it never runs out mid-handshake. */
const RENEW_BEFORE_MS = 60_000;
/** How soon after a try `ensure` looks again: the person's windows and tabs wake the worker often, and a look reads the link from storage. */
const ENSURE_GAP_MS = 5000;
const PING = '{"v":1,"type":"ping"}';
const LEAVE = '{"v":1,"type":"box_leave"}';
/** Chrome's bar for Sylo's work here was closed (a press on Cancel, or Chrome itself); the edge sends the same back once the tasks working here have gone to the cloud. */
const DECLINED = '{"v":1,"type":"box_declined"}';
/** How long the connection that tells the edge a Chrome is leaving may take, from the token to the edge's close. */
const LEAVE_WAIT_MS = 10_000;
/** The cloud's word that the grant ended: the connection closes after it, with 1008. */
const HOST_END = '{"v":1,"type":"host_end"';

export interface LinkRunInput {
  /** The box's calls now: they are made anew when a link ends, so a link made next starts with none of what the last held. */
  readonly calls: () => Calls;
  readonly start: string;
  readonly store: LinkStore;
  /** This build's own edges and their backends (`ownAddresses`): a kept link to any other edge is never used, and is forgotten. */
  readonly own: readonly OwnAddress[];
  readonly pair: PairHost;
  /** The core for this build's environment, to make a proof. */
  readonly crypto: () => Promise<SyloCrypto>;
  /** A development build's link file; none in a release build. */
  readonly devLink: () => Promise<Link | undefined>;
  /** The running call loses its driver at once, before anything is awaited: it can send nothing more while the link is being ended. */
  readonly stopCall: () => void;
  /** Sylo's work in this Chrome ends: the debugger lets go, the tabs Sylo made or was given close and nothing is held. */
  readonly endAll: () => Promise<void>;
  /** A link is made (or made again): a closed bar on Chrome no longer stands. */
  readonly resume?: () => void;
  /** The edge admitted the link: its frame, which may carry settings (remote-config.ts). */
  readonly config?: (frame: string) => void;
  /**
   * Called every `KEEPALIVE_MS` while a link is kept: an extension API call that needs no permission (the worker's idle timer restarts on one). It reads or
   * changes nothing of the person's, and it is not the only thing that keeps the worker up: the admitted connection pings the edge as well.
   */
  readonly awake?: () => void;
  readonly log: BrokerLog;
  /** The edge admitted a connection: the link is up. */
  readonly connected?: () => void;
  /** Which computer this is for `account` (base64url), when something on it says: the Sylo app's id, through native messaging. Never rejects. */
  readonly machine?: (account: string) => Promise<string | undefined>;
  /** The sealed view's end of the link: the `view_msg` frames that come on it, and a way to write while it is admitted. */
  readonly views?: {
    receive(text: string): void;
    link(send: LinkWriter | undefined, ends?: boolean, moves?: boolean): void;
    /** The connection closed and may come back: the views wait for it (`ViewWire.suspend`); left out, they end as with `link(undefined)`. */
    suspend?(): void;
    /** The views held now, listed in the answer to an edge that keeps the views of a link that dropped (`Welcome.views`). */
    kept?(): string[];
    /** The view the person holds control of now, none when Sylo does: read when a desired state arrives. */
    holding?(): string | undefined;
    /** The edge admitted the link: the account's newest head is read ahead of any view. */
    admitted?(): void;
    /**
     * The views the edge says this Chrome has, with their holders and shapes, applied as written (`box_admitted.desired`, and each `box_desired` frame): the views
     * not listed close, a hold the person has is kept or removed and never granted. `seen` is the views this extension had when the state arrived: only those are
     * closed. `held` is the view the person held then (null: none): a hold given since is not removed by this state. Resolves when the closes are done.
     */
    apply?(views: readonly DesiredView[], seen?: readonly string[], held?: string | null): void | Promise<void>;
  };
  /**
   * The windows the edge says live tasks work in, applied as written after the views (`Desired.windows`): every other window Sylo made here is closed, of those the
   * driver had when the state arrived (`seen`).
   */
  readonly applyWindows?: (names: readonly string[], seen?: readonly string[]) => void | Promise<void>;
  /**
   * The windows whose task asks for the person, as the edge says (`Desired.asking`), replacing the last: the tabs of those windows are held for the task. `names` is
   * undefined for a state that carries no word on it (the set is kept, less the windows that state no longer lists). The asks stand until the edge restates them or the link is forgotten: a link that is down, however long, ends none.
   */
  readonly applyAsking?: (names: readonly string[] | undefined, windows: readonly string[]) => void;
  /** The names of the windows this Chrome's driver has now, listed in the answer to an edge that reads them (`Welcome.sync`). */
  readonly windows?: () => string[];
  readonly now?: () => number;
  /** A number in [0, 1) for spreading the wait before a new try; `Math.random` unless a test sets it. */
  readonly random?: () => number;
}

/**
 * The run of refusals kept so far: how many, and when the first came. An earlier version kept the count alone (a number): its run is taken to start now,
 * so an update never ends a link on a count it can't date. A first refusal starts a run now.
 */
function refusalRun(kept: unknown, now: number): { readonly count: number; readonly since: number } {
  if (typeof kept === "number" && Number.isSafeInteger(kept) && kept > 0) {
    return { count: kept, since: now };
  }
  if (typeof kept === "object" && kept !== null) {
    const { count, since } = kept as Record<string, unknown>;
    if (typeof count === "number" && Number.isSafeInteger(count) && count > 0 && typeof since === "number" && Number.isFinite(since) && since <= now) {
      return { count, since };
    }
  }
  return { count: 0, since: now };
}

/** What writes to the sealed view's side of one connection: false when that connection is not open. */
function writerOf(socket: WebSocket): LinkWriter {
  const write = (text: string): boolean => {
    if (socket.readyState !== WebSocket.OPEN) {
      return false;
    }
    socket.send(text);
    return true;
  };
  // What the socket has taken and not sent yet: the pictures of a view wait for it while it is more than they should add to.
  return Object.assign(write, { backlog: () => socket.bufferedAmount });
}

/**
 * What names the pairing a link belongs to: its host and grant, or its secret for a development link. A renewed token is the same pairing (a development
 * link with a session renews too, and a token in its name made each renewal a new link, which renewed again).
 */
function linkIdentity(link: Link): string {
  return `${link.hostId}|${link.grant ?? link.secret ?? link.token}`;
}

export class LinkRunner {
  readonly #input: LinkRunInput;
  /** The edges of `own`, as the policy compares a kept link's. */
  readonly #edges: readonly string[];
  readonly #now: () => number;
  readonly #random: () => number;
  #socket: WebSocket | undefined;
  /** Each connect takes the next number; a socket of an older one is left to close. */
  #run = 0;
  #retry: ReturnType<typeof setTimeout> | undefined;
  /** The wait before the next try: it grows while the edge can't be reached, and starts over once it admits the link. */
  #wait: number | undefined;
  /** When the link that was working, or that the worker first tried for, was lost: the fast tries end `RESULT_KEPT_MS` after it. None while a link stands. */
  #lostAt: number | undefined;
  #expiry: ReturnType<typeof setTimeout> | undefined;
  /** The beat that keeps the worker up while a link is kept (`awake`): it also stands through the wait before a new try, which no socket covers. */
  #beat: ReturnType<typeof setInterval> | undefined;
  /** The computer's id, asked of the Sylo app once for the life of this worker (and again after `NO_MACHINE_MS` when it gave none). */
  #machine: { readonly account: string; readonly id: string | undefined; readonly at: number } | undefined;
  /** When the admitted connection was admitted. */
  #admittedAt = 0;
  /** Whether the edge of the last connection keeps the views of a link that dropped: if it does not, a drop ends them here as it ends them there. */
  #edgeKeeps = false;
  /** Whether the edge of the last connection reads the windows an admission lists and the note that a view ended here (`Welcome.sync`). */
  #edgeSync = false;
  /** Whether the edge of the last connection reads the note that the page of a window moved on by itself (`Welcome.moves`). */
  #edgeMoves = false;
  /** The `seq` of the newest desired state seen on this link: an admission starts the count again, and a state not above it is an older one. */
  #desiredSeq = 0;
  /** The newest desired state that waits for the one being applied, with the views and windows this extension had when it arrived. */
  #desiredNext:
    | { readonly desired: Desired; readonly seen: { readonly views: readonly string[]; readonly windows: readonly string[]; readonly held: string | null } }
    | undefined;
  #applying: boolean = false;
  /** The connection the edge admitted: only an admitted one is pinged, a connection still being proved takes nothing but its handshake. */
  #admitted: WebSocket | undefined;
  /** Whether the box was opened on this link, so work may be running that a new link or an end must stop. */
  #worked: boolean = false;
  /** Which pairing the runner works with (`linkIdentity`), so a renewed token is told from another link. */
  #current: string | undefined;
  /** A try is under way (the link read, the token renewed) with no socket yet: `ensure` leaves it alone. */
  #busy: boolean = false;
  /** The edge said another connection took this one's place: the link stays kept and nothing tries again until a new connect is asked for. */
  #replaced: boolean = false;
  /** The token kept may be one the edge no longer takes (a connection closed before it was admitted): the next try renews it first. */
  #renewFirst: boolean = false;
  /** How many "open elsewhere" closes in a row, and when `ensure` last looked. */
  #elsewhere: number = 0;
  #ensured = Number.NEGATIVE_INFINITY;
  /** The person pressed Disconnect: this timer ends the time to undo it and then tells the edge (`#finish`); it also stands between tries of that. */
  #held: ReturnType<typeof setTimeout> | undefined;
  /** When the Disconnect that can still be undone was pressed. */
  #heldAt: number | undefined;
  /** Whose pairing that press was of: with `#heldAt`, the press as memory keeps it, for when its marker is not in storage. */
  #heldId: string | undefined;
  /** The edge is being told a Chrome leaves: a second try waits for it. */
  #leaving: boolean = false;
  #leaveWait: number | undefined;
  /** An Undo reconnected a Disconnect and the edge has not admitted it yet: if it ends the grant, the session is signed out as the Disconnect meant. */
  #afterUndo: boolean = false;

  constructor(input: LinkRunInput) {
    this.#input = input;
    this.#edges = input.own.map((each) => each.edge);
    this.#now = input.now ?? Date.now;
    this.#random = input.random ?? Math.random;
  }

  /**
   * Forgets a kept link this build did not make, at the worker's start, before anything connects. Chrome keeps `chrome.storage.local` through an update
   * in place, so a build of one environment updated over another's (or put back over it) finds the other's link there. It goes as any ended link does
   * (`#forget`: the link, its refusals, a Disconnect waiting to be told, the pinned head, the account and the session key), with the reason `other_edge`,
   * and nothing is sent for it: no `box_leave` and no sign-out reach the other environment, whose grant is left to end there (its key being gone, it
   * proves nothing). No reader would use the link meanwhile (`readStoredLink` holds every one to the build's edges); this takes it out of storage.
   */
  async settle(): Promise<void> {
    // Counted before the read: a pairing that keeps its login after it (a popup opened as the worker started) is not this link, and keeps what it wrote.
    const keeps = this.#input.pair.keeps();
    const kept = (await this.#input.store.get([LINK_KEY]).catch(() => ({}) as Record<string, unknown>))[LINK_KEY];
    if (kept !== undefined && linkChange(kept, this.#now(), this.#edges) === "other") {
      this.#run += 1;
      await this.#forget("other_edge", keeps);
    }
  }

  /** Connects with the kept link, and again whenever the connection drops, until the link is gone. */
  connect(): void {
    this.#stop();
    // A press held in memory is not released here: `#undoing` decides, so a wake between the press and its marker cannot reopen the connection.
    this.#replaced = false;
    // A connect started before this one is left behind: it finds its number gone and does nothing more.
    this.#run += 1;
    const run = this.#run;
    void (async () => {
      if (run === this.#run && (await this.#undoing())) {
        return;
      }
      // A link made while another one worked ends that one's work first: the old bearer's calls and tabs do not go on under the new link.
      await this.#endWork();
      this.#input.resume?.();
      await this.#connect(run);
    })();
  }

  /**
   * The worker woke (the browser started, the person opened a window or a tab, an alarm) and the link should be up: when a link is kept and nothing holds,
   * waits for or is making a connection to the edge, one is made. It leaves a connection that stands, a try that waits, and a link another connection took
   * the place of, alone, and asks nothing of the edge when no link is kept. At most one look in `ENSURE_GAP_MS`.
   */
  async ensure(): Promise<void> {
    const idle = (): boolean => this.#socket === undefined && this.#retry === undefined && !this.#busy && !this.#replaced;
    const now = this.#now();
    if (!idle() || now - this.#ensured < ENSURE_GAP_MS) {
      return;
    }
    this.#ensured = now;
    if (await this.#undoing()) {
      return;
    }
    // A press that landed while the link was read holds as well: it has bumped the run, which this connect would otherwise take over.
    if ((await this.#link()) === undefined || !idle() || this.#held !== undefined) {
      return;
    }
    this.#run += 1;
    await this.#connect(this.#run);
  }

  /**
   * The kept link changed in the extension's storage without this runner writing it (a pairing, a development link file, the person clearing it). It is
   * judged as `linkChange` says: taken away, Sylo's work ends and nothing connects; one whose edge is not this build's is forgotten as at the start
   * (`settle`), sending nothing; one that has no end, ended or names one too far out is forgotten like any expired grant; a link of another pairing than
   * the one worked with is connected anew, ending the old one's work first. The same pairing with a renewed token is no change: the runner writes that
   * itself on each renewal.
   */
  async linkChanged(newValue: unknown): Promise<void> {
    const keeps = this.#input.pair.keeps();
    const change = linkChange(newValue, this.#now(), this.#edges);
    if (change === "taken") {
      if (this.#socket !== undefined || this.#worked || this.#retry !== undefined) {
        this.#run += 1;
        this.#stop();
        await this.#endWork(true);
        this.#input.pair.connection("ended");
      }
      return;
    }
    if (change === "other") {
      this.#run += 1;
      await this.#forget("other_edge", keeps);
      return;
    }
    if (change === "expired") {
      this.#run += 1;
      await this.#forget("expired");
      return;
    }
    if (isLink(newValue) && linkIdentity(newValue) === this.#current) {
      return;
    }
    // Refusals of another pairing are no run of this one's.
    if ((await this.#input.store.get([REFUSED_KEY]).catch(() => ({}) as Record<string, unknown>))[REFUSED_KEY] !== undefined) {
      await this.#input.store.remove([REFUSED_KEY]).catch(() => undefined);
    }
    this.connect();
  }

  /** Sylo's work under the link that worked ends: the running call first, then the tabs. */
  async #endWork(always = false): Promise<void> {
    if (!this.#worked && !always) {
      return;
    }
    this.#worked = false;
    this.#input.stopCall();
    await this.#input.endAll().catch(() => undefined);
  }

  /**
   * The person disconnects here: at once the socket closes, no reconnect is allowed and Sylo's work in this Chrome ends, so nothing of Sylo reaches it. The
   * edge is not told yet: the grant, the key and the link are kept for `UNDO_MS` so the person can undo it (`undo`), which the edge could not allow once
   * it had ended the grant. When that passes the extension tells the edge it is leaving (`#finish`), and deletes them and signs the session out. A
   * marker is kept in storage from the press, so a browser closed in between tells the edge at its next start.
   */
  async disconnect(): Promise<void> {
    if (this.#held !== undefined) {
      return;
    }
    // Set before anything is awaited: a second press while the first reads the link finds the Disconnect already held.
    this.#hold(UNDO_MS);
    this.#run += 1;
    this.#stop();
    this.#worked = false;
    this.#input.stopCall();
    const link = await this.#link();
    if (link === undefined) {
      this.#release();
      return;
    }
    const at = this.#now();
    this.#heldAt = at;
    this.#heldId = linkIdentity(link);
    const marked = await this.#input.store.set({ [HELD_KEY]: { at, id: this.#heldId } }).then(
      () => true,
      () => false,
    );
    await this.#input.endAll().catch(() => undefined);
    this.#input.pair.connection("ended");
    if (!marked) {
      // With no marker the window could not be kept through a stopped worker, and the link must not come back: the leave is completed at once, with no Undo.
      void this.#finish();
      return;
    }
    this.#input.pair.undoable(at + UNDO_MS);
  }

  /** The Disconnect waiting for its leave to be sent, as storage keeps it, so a worker that was stopped and started again still knows. */
  async #mark(): Promise<{ readonly at: number; readonly id: string } | undefined> {
    const held = (await this.#input.store.get([HELD_KEY]).catch(() => ({}) as Record<string, unknown>))[HELD_KEY];
    if (typeof held !== "object" || held === null) {
      return undefined;
    }
    const { at, id } = held as Record<string, unknown>;
    return typeof at === "number" && Number.isFinite(at) && typeof id === "string" ? { at, id } : undefined;
  }

  /**
   * Whether a Disconnect is waiting (for its time to be undone, or for the edge to be told), read from storage or, until its marker is written, held in
   * memory: then nothing connects. One whose time ran out is finished here. A marker for another pairing than the one kept (a link made inside the window) is a Disconnect that was overtaken: it is dropped
   * and the kept link is worked with.
   */
  async #undoing(): Promise<boolean> {
    const mark = await this.#mark();
    if (mark === undefined) {
      // A press is held in memory before its marker is written (it reads the link first): that already counts, whichever wake asks. A press whose marker failed has no hold but still has its time, until its leave ends it.
      return this.#held !== undefined || this.#leaving || this.#heldAt !== undefined;
    }
    const link = await this.#link();
    if (link !== undefined && linkIdentity(link) !== mark.id) {
      await this.#overtaken();
      return false;
    }
    const now = this.#now();
    if (now - mark.at < UNDO_MS) {
      if (this.#held === undefined) {
        // A worker started inside the window shows the Disconnect it finds: the pairing is adopted so the popup has one to say it of.
        if (link !== undefined) {
          this.#input.pair.adopt(link);
        }
        this.#heldAt = mark.at;
        this.#heldId = mark.id;
        this.#hold(UNDO_MS - (now - mark.at));
        this.#input.pair.connection("ended");
        this.#input.pair.undoable(mark.at + UNDO_MS);
      }
    } else if (this.#held === undefined && !this.#leaving) {
      await this.#finish();
    }
    return true;
  }

  /** The press as memory holds it, for when its marker was never written or is gone from storage: a Disconnect is never dropped for want of a marker. */
  #pressed(): { readonly at: number; readonly id: string } | undefined {
    return this.#heldAt !== undefined && this.#heldId !== undefined ? { at: this.#heldAt, id: this.#heldId } : undefined;
  }

  /** A link made inside the window took the Disconnect's place: its marker goes, and nothing of the new link is touched. */
  async #overtaken(): Promise<void> {
    this.#release();
    this.#heldAt = undefined;
    this.#heldId = undefined;
    this.#input.pair.leaving(false);
    await this.#input.store.remove([HELD_KEY]).catch(() => undefined);
    this.#input.pair.undoable(undefined);
  }

  /** The person undoes a Disconnect inside its time: the kept link connects again. Nothing happens once the time has passed, or on a tap right after the press. */
  async undo(): Promise<void> {
    const since = this.#heldAt === undefined ? Number.POSITIVE_INFINITY : this.#now() - this.#heldAt;
    if (this.#held === undefined || since >= UNDO_MS || since < UNDO_GUARD_MS) {
      return;
    }
    this.#release();
    this.#heldAt = undefined;
    this.#heldId = undefined;
    this.#afterUndo = true;
    await this.#input.store.remove([HELD_KEY]).catch(() => undefined);
    this.#input.pair.undoable(undefined);
    this.connect();
  }

  #hold(after: number): void {
    clearTimeout(this.#held);
    this.#held = setTimeout(() => void this.#finish(), after);
  }

  #release(): void {
    clearTimeout(this.#held);
    this.#held = undefined;
  }

  /**
   * The time to undo passed: the edge is told the Chrome is leaving, which ends the grant there, and then the grant, the key and the link are deleted and
   * the session is signed out. An edge that can't be reached is tried again, slowly, for `LEAVE_GIVE_UP_MS`, and the link is kept until it has heard
   * (the marker stays, so a restart tries too); after that it is deleted anyway and the grant stays at the edge until it ends.
   */
  async #finish(): Promise<void> {
    this.#release();
    if (this.#leaving) {
      return;
    }
    const stored = await this.#mark();
    const mark = stored ?? this.#pressed();
    const link = await this.#link();
    if (mark === undefined || (link !== undefined && linkIdentity(link) !== mark.id)) {
      if (mark !== undefined) {
        await this.#overtaken();
      }
      return;
    }
    if (link !== undefined && this.#now() - mark.at < LEAVE_GIVE_UP_MS && linkLeft(link.exp, this.#now()) > 0) {
      const next = await this.#tell(link, mark.id, stored !== undefined);
      if (next !== "end") {
        return;
      }
    }
    await this.#ended(link);
  }

  /**
   * Tells the edge the Chrome leaves, while the popup says so. "end" when the Disconnect stands from here; "wait" when the edge could not be reached and a
   * marker in storage owes it another try (without one the link is deleted after this one try, so it never stays kept); "other" when a link made meanwhile took the Disconnect's place.
   */
  async #tell(link: Link, id: string, owed: boolean): Promise<"end" | "wait" | "other"> {
    // The popup says so while the edge is yet to hear (a worker started after the window has no pairing to show until it is adopted).
    this.#input.pair.adopt(link);
    this.#input.pair.connection("ended");
    this.#input.pair.undoable(undefined);
    this.#input.pair.leaving(true);
    this.#leaving = true;
    let left: "left" | "gone" | "later";
    try {
      left = await this.#leave(link);
    } finally {
      this.#leaving = false;
    }
    if (left === "later" && owed) {
      this.#leaveLater();
      return "wait";
    }
    // A link made while the edge was told is not the one that left: it is left alone.
    const now = await this.#link();
    if (now !== undefined && linkIdentity(now) !== id) {
      await this.#overtaken();
      return "other";
    }
    return "end";
  }

  /** The Disconnect stands: nothing of it is owed or kept, the link goes and the session is signed out. */
  async #ended(link: Link | undefined): Promise<void> {
    this.#leaveWait = undefined;
    this.#heldAt = undefined;
    this.#heldId = undefined;
    this.#input.pair.undoable(undefined);
    this.#input.pair.leaving(false);
    await this.#forget("signed_out");
    await this.#signOut(link);
  }

  /** The edge could not be reached for the leave: the next try waits longer than the last. */
  #leaveLater(): void {
    this.#leaveWait = nextRetry(this.#leaveWait);
    this.#hold(spread(this.#leaveWait, this.#random()));
    this.#input.log("box.connection", { result: "leave_later" });
  }

  async #signOut(link: Link | undefined): Promise<void> {
    if (link?.session !== undefined && link.api !== undefined) {
      await new SignInClient(link.api).signOut(link.session).catch(() => undefined);
    }
  }

  /**
   * Tells the edge this Chrome is leaving: a connection made as any other (the token renewed from the session, the proof the session key signs), and on
   * its admission the `box_leave` the edge ends the grant on. "left" when the edge, having been told, closed the connection normally (it ends the grant and unlinks the host before it closes); "gone" when there is nothing
   * to tell (the session or the edge says the grant is over already, or the pairing can no longer prove itself); "later" when the edge could not be reached
   * or did not answer in `LEAVE_WAIT_MS`.
   */
  async #leave(link: Link): Promise<"left" | "gone" | "later"> {
    if (link.grant === undefined) {
      // A development link names no grant: the edge has none to end.
      return "gone";
    }
    const token = await this.#token(link);
    if (token === "ended") {
      return "gone";
    }
    if (token === undefined) {
      return "later";
    }
    return new Promise((resolve) => {
      const socket = new WebSocket(link.edge, [...SUBPROTOCOLS, `sylo.bearer.${token}`]);
      let settled = false;
      let said = false;
      const done = (result: "left" | "gone" | "later"): void => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        if (socket.readyState <= WebSocket.OPEN) {
          socket.close(1000);
        }
        resolve(result);
      };
      const timer = setTimeout(() => done("later"), LEAVE_WAIT_MS);
      socket.addEventListener("message", (event) => {
        const text = typeof event.data === "string" ? event.data : "";
        if (text.startsWith('{"v":1,"type":"box_welcome"')) {
          void this.#leaveProof(socket, link, text, done);
        } else if (text.startsWith('{"v":1,"type":"box_admitted"')) {
          said = true;
          socket.send(LEAVE);
        } else if (text.startsWith('{"v":1,"type":"box_end"')) {
          done("gone");
        }
      });
      socket.addEventListener("close", (event) => done(said && event.code === 1000 ? "left" : "later"));
    });
  }

  /** The leave connection's answer to its welcome. */
  async #leaveProof(socket: WebSocket, link: Link, text: string, done: (result: "gone" | "later") => void): Promise<void> {
    const proof = await this.#proof(link, text, false);
    if (!proof.ok) {
      done(proof.lost ? "gone" : "later");
    } else if (socket.readyState === WebSocket.OPEN) {
      socket.send(proof.frame);
    }
  }

  /**
   * The bar Chrome shows while Sylo works in it was closed, by a press on its Cancel or by Chrome itself (Chrome reports both the same), so Sylo's work here is
   * declined for the tasks working here. The debugger has let
   * go and Sylo's tabs are closing (debugger-cdp.ts), the running call is stopped, and nothing attaches again yet. The edge is told (`box_declined`): it sends those tasks to the
   * cloud box, with nothing asked, and says so back, and only then may the debugger attach again, for a task the person sends here anew. The pairing and the
   * connection stay: dismissing that bar is no Disconnect, and it never asks for the phone again. With no admitted connection there is no task working
   * here to move, and the next connection lets the debugger attach again.
   */
  cancelled(): void {
    // The call that is running loses its driver at once: nothing of it reaches this Chrome after the bar closed.
    this.#input.stopCall();
    const socket = this.#admitted;
    if (socket !== undefined && socket === this.#socket && socket.readyState === WebSocket.OPEN) {
      socket.send(DECLINED);
      this.#input.log("box.connection", { result: "declined" });
    }
  }

  /** The link ends here, for a reason of the extension's own: the same as a grant that ended. */
  async end(reason: string): Promise<void> {
    this.#run += 1;
    await this.#forget(reason);
  }

  async #link(): Promise<Link | undefined> {
    const stored = await readStoredLink(this.#input.store, this.#input.own);
    if (stored !== undefined) {
      return stored;
    }
    // The link file is held to the same addresses as a stored link, so it renews where the link it is written back as will.
    const dev = await this.#input.devLink();
    return dev === undefined ? undefined : ownLink(dev, this.#input.own);
  }

  /**
   * The grant is over, however it ended: nothing of it stays, first of all Sylo's work in this Chrome. `keptSince` is how many pairings had begun keeping
   * their login (`PairHost.keeps`) when the link being forgotten was read: once another has begun since, the link, key and pairing in storage are that new
   * one's, and nothing more of them is removed or ended. Each check runs in the same turn as the removal it guards, and `keeps` moves before the pairing
   * writes anything, so a pairing's writes either come after the removal or are seen by the check.
   */
  async #forget(reason: string, keptSince?: number): Promise<void> {
    const overtaken = (): boolean => keptSince !== undefined && this.#input.pair.keeps() !== keptSince;
    this.#release();
    // Whatever of the link's run is still awaiting (a refusal being counted, a try) finds its number gone and writes nothing after this.
    this.#run += 1;
    this.#stop();
    this.#current = undefined;
    this.#worked = false;
    this.#input.stopCall();
    // A Disconnect that was undone and then met the end of the grant meant the session to end too, as the press did before the Undo.
    const undone = this.#afterUndo && reason !== "signed_out" ? await this.#link().catch(() => undefined) : undefined;
    this.#afterUndo = false;
    // The stored link goes before any tab is closed, so a tab that is slow to go (a page holding it behind a dialog) cannot keep a link that ended.
    if (overtaken()) {
      return;
    }
    await forgetLink(this.#input.store).catch(() => undefined);
    // Why, for the next time someone asks why this Chrome was let go (content-free: a word and a time).
    await this.#input.store.set({ [ENDED_KEY]: { reason, at: this.#now() } }).catch(() => undefined);
    await this.#input.endAll().catch(() => undefined);
    if (overtaken()) {
      return;
    }
    await this.#input.pair.dropKey().catch(() => undefined);
    this.#input.log("box.connection", { result: "forgotten", reason });
    if (overtaken()) {
      return;
    }
    this.#input.pair.connection("ended");
    this.#input.pair.forgetLocal(reason);
    if (undone !== undefined) {
      await this.#signOut(undone);
    }
  }

  #stop(): void {
    // A view lives only as long as its link: it is torn down with the connection it ran on, before the socket's own close is heard.
    this.#input.views?.link(undefined);
    clearTimeout(this.#retry);
    clearTimeout(this.#expiry);
    clearInterval(this.#beat);
    this.#retry = undefined;
    this.#expiry = undefined;
    this.#beat = undefined;
    this.#admitted = undefined;
    const socket = this.#socket;
    this.#socket = undefined;
    if (socket !== undefined && socket.readyState <= WebSocket.OPEN) {
      socket.close(1000);
    }
  }

  #later(run: number, after?: number): void {
    // (a wait the edge's own rule sets, or a refusal's, is spread the same way as the doubling one, and does not move the doubling)
    let wait = after ?? nextRetry(this.#wait);
    if (after === undefined) {
      // (views that wait for this link, or the windows of tasks working in this Chrome, are why it is tried often: the doubling holds where it was, and takes
      // over once none is left. The session is the person's and the task's, and the link's outage must not be longer than it needs to be.)
      this.#lostAt ??= this.#now();
      const session = this.#now() - this.#lostAt < RESULT_KEPT_MS;
      if (session && (this.#input.views?.kept?.().length || this.#input.windows?.().length)) {
        wait = Math.min(wait, WAITING_RETRY_MS);
      } else {
        this.#wait = wait;
      }
    }
    this.#retry = setTimeout(
      () => {
        this.#retry = undefined;
        if (run === this.#run) {
          void this.#connect(run);
        }
      },
      spread(wait, this.#random()),
    );
  }

  /** A refusal that did not say the grant ended: counted (kept across the worker's restarts), tried again slowly, and the link ends only after a day of them. */
  async #refused(run: number): Promise<void> {
    this.#busy = true;
    try {
      await this.#countRefusal(run);
    } finally {
      this.#busy = false;
    }
  }

  async #countRefusal(run: number): Promise<void> {
    const kept = (await this.#input.store.get([REFUSED_KEY]).catch(() => ({}) as Record<string, unknown>))[REFUSED_KEY];
    const now = this.#now();
    const refusals = refusalRun(kept, now);
    const count = refusals.count + 1;
    if (run !== this.#run) {
      return;
    }
    const wait = refusedWait(count, now - refusals.since);
    if (wait === undefined) {
      this.#input.log("box.connection", { result: "refused", count });
      await this.#forget("refused");
      return;
    }
    await this.#input.store.set({ [REFUSED_KEY]: { count, since: refusals.since } }).catch(() => undefined);
    this.#input.log("box.connection", { result: "refused_retry", count });
    this.#later(run, wait);
  }

  async #connect(run: number): Promise<void> {
    this.#busy = true;
    try {
      await this.#attempt(run);
    } finally {
      this.#busy = false;
    }
  }

  async #attempt(run: number): Promise<void> {
    const link = await this.#link();
    if (run !== this.#run) {
      return;
    }
    const { log, pair } = this.#input;
    if (link === undefined) {
      log("box.connection", { result: "not_linked" });
      pair.adopt(undefined);
      // Nothing is linked, so nothing is kept awake: a beat left from the wait before this try would hold the worker up for no link.
      clearInterval(this.#beat);
      this.#beat = undefined;
      return;
    }
    pair.adopt(link);
    this.#current = linkIdentity(link);
    if (linkLeft(link.exp, this.#now()) === 0) {
      await this.#forget("expired");
      return;
    }
    this.#watch(run, link.exp);
    this.#keepAwake();
    pair.connection("connecting");
    const token = await this.#token(link);
    if (run !== this.#run) {
      return;
    }
    if (token === "ended") {
      await this.#forget("session_ended");
      return;
    }
    if (token === undefined) {
      pair.connection("offline");
      this.#later(run);
      return;
    }
    this.#open(run, link, token);
  }

  /** Touches the worker every `KEEPALIVE_MS` for as long as the link is kept (until `#stop`), so it is not stopped between a drop and the next try. */
  #keepAwake(): void {
    const { awake } = this.#input;
    // (a try that comes while the beat stands leaves it as it is: its ticks would never come if each try started them over)
    if (awake !== undefined && this.#beat === undefined) {
      this.#beat = setInterval(awake, KEEPALIVE_MS);
    }
  }

  /**
   * Watches for the end of the grant by this computer's clock. A timer takes about 24 days at most and a grant can last for years, so a longer wait is kept in
   * steps and the end is judged again at each, never believed from a timer that fired early. The grant is the only end: no time unused or since it was
   * first seen ends the link.
   */
  #watch(run: number, exp: unknown): void {
    this.#expiry = setTimeout(
      () => {
        if (run !== this.#run) {
          return;
        }
        if (linkWait(exp, this.#now()) === 0) {
          void this.#forget("expired");
        } else {
          this.#watch(run, exp);
        }
      },
      linkWait(exp, this.#now()),
    );
  }

  /** An edge token good for another minute; `ended` when the backend no longer takes the session; undefined when it can't be reached. */
  async #token(link: Link): Promise<string | "ended" | undefined> {
    if (link.session === undefined || link.api === undefined) {
      return link.token;
    }
    if (!this.#renewFirst && link.tokenExpires !== undefined && link.tokenExpires - RENEW_BEFORE_MS > this.#now()) {
      return link.token;
    }
    const renewed = await new SignInClient(link.api).renew(link.session);
    if (renewed.ok) {
      this.#renewFirst = false;
      await this.#input.store.set({ link: { ...link, token: renewed.value.edgeToken, tokenExpires: renewed.value.expires } });
      return renewed.value.edgeToken;
    }
    return renewed.problem === "unauthenticated" ? "ended" : undefined;
  }

  /** Acts on the edge's own frames: the challenge, the admission and the end. True when it was one; anything else is the box's, for the wire. */
  #control(socket: WebSocket, link: Link, text: string): boolean {
    if (text.startsWith('{"v":1,"type":"box_welcome"')) {
      void this.#answer(socket, link, text);
    } else if (text.startsWith('{"v":1,"type":"box_admitted"')) {
      this.#wait = undefined;
      this.#lostAt = undefined;
      this.#elsewhere = 0;
      this.#admitted = socket;
      this.#admittedAt = this.#now();
      this.#afterUndo = false;
      this.#renewFirst = false;
      // The edge took the link: refusals before it are no longer a run.
      void this.#input.store
        .get([REFUSED_KEY])
        .then((kept) => (kept[REFUSED_KEY] === undefined ? undefined : this.#input.store.remove([REFUSED_KEY])))
        .catch(() => undefined);
      this.#input.pair.connection("online");
      // A view kept through a drop is served again from here: the device makes its channel again as soon as the edge tells it the link is back, which is
      // before the edge's box opens on this connection.
      this.#input.views?.link(writerOf(socket), this.#edgeSync, this.#edgeMoves);
      this.#input.views?.admitted?.();
      // What the edge says this Chrome should have, applied as written: a hold or a window it has no record of (it restarted, or a close was lost) never outlives
      // the admission. An older edge says none, and nothing changes.
      this.#desiredSeq = 0;
      this.#applyDesired(readDesired(desiredOf(text)));
      this.#input.connected?.();
      // The settings the edge sends with its admission (remote-config.ts): data the extension holds to its bounds, never an order.
      this.#input.config?.(text);
    } else if (text.startsWith('{"v":1,"type":"box_desired"')) {
      // A task or a lease ended, or a lease was attached again, while the link is up: the edge says the whole desired state again. Only on the link that was admitted
      // (a development link is admitted by its own handshake): a frame on a connection that is closing, or that never was, is no state.
      if (this.#admitted === socket) {
        this.#applyDesired(readDesiredFrame(text));
      }
    } else if (text.startsWith('{"v":1,"type":"box_end"')) {
      void this.#forget("ended");
    } else if (text === DECLINED) {
      // The tasks the person declined this Chrome for work in the cloud now: a call that comes from here on is of a task sent here anew.
      this.#input.resume?.();
    } else {
      return false;
    }
    return true;
  }

  /**
   * The desired state, the views first so a hold the edge no longer has is gone before a window is closed, then the windows. A state that was not well formed is none.
   * One at a time and in the edge's order: a state whose `seq` is not above the newest seen is dropped, one that arrives while another is being applied waits, and of
   * those that wait only the newest is applied (each is the whole of what the Chrome should have). What this extension has is read when the state arrives, so a view or
   * a window made after it is the edge's newer word and is not closed by it.
   */
  #applyDesired(desired: Desired | undefined): void {
    if (desired === undefined) {
      return;
    }
    if (desired.seq !== undefined) {
      if (desired.seq <= this.#desiredSeq) {
        return;
      }
      this.#desiredSeq = desired.seq;
    }
    const { views, windows } = this.#input;
    this.#desiredNext = { desired, seen: { views: views?.kept?.() ?? [], windows: windows?.() ?? [], held: views?.holding?.() ?? null } };
    if (!this.#applying) {
      this.#applying = true;
      void this.#applyNext();
    }
  }

  async #applyNext(): Promise<void> {
    try {
      for (let next = this.#desiredNext; next !== undefined; next = this.#desiredNext) {
        this.#desiredNext = undefined;
        const { views, applyWindows, applyAsking } = this.#input;
        try {
          applyAsking?.(next.desired.asking, next.desired.windows);
          await views?.apply?.(next.desired.views, next.seen.views, next.seen.held);
          await applyWindows?.(next.desired.windows, next.seen.windows);
        } catch {
          this.#input.log("box.connection", { result: "desired_failed" });
        }
      }
    } finally {
      this.#applying = false;
    }
  }

  #open(run: number, link: Link, token: string): void {
    const { calls, log, pair, views } = this.#input;
    const socket = new WebSocket(link.edge, [...SUBPROTOCOLS, `sylo.bearer.${token}`]);
    this.#socket = socket;
    let tick: ReturnType<typeof setInterval> | undefined;
    let heard = this.#now();
    let pinged = heard;
    let over = false;
    // The box's own frames (open, close, a call, the cloud's host_end) go through the wire, which keeps a socket that is still up when the bridge opens the box
    // again; the edge's frames about the link itself (challenge, admission, end) are this runner's.
    const wire = new Wire(calls, socket, HOST_END, {
      opened: () => {
        this.#wait = undefined;
        this.#worked = true;
        views?.link(writerOf(socket), this.#edgeSync, this.#edgeMoves);
        pair.connection("online");
      },
      ended: () => void this.#forget("ended"),
    });
    // The connection is over, by its close or by its silence: once.
    const gone = (event: { readonly code: number; readonly reason: string }): void => {
      if (over) {
        return;
      }
      over = true;
      clearInterval(tick);
      // The views wait for the link to come back (a blink is not their end) when the edge does the same; a link that was stopped on purpose took them down in `#stop`.
      if (views?.suspend !== undefined && this.#edgeKeeps) {
        views.suspend();
      } else {
        views?.link(undefined);
      }
      wire.closed(1006);
      log("box.connection", { result: event.reason === "silent" ? "silent" : "closed", code: event.code });
      if (run === this.#run && this.#socket === socket) {
        this.#closed(run, socket, event);
      }
    };
    socket.addEventListener("open", () => {
      // A development link speaks first; a paired extension waits for the edge's challenge.
      if (link.grant === undefined && link.secret !== undefined) {
        // (it is for the repository's own edge, which keeps the views of a link that dropped, and so lists them)
        this.#edgeKeeps = true;
        this.#edgeSync = true;
        this.#edgeMoves = true;
        const kept = this.#input.views?.kept?.();
        const windows = this.#input.windows?.();
        socket.send(
          JSON.stringify({
            v: 1,
            type: "box_admit",
            hostId: link.hostId,
            secret: link.secret,
            start: this.#input.start,
            ...(kept === undefined ? {} : { views: kept }),
            ...(windows === undefined ? {} : { windows }),
            calls: true,
            resumes: true,
            desired: true,
          }),
        );
        // (no frame of the edge says a development link was admitted: its first frame is the admission, and a ping comes 20 seconds after it)
        this.#admitted = socket;
        this.#admittedAt = this.#now();
        views?.link(writerOf(socket), this.#edgeSync, this.#edgeMoves);
      }
      // The edge hears from an admitted connection at least every 20 seconds, a box open on it or not: the grant's end is judged on each frame, and
      // Chrome counts a message on a WebSocket as the worker being in use. While a view is held the edge is asked every 2 seconds, and no word of it for
      // 5 seconds is the link gone: a connection that stalls (a network that left, a computer that slept) closes nothing by itself, so this is the only
      // way it ends, and the views wait for the next one as they do for any close. The edge keeps the same count of this connection's silence.
      heard = this.#now();
      pinged = heard;
      tick = setInterval(() => {
        const now = this.#now();
        const viewing = (views?.kept?.().length ?? 0) > 0;
        if (this.#admitted === socket && viewing && now - heard >= LINK_SILENT_MS) {
          closeSilent(socket, gone);
          return;
        }
        const every = viewing ? VIEW_PING_MS : KEEPALIVE_MS;
        if (socket.readyState === WebSocket.OPEN && (wire.open || this.#admitted === socket) && now - pinged >= every) {
          pinged = now;
          socket.send(PING);
        }
      }, LINK_TICK_MS);
    });
    socket.addEventListener("message", (event) => {
      heard = this.#now();
      const text = typeof event.data === "string" ? event.data : "";
      if (this.#control(socket, link, text)) {
        return;
      }
      if (isViewMsg(text)) {
        views?.receive(text);
      } else {
        wire.route(text);
      }
    });
    socket.addEventListener("close", gone);
  }

  /** The connection the runner holds closed: what the edge's close means (`closeAction`) says what comes next. */
  #closed(run: number, socket: WebSocket, event: { readonly code: number; readonly reason: string }): void {
    this.#socket = undefined;
    // A token the edge never took (the close came before its admission) may be one the clock called good and the edge did not: renewed next time.
    if (this.#admitted !== socket) {
      this.#renewFirst = true;
    }
    const action = closeAction(event.code, event.reason);
    this.#input.pair.connection("offline");
    if (action === "refused") {
      void this.#refused(run);
    } else if (action === "elsewhere") {
      this.#elsewhere += 1;
      this.#later(run, elsewhereWait(this.#elsewhere));
    } else if (action === "retry") {
      // A link that was working comes back at once (a blink), once; a link that never got through, or that stood only a moment, by the doubling wait.
      const blink = this.#admitted === socket && this.#now() - this.#admittedAt >= STOOD_MS;
      if (this.#admitted === socket) {
        // A link that was working is lost now: the session it carried is held for ten minutes from here.
        this.#lostAt = this.#now();
      }
      this.#later(run, blink ? RECONNECT_MS : undefined);
    } else {
      // Another connection took this one's place and stands: nothing will try again, so nothing is waited for and the worker may rest.
      this.#replaced = true;
      clearInterval(this.#beat);
      this.#beat = undefined;
    }
  }

  /** The challenge answered with the grant and a proof the session key signs. A key or a core that won't serve closes the connection to try again. */
  async #answer(socket: WebSocket, link: Link, text: string): Promise<void> {
    if (link.grant === undefined) {
      // A development link speaks first and takes no challenge.
      return;
    }
    const proof = await this.#proof(link, text, true);
    if (!proof.ok) {
      if (proof.lost) {
        // The link may end while the proof is made (the edge's box_end comes in right after its welcome): a pairing already forgotten is not forgotten again
        // for a reason of this answer's, such as its pin being gone with it.
        if (this.#socket === socket) {
          // The key is gone from this browser's storage (site data cleared, or dropped by the browser when its disk filled), so nothing can prove this pairing again:
          // the edge is told so before the link goes, and marks this Chrome lost rather than offline, which says so to the person (the browser-box spec, rule 153).
          // The frame names no secret and carries no proof: the connection's own token names the grant it can speak for. An edge that does not know it closes the
          // connection, and the pairing goes all the same.
          if (proof.code === "no_key" && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ v: 1, type: "box_lost", hostId: link.hostId, reason: "key_gone" }));
          }
          await this.#forget("lost");
        }
        return;
      }
      this.#input.log("box.connection", { result: "no_proof", code: proof.code });
      socket.close(1000);
      return;
    }
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(proof.frame);
    }
  }

  /** The id of this computer, asked of the Sylo app once for the life of the worker: a reconnect never waits on the app again. */
  async #computer(account: string): Promise<string | undefined> {
    const kept = this.#machine;
    if (kept !== undefined && kept.account === account && (kept.id !== undefined || this.#now() - kept.at < NO_MACHINE_MS)) {
      return kept.id;
    }
    const id = await (this.#input.machine?.(account) ?? Promise.resolve(undefined));
    this.#machine = { account, id, at: this.#now() };
    return id;
  }

  /**
   * The `box_admit` frame that answers an edge's welcome: the grant and the proof. `lost` when the pairing can never prove itself again (site data cleared, the
   * pin gone or altered); any other failure is one to try again on, a key or a pin that could not be read just now among them.
   */
  async #proof(
    link: Link,
    text: string,
    withMachine: boolean,
  ): Promise<{ readonly ok: true; readonly frame: string } | { readonly ok: false; readonly code: string; readonly lost: boolean }> {
    const failed = (code: string, lost = false): { readonly ok: false; readonly code: string; readonly lost: boolean } => ({ ok: false, code, lost });
    if (link.grant === undefined) {
      return failed("no_grant");
    }
    const welcome = readWelcome(text);
    const account = (await this.#input.store.get(["pairing.account"]))["pairing.account"];
    if (welcome === undefined || typeof account !== "string") {
      return failed("welcome");
    }
    // Asked while the proof is made, and only of an edge that said it reads one: an older edge refuses a member it does not know.
    const machine = withMachine && welcome.machine ? this.#computer(account) : Promise.resolve(undefined);
    if (withMachine) {
      this.#edgeKeeps = welcome.views;
      this.#edgeSync = welcome.sync;
      this.#edgeMoves = welcome.moves;
    }
    // A key store that can't be read now (IndexedDB failing to open after a crash or an update, a transaction aborted) is a moment's: the proof is tried
    // again. Only a key store that answers it holds no key is a pairing that can never prove itself again.
    let key: Awaited<ReturnType<PairHost["sessionKey"]>>;
    try {
      key = await this.#input.pair.sessionKey();
    } catch {
      return failed("key_unread");
    }
    if (key === undefined) {
      // Site data cleared: the grant can never be proven again.
      return failed("no_key", true);
    }
    const crypto = await this.#input.crypto().catch(() => undefined);
    if (crypto === undefined) {
      return failed("no_core");
    }
    // The head the pairing pinned is read back and held to the grant before the extension proves anything: a pairing whose pin is gone or altered is over.
    const pinned = await readPinnedHead(this.#input.store, crypto, link.grant).catch(() => undefined);
    if (pinned === undefined) {
      // Storage or the core failing to read it now says nothing about the pin: tried again.
      return failed("pin_unread");
    }
    if (!pinned.ok) {
      this.#input.log("box.connection", { result: "no_pin", code: pinned.code });
      return failed("no_pin", true);
    }
    const proved = await proveHands({ crypto, key, account, grantId: link.hostId, welcome });
    if (!proved.ok) {
      return failed(proved.code);
    }
    const said = await machine;
    if (withMachine) {
      this.#input.log("box.connection", { result: "machine", said: said !== undefined });
    }
    return {
      ok: true,
      frame: admitFrame({
        hostId: link.hostId,
        grant: link.grant,
        proof: proved.proof,
        start: this.#input.start,
        machine: said,
        ...this.#told(welcome, withMachine),
      }),
    };
  }

  /** The views and the windows the extension has, told only to an edge that said it reads them: an older edge refuses a member it does not know. */
  #told(welcome: Welcome, withMachine: boolean): Told {
    const views = withMachine && welcome.views ? this.#input.views?.kept?.() : undefined;
    const windows = withMachine && welcome.sync ? this.#input.windows?.() : undefined;
    return {
      ...(views === undefined ? {} : { views }),
      ...(windows === undefined ? {} : { windows }),
      // This worker keeps the answer to each call by its id and answers a repeated id from it (`Calls`), through any drop of the link while it lives.
      ...(withMachine && welcome.calls ? { calls: true as const } : {}),
      // This worker lets go of a hold the edge did not resume, given the list of the ones it did (`box_admitted.resumed`).
      ...(withMachine && welcome.resumes ? { resumes: true as const } : {}),
      ...(withMachine && welcome.desired ? { desired: true as const } : {}),
    };
  }
}

/** What the answer to an edge's welcome tells it of this extension, each member only for an edge that said it reads it. */
interface Told {
  readonly views?: readonly string[];
  readonly windows?: readonly string[];
  readonly calls?: true;
  readonly resumes?: true;
  readonly desired?: true;
}

/** The `desired` member of an admission, as it came; undefined for an older edge, which says none (`readDesired` holds what it is to its shape). */
function desiredOf(text: string): unknown {
  try {
    return (JSON.parse(text) as { desired?: unknown }).desired;
  } catch {
    return undefined;
  }
}

/** Closes a connection that has gone silent and says so as its close: a stalled one closes nothing by itself. */
function closeSilent(socket: WebSocket, gone: (event: { code: number; reason: string }) => void): void {
  try {
    socket.close();
  } catch {
    // Closing a connection that is already gone.
  }
  gone({ code: 1006, reason: "silent" });
}

/** What the worker gives the runner it starts: where the runner is kept for the rest of the worker, and a way to hear the kept link change. */
export interface LinkStart<R> {
  /** The runner, handed to what wakes it (a browser start, a pairing that ends, a press in the popup): until then those start nothing of it. */
  set(runner: R): void;
  /** Calls `changed` with the new value of the kept link whenever something else writes it. */
  listen(changed: (value: unknown) => void): void;
}

/**
 * The worker's start, in the one order that keeps another build's link from reaching anything: it is forgotten (`settle`) before the runner is handed
 * out, the storage listener added or a connection made, so nothing of it, a held Disconnect included, reaches the other environment.
 */
export async function startLink<R extends Pick<LinkRunner, "settle" | "connect" | "linkChanged">>(runner: R, start: LinkStart<R>): Promise<void> {
  await runner.settle();
  start.set(runner);
  start.listen((value) => void runner.linkChanged(value));
  runner.connect();
}
