// The extension's end of the sealed view: the offer a person's device signed is checked against the head pinned at pairing, the reply is
// signed with the session key the person's pairing named, and every frame and input then crosses the edge sealed. The crypto core does the
// checks and the sealing (`view.*`); this moves bytes between it and the link, one view at a time.
import type { SealedView, SyloCrypto } from "@sylo/crypto";
import { encodeDown, encodeViewMsg, Reassembly, readUp, readViewMsg, slices, type ViewDown, type ViewMsg, type ViewUp } from "@sylo/protocol/box/view";
import type { BrokerLog } from "../../browser/src/broker/calls.ts";
import type { Newest } from "./head-refresh.ts";

/** How often, while any view is sealed, the devices of the open views are checked against the newest head again. */
export const RECHECK_MS = 60_000;
/** How old a verified newest head may be when a take is checked against it: a take must answer inside the edge's short wait, and the check above is never later than this. */
export const TAKE_HEAD_MS = 60_000;
/**
 * How long after the edge opened a view the head read then still holds the device's offer. The read begins at the open, so it runs while the device makes its
 * offer and its connection rather than after the offer has come (a read of the heads crosses the network, a second or more); an offer later than this reads again.
 */
export const AHEAD_HEAD_MS = 10_000;

/** What the pairing left in the extension: the head the person's devices signed, and the key the extension signs its replies with. */
export interface ViewKeys {
  /** The account's signed head, as pinned when the extension paired; none before the pairing. */
  head(): Promise<Uint8Array | undefined>;
  /** The session key the pairing named: its public half, and a signature (r and s) over a message. None before the pairing. */
  session(): Promise<{ readonly pk: Uint8Array; sign(message: Uint8Array): Promise<Uint8Array> } | undefined>;
  /**
   * Whether this offer (its id) was taken before, and notes it as taken. Kept past the worker's restarts, so an offer replayed after one is
   * refused as it is within one; true when it was seen.
   */
  seen(offer: Uint8Array): Promise<boolean>;
}

/** How long a view lives from its offer, whatever the edge does: the person's own grant for a view, two hours. */
export const VIEW_LIFE_MS = 2 * 60 * 60 * 1000;

/** The sealed view's side of the link to the edge. */
export interface ViewSessionsOptions {
  readonly crypto: SyloCrypto;
  readonly keys: ViewKeys;
  /**
   * The newest head of the account that checks from the genesis against the pin (`PinnedHeads`): an offer is held to it, so a device the person
   * removed since pairing is no device that can open a view or take the browser. Without one, nothing is opened.
   */
  readonly heads: { newest(): Promise<Newest>; recent(maxAgeMs: number): Promise<Newest> };
  /** Writes one frame to the link to the edge; false when the link is down. */
  send(text: string): boolean;
  /** The channel for `view` opened: the person's device is known and the keys agreed. */
  opened(view: string): void;
  /** The viewer's input, opened from a sealed message. */
  input(view: string, input: ViewUp): void;
  /** Sets and clears the timer of a view's own end: the extension's, not the edge's. Defaults to the platform's timers. */
  readonly timers?: { set(run: () => void, ms: number): unknown; clear(timer: unknown): void };
  /** The session for `view` ended on its own: a message that didn't open, or a refused offer. */
  failed(view: string, code: string): void;
  /**
   * A web login is watching (crypto objects spec, rule 287) until the latest end of its open views, or none is (undefined): the
   * popup says so, so the person can see it.
   */
  watching?(until: number | undefined): void;
  now(): number;
  readonly log: BrokerLog;
}

interface Session {
  parts: Reassembly;
  /** The run the edge said the view is for, which the device's offer must name too. */
  readonly run: string;
  /** The signed web grant the edge passed for a view a browser's session key asked for (rule 287); none for a device's. */
  readonly grant: Uint8Array | undefined;
  /** For a view opened under a web grant: when the grant ends, at which the view ends too. */
  until?: number | undefined;
  /** For the same view: when it actually ends, the grant's end or the view's own two hours, whichever is first, which is what the popup says. */
  ends?: number | undefined;
  sealed: SealedView | undefined;
  /** The key id of the device key that signed the offer this view was opened on (under a web grant, the key that signed the grant): its device must still be listed for a take. */
  by?: Uint8Array | undefined;
  /** The timer of the view's own end. */
  life?: unknown;
  /** The channel was lost with the link and is waited for again: a message that is no offer (one still in flight from before) is let go, not the end of the view. */
  paused?: boolean | undefined;
  /** When the view's first offer was taken: the view's two hours run from then, however many times its channel is made again after a pause. */
  born?: number | undefined;
  /** Messages of the view one at a time: signing the reply is asynchronous. */
  line: Promise<unknown>;
  /** The read of the newest head begun when the edge opened the view, for its first offer, when it began, and the pairing's pinned head at that moment. */
  ahead?: { readonly at: number; readonly read: Promise<Newest>; readonly pinned: Promise<Uint8Array | undefined> } | undefined;
}

export class ViewSessions {
  readonly #options: ViewSessionsOptions;
  readonly #sessions = new Map<string, Session>();
  /** The timer of the next check of the open views' devices, while any view is sealed. */
  #recheck: unknown;

  constructor(options: ViewSessionsOptions) {
    this.#options = options;
  }

  /**
   * The edge opened `view` (the box's `view_open`): the device's offer is the first message to come for it. For a view of a browser, `grant` is the
   * signed web grant of its session key, which an offer that session key signed is checked against (rule 287).
   */
  expect(view: string, run: string, grant?: Uint8Array): void {
    // The newest head is read now, while the device makes its offer, and not once the offer has come: the offer is held to it all the same.
    const read = this.#options.heads.newest().catch((): Newest => ({ ok: false, code: "heads_unavailable" }));
    const pinned = this.#options.keys.head().catch(() => undefined);
    this.#sessions.set(view, {
      parts: new Reassembly(),
      run,
      grant,
      sealed: undefined,
      line: Promise.resolve(),
      ahead: { at: this.#options.now(), read, pinned },
    });
  }

  /**
   * The newest head an offer is held to: the read begun when the view was opened, if it is recent, verified a head and was made under the pairing the offer finds
   * (a pairing made anew since pinned another head), and a read made now otherwise.
   */
  async #newestFor(session: Session, pinned: Uint8Array): Promise<Newest> {
    const ahead = session.ahead;
    session.ahead = undefined;
    // (an age below zero is a clock stepped back: that read is not trusted to be recent)
    const age = ahead === undefined ? Number.POSITIVE_INFINITY : this.#options.now() - ahead.at;
    if (ahead !== undefined && age >= 0 && age <= AHEAD_HEAD_MS) {
      const read = await ahead.read;
      const under = await ahead.pinned;
      if (read.ok && under !== undefined && sameBytes(under, pinned)) {
        return read;
      }
    }
    return this.#options.heads.newest();
  }

  forget(view: string): void {
    this.#end(view);
  }

  forgetAll(): void {
    for (const view of [...this.#sessions.keys()]) {
      this.#end(view);
    }
  }

  /**
   * The link to the edge went and the views stay (browser-box spec, the pause of a sealed view): each session keeps what is the view's own (the run, the
   * grant, the device that opened it, its end) and drops the keys of the channel, which the counters make unusable once a message was lost. The device's next
   * message is its fresh offer for the same view, taken as the first message of a new channel; nothing else about the view is asked again.
   */
  suspend(): void {
    for (const session of this.#sessions.values()) {
      session.sealed?.drop();
      session.sealed = undefined;
      session.parts = new Reassembly();
      session.paused = true;
    }
    this.#told();
    if (this.#recheck !== undefined) {
      (this.#options.timers?.clear ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)))(this.#recheck);
      this.#recheck = undefined;
    }
  }

  /** Takes a view out and wipes its keys: nothing of it stays in the core past its life. */
  #end(view: string): void {
    const session = this.#sessions.get(view);
    this.#sessions.delete(view);
    if (session?.life !== undefined) {
      (this.#options.timers?.clear ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)))(session.life);
    }
    session?.sealed?.drop();
    if (session !== undefined) {
      session.sealed = undefined;
    }
    this.#told();
    if (this.#recheck !== undefined && ![...this.#sessions.values()].some((each) => each.sealed !== undefined)) {
      (this.#options.timers?.clear ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)))(this.#recheck);
      this.#recheck = undefined;
    }
  }

  /** While any view is sealed, a check of every open view's device is due in `RECHECK_MS`. */
  #arm(): void {
    if (this.#recheck === undefined) {
      this.#recheck = (this.#options.timers?.set ?? ((run, ms) => setTimeout(run, ms)))(() => void this.#check().catch(() => undefined), RECHECK_MS);
    }
  }

  /**
   * Every open view's device against the newest head, one read for all: a device the head no longer lists, a lost phone the person has removed,
   * has its view ended, which ends the person's control with it. A head that can't be had leaves the views as they are.
   */
  async #check(): Promise<void> {
    this.#recheck = undefined;
    try {
      const open = [...this.#sessions].filter(([, session]) => session.sealed !== undefined && session.by !== undefined);
      if (open.length === 0) {
        return;
      }
      // A view under a web grant ends at the grant's end whether or not a newer head can be had (rule 287).
      for (const [view, session] of open) {
        if (this.#sessions.get(view) === session && this.#lapsed(session)) {
          this.#fail(view, "expired");
        }
      }
      const newest = await this.#options.heads.newest();
      if (!newest.ok) {
        this.#options.log("box.chrome", { step: "refused", code: newest.code });
        return;
      }
      for (const [view, session] of open) {
        if (this.#sessions.get(view) === session && session.sealed !== undefined && session.by !== undefined && !newest.lists(session.by)) {
          this.#fail(view, "unknown_key");
        }
      }
    } finally {
      if ([...this.#sessions.values()].some((session) => session.sealed !== undefined)) {
        this.#arm();
      }
    }
  }

  /**
   * Whether the device that opened `view` is still one of the account's: the newest head the extension can verify must list the key that signed
   * the offer. A key it no longer lists ends the view; a head that can't be had refuses without ending it.
   */
  async listed(view: string, fresh = false): Promise<boolean> {
    const session = this.#sessions.get(view);
    const by = session?.by;
    if (session === undefined || session.sealed === undefined || by === undefined) {
      return false;
    }
    if (this.#lapsed(session)) {
      this.#fail(view, "expired");
      return false;
    }
    // A take reads a head verified in the last minute rather than the whole chain again; handing over control reads fresh.
    const newest = await (fresh ? this.#options.heads.newest() : this.#options.heads.recent(TAKE_HEAD_MS));
    if (this.#sessions.get(view) !== session) {
      return false;
    }
    if (newest.ok && newest.lists(by)) {
      return true;
    }
    if (newest.ok) {
      this.#fail(view, "unknown_key");
    } else {
      this.#options.log("box.chrome", { step: "refused", code: newest.code });
    }
    return false;
  }

  /** Whether the web grant a view rests on has ended (rule 287). */
  #lapsed(session: Session): boolean {
    return session.until !== undefined && this.#options.now() >= session.until;
  }

  /** Tells the popup the latest end of the open views that rest on a web grant (when each view ends, not when its grant does), or that there are none. */
  #told(): void {
    const ends = [...this.#sessions.values()]
      .filter((session) => session.sealed !== undefined && session.ends !== undefined)
      .map((session) => session.ends as number);
    this.#options.watching?.(ends.length === 0 ? undefined : Math.max(...ends));
  }

  isOpen(view: string): boolean {
    return this.#sessions.get(view)?.sealed !== undefined;
  }

  /** A link frame of the edge for a view: ignored for one the extension never opened. */
  receive(text: string): void {
    const chunk = readViewMsg(text);
    const session = chunk === undefined ? undefined : this.#sessions.get(chunk.view);
    if (chunk === undefined || session === undefined) {
      this.#options.log("box.chrome", { step: "ignored" });
      return;
    }
    session.line = session.line.then(() => this.#chunk(chunk.view, session, chunk)).catch(() => this.#fail(chunk.view, "internal"));
  }

  /** A message to the viewer, sealed and cut into chunks. False when the channel isn't open or the link is down. */
  send(view: string, down: ViewDown): boolean {
    const sealed = this.#sessions.get(view)?.sealed;
    if (sealed === undefined) {
      return false;
    }
    const message = sealed.seal(encodeDown(down));
    return message.ok && this.#write(view, message.message);
  }

  #write(view: string, message: Uint8Array): boolean {
    const parts = slices(message);
    return parts.every((data, at) => this.#options.send(encodeViewMsg({ view, more: at < parts.length - 1, data })));
  }

  async #chunk(view: string, session: Session, chunk: ViewMsg): Promise<void> {
    const whole = session.parts.push(chunk.data, chunk.more);
    if (whole === undefined) {
      return;
    }
    if (whole === "too_big") {
      this.#fail(view, "too_large");
      return;
    }
    if (session.sealed === undefined) {
      await this.#offer(view, session, whole);
      return;
    }
    const opened = session.sealed.open(whole);
    // A device that was away (the phone put away, its connection to the edge closed while this link stayed up) comes back with a fresh offer for the view it had, on a channel
    // this side still holds: the offer is not a message of that channel. It makes the next channel when it holds, and when it does not, the channel stands as it was.
    if (!opened.ok && this.#signer(whole) !== undefined) {
      await this.#offer(view, session, whole, true);
      return;
    }
    const input = opened.ok ? readUp(opened.payload) : undefined;
    if (!opened.ok || input === undefined) {
      // A message that doesn't open is a broken channel, never a thing to skip: the counters are strict.
      this.#fail(view, opened.ok ? "bad_input" : opened.code);
      return;
    }
    this.#options.input(view, input);
  }

  /** `replacing`: the offer comes while the view's channel is open (see `#chunk`): one that does not hold is let go of, and the open channel stands. */
  async #offer(view: string, session: Session, offer: Uint8Array, replacing = false): Promise<void> {
    const refuse = (code: string): void => this.#unmade(view, code, replacing);
    const [pinned, key] = await Promise.all([this.#options.keys.head(), this.#options.keys.session()]);
    // The head the offer is held to is the newest the extension can verify, not the one the pairing left: a device removed since is not listed in it.
    const newest = pinned === undefined || key === undefined ? undefined : await this.#newestFor(session, pinned);
    // A view forgotten while its keys were being read is not answered: nothing of it is made.
    if (this.#sessions.get(view) !== session) {
      return;
    }
    if (pinned === undefined || key === undefined) {
      refuse("unpaired");
      return;
    }
    if (newest === undefined || !newest.ok) {
      refuse(newest?.code ?? "heads_unavailable");
      return;
    }
    const head = newest.head;
    // The account is the head's own: the head is not the account's first, so the core reads the account from the head's own `account` member
    // (or its id, for the first).
    const now = this.#options.now();
    const accepted = this.#options.crypto.acceptView({
      offer,
      head,
      view,
      run: session.run,
      browser: key.pk,
      now,
      ...(session.grant === undefined ? {} : { grant: session.grant }),
    });
    if (!accepted.ok) {
      this.#declined(view, session, accepted.code, replacing);
      return;
    }
    // An offer taken once is never taken again, though the worker restarted in between.
    const replayed = await this.#options.keys.seen(accepted.offer);
    if (this.#sessions.get(view) !== session) {
      accepted.sealedView.drop();
      return;
    }
    if (replayed) {
      accepted.sealedView.drop();
      refuse("replayed_request");
      return;
    }
    const signature = await key.sign(accepted.message);
    // Forgotten while the reply was being signed: its keys go with it, no timer is armed and nothing is written or opened.
    if (this.#sessions.get(view) !== session) {
      accepted.sealedView.drop();
      return;
    }
    const replied = accepted.sealedView.finishReply(signature);
    if (!replied.ok) {
      accepted.sealedView.drop();
      refuse(replied.code);
      return;
    }
    this.#begin(view, session, { sealedView: accepted.sealedView, delegation: accepted.delegation }, offer, now, replied.reply, replacing);
  }

  /** An offer that made no channel: the view ends, unless the offer came while a channel was open (`replacing`), which stands as it was. */
  #unmade(view: string, code: string, replacing: boolean): void {
    if (replacing) {
      this.#options.log("box.chrome", { step: "ignored", code });
      return;
    }
    this.#fail(view, code);
  }

  /** An offer that does not hold: a view that waits out a pause ignores it (a chunk of the old channel still on its way, or an offer the device will redo) and ends at its grace; any other view ends. */
  #declined(view: string, session: Session, code: string, replacing = false): void {
    if (replacing) {
      this.#unmade(view, code, true);
      return;
    }
    if (session.paused === true) {
      // (a stray chunk of the old channel must not poison the reassembly of the offer that follows)
      session.parts = new Reassembly();
      this.#options.log("box.chrome", { step: "ignored", code });
      return;
    }
    this.#fail(view, code);
  }

  /** The view is open: it rests on a device key, or under a web grant on the key that signed the grant, and it ends at the grant's end if that is sooner. */
  #begin(
    view: string,
    session: Session,
    accepted: { readonly sealedView: SealedView; readonly delegation?: { readonly signer: Uint8Array; readonly until: number } | undefined },
    offer: Uint8Array,
    now: number,
    reply: Uint8Array,
    replacing = false,
  ): void {
    // A channel made again after a pause is the same device's: an offer another device's key signed does not take over a view that is not its own.
    const signer = accepted.delegation?.signer ?? this.#signer(offer);
    if (session.by !== undefined && (signer === undefined || !sameBytes(signer, session.by))) {
      accepted.sealedView.drop();
      if (replacing) {
        this.#options.log("box.chrome", { step: "ignored", code: "device_changed" });
        return;
      }
      this.#fail(view, "device_changed");
      return;
    }
    // (the channel being replaced is dropped: its counters are of no use to anyone now)
    session.sealed?.drop();
    session.parts = new Reassembly();
    if (session.life !== undefined) {
      (this.#options.timers?.clear ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>)))(session.life);
    }
    session.sealed = accepted.sealedView;
    session.paused = undefined;
    session.by = signer;
    session.until = accepted.delegation?.until;
    session.born ??= now;
    const left = Math.max(0, VIEW_LIFE_MS - (now - session.born));
    const life = session.until === undefined ? left : Math.max(0, Math.min(left, session.until - now));
    session.ends = session.until === undefined ? undefined : now + life;
    session.life = (this.#options.timers?.set ?? ((run, ms) => setTimeout(run, ms)))(
      () => this.#fail(view, session.until === undefined ? "lifetime" : "expired"),
      life,
    );
    this.#arm();
    this.#told();
    if (!this.#write(view, reply)) {
      this.#fail(view, "link");
      return;
    }
    this.#options.log("box.chrome", { step: "sealed" });
    this.#options.opened(view);
  }

  /** The key id the offer says it was signed by, which a take checks against the newest head again. */
  #signer(offer: Uint8Array): Uint8Array | undefined {
    const decoded = this.#options.crypto.decodeObject("view-offer" as Parameters<SyloCrypto["decodeObject"]>[0], offer);
    const by = decoded.ok ? decoded.object.by : undefined;
    return by instanceof Uint8Array ? by : undefined;
  }

  #fail(view: string, code: string): void {
    this.#end(view);
    this.#options.log("box.chrome", { step: "refused", code });
    this.#options.failed(view, code);
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, at) => byte === b[at]);
}
