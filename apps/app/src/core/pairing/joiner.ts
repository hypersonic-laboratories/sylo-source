// A new phone joining the account through one already signed in (backend API spec, rules 127 to 133; crypto objects spec, rules 105 to
// 113), in either role: showing a code the other phone types, renewed with a new pairing while the person stays on it, or typing the code
// the other phone shows. Then the handshake, the offer with this phone's new keys and the place the edge saw it at, and polling until the
// person approves or says no on the other phone. Approved, the claim gives the transfer and the session: the transfer opens against the
// account's chain, this phone stores the transfer's head itself, and keeps its device only once the backend serves that head, so it opens
// nothing before its head binds, and a pairing never claimed adds no device.
// It then registers, and signs in with the claimed session, as a device that joined with the recovery words goes on.
// A phone that signed in first knows the account it is joining: a claimed session for anyone else is refused (`wrong_account`) before
// the transfer is opened, so a code approved from another account never makes this phone that account's.
//
// Showing its code, a signed-in phone asks the account's listed devices to look (the join notice, join-notice.ts), once for the core's life:
// a new code each minute and a retry ask nothing more. The ask names no pairing; it only tells the other devices someone is waiting.
//
// What the person sees comes from `getSnapshot()`; the hooks in use-pairing.ts hand it to the screens. The ticket that ties this phone's
// requests to its pairing lives in this object alone, and is wiped once claimed or when the pairing ends.

import type { Pairing } from "@sylo/crypto";
import { PAIRING_APPROVAL_MS, PAIRING_CODE_MS, PAIRING_EXP_MAX_MS } from "@sylo/protocol/api/pairing";
import { readCode, writeCode, writeLink } from "@sylo/protocol/pairing-code";
import type { JoiningDevice } from "../device/app-device.ts";
import { appLog } from "../diagnostics/app-log.ts";
import { randomBytes } from "../platform/random.ts";
import { type ClaimedSession, type FoundPairing, type JoinerBackend, LINE_MISSING } from "./backend.ts";
import type { JoinerDevice } from "./devices.ts";
import {
  type Change,
  Ended,
  type JoinerClock,
  type JoinerWait,
  limitedFor,
  outwaiting,
  POLL_MS,
  patched,
  Stopped,
  sleep,
  untilAnswered,
  untilApproved,
} from "./flow.ts";
import type { AskAnswer } from "./join-notice.ts";
import { ended, type PairingEnd, typedLine } from "./words.ts";

/**
 * idle: nothing started · starting: making a pairing to show · showing: its code on screen, until the other phone types it · typing: waiting
 * for the person to type the other phone's code · finding: the typed code looked up and answered · waiting: the offer sent, the person to
 * approve on the other phone · joining: approved, this phone keeping its device and signing in · joined · ended (`ended` says why).
 */
export type JoinStep = "idle" | "starting" | "showing" | "typing" | "finding" | "waiting" | "joining" | "joined" | "ended";

export interface JoinSnapshot {
  readonly step: JoinStep;
  /** Whether this phone shows its code or types the other's. */
  readonly role?: "show" | "type";
  /** The code shown, `K7MPQ-9WX4J`, while showing. */
  readonly code?: string;
  /** The pairing link a QR holds, where this build has a link host. */
  readonly link?: string;
  /** When the code shown stops working; a new one replaces it then. */
  readonly expires?: number;
  /** What the person typed, as typed. */
  readonly typed: string;
  /** Why the typed code doesn't read, once they said they're done or typed 10 symbols. */
  readonly typedProblem?: string;
  readonly ended?: PairingEnd;
  /**
   * Whether the account's other devices were asked to look, once the code first showed: `sent` when a push service took a notice for at
   * least one of them, `none` when none could be told (no push token, a limit, no network, or no session to ask with).
   */
  readonly asked?: "sent" | "none";
}

export interface JoinCoreInput {
  /** This phone's part, made once for the core's life; undefined where the crypto core can't run. */
  readonly device: () => Promise<JoinerDevice | undefined>;
  readonly backend: JoinerBackend;
  /** What this phone says it is: its model and system, from the platform. */
  readonly label: () => string;
  /** What it registers as. */
  readonly platform: () => string;
  /** Keeps the joined device as this phone's from now on. */
  readonly keep: (joining: JoiningDevice) => Promise<void>;
  /** Signs in with the claimed session, once the device is kept. */
  readonly signIn: (session: ClaimedSession) => void;
  /** The user this phone signed in as, read at the claim; none where it joins before signing in, which takes the account the pairing gives. */
  readonly signedInAs?: () => string | undefined;
  /** The build's link host, for the QR's link, read as each code is shown; none shows the code alone. */
  readonly linkHost?: () => string | undefined;
  /** Asks the account's listed devices to look (join-notice.ts); undefined where this phone has no session to ask with. */
  readonly ask?: () => Promise<AskAnswer> | undefined;
  readonly now?: () => number;
  readonly wait?: (ms: number) => Promise<void>;
  readonly random?: (length: number) => Uint8Array;
}

const TICKET_BYTES = 32;
/** How long the transfer's head may take to show in the chain the backend serves, once the claim gave the transfer. */
const HEAD_WAIT_MS = 15_000;

const IDLE: JoinSnapshot = Object.freeze({ step: "idle", typed: "" });

/** The pairing in hand: its handshake in the core, its id, and the ticket this phone's requests carry. */
interface Held {
  readonly pairing: Pairing;
  readonly id: Uint8Array;
  readonly ticket: Uint8Array;
}

export class JoinCore {
  readonly #input: JoinCoreInput;
  readonly #now: () => number;
  readonly #wait: (ms: number) => Promise<void>;
  readonly #random: (length: number) => Uint8Array;
  readonly #listeners = new Set<() => void>();
  #snapshot: JoinSnapshot = IDLE;
  #device: Promise<JoinerDevice | undefined> | undefined;
  /** Each start takes the next number; a run that isn't the latest stops at its next step. */
  #run = 0;
  #held: Held | undefined;
  /** Whether this core asked the other devices already: once for its life. */
  #asked: boolean = false;

  constructor(input: JoinCoreInput) {
    this.#input = input;
    this.#now = input.now ?? Date.now;
    this.#wait = input.wait ?? sleep;
    this.#random = input.random ?? randomBytes;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): JoinSnapshot => this.#snapshot;

  /** Shows this phone's code for the other phone to type, a new one each time the last stops working. */
  show(): void {
    const run = this.#restart({ step: "starting", role: "show", typed: "" });
    void this.#guard(run, () => this.#show(run));
  }

  /** Waits for the person to type the other phone's code. */
  type(): void {
    this.#restart({ step: "typing", role: "type", typed: "" });
  }

  /** What the person typed so far: read once 10 symbols are in, so a code typed halfway isn't called wrong. */
  setTyped(text: string): void {
    if (this.#snapshot.step !== "typing") {
      return;
    }
    const isWhole = text.replaceAll(/[\s-]/g, "").length >= 10;
    const read = isWhole ? readCode(text) : undefined;
    this.#set({ typed: text, ...(read !== undefined && !read.ok ? { typedProblem: typedLine(read.code) } : { typedProblem: undefined }) });
  }

  /** The person is done typing: the code is read, then found and answered. */
  submit(): void {
    if (this.#snapshot.step !== "typing") {
      return;
    }
    const read = readCode(this.#snapshot.typed);
    if (!read.ok) {
      this.#set({ typedProblem: typedLine(read.code) });
      return;
    }
    const run = this.#restart({ step: "finding", role: "type", typed: this.#snapshot.typed });
    void this.#guard(run, () => this.#typed(run, read.lookup, read.secret));
  }

  /** Starts again in the same role, after a pairing ended. */
  retry(): void {
    if (this.#snapshot.role === "type") {
      this.type();
    } else {
      this.show();
    }
  }

  /** The screen left: whatever is under way stops, and the core's pairings and unkept keys are dropped. */
  dispose(): void {
    this.#run += 1;
    this.#forget();
    this.#listeners.clear();
    const device = this.#device;
    this.#device = undefined;
    void device?.then((each) => each?.drop());
  }

  async #show(run: number): Promise<void> {
    const device = await this.#joiner(run);
    for (;;) {
      const shown = await this.#showCode(run, device);
      const answered = await untilAnswered(this.#polling(run, shown.held), shown.exp);
      if (answered === "renew") {
        continue;
      }
      if (answered.state !== "answered" || answered.share === undefined) {
        throw new Ended(answered.state === "declined" ? "declined" : "unexpected");
      }
      const finished = shown.held.pairing.finish({ peer: answered.share, now: this.#now() });
      if (!finished.ok) {
        throw new Ended(finished.code);
      }
      return this.#offer(run, device, shown.held, undefined);
    }
  }

  /**
   * A new pairing made, posted and its code shown, until `exp`. While the backend asks this address to wait, no code shows, and once the
   * wait is out a new pairing is made, its `exp` from then.
   */
  async #showCode(run: number, device: JoinerDevice): Promise<{ readonly held: Held; readonly exp: number }> {
    for (;;) {
      const exp = this.#now() + PAIRING_CODE_MS;
      const made = device.create(exp);
      const held: Held = { pairing: made.pairing, id: made.id, ticket: this.#random(TICKET_BYTES) };
      this.#hold(held);
      const posted = await this.#input.backend.post({ id: made.id, kind: "device", exp, share: made.share, ticket: held.ticket });
      this.#live(run);
      const limited = limitedFor(posted);
      if (limited !== undefined) {
        this.#set({ step: "starting", code: undefined, link: undefined, expires: undefined });
        await this.#wait(limited);
        this.#live(run);
        continue;
      }
      if (!posted.ok) {
        throw new Ended(posted.code);
      }
      const written = writeCode(posted.value.lookup, made.secret);
      if (!written.ok) {
        throw new Ended("unexpected");
      }
      const host = this.#input.linkHost?.();
      const link = host === undefined ? undefined : writeLink("pairing", host, written.code);
      this.#set({ step: "showing", code: written.display, expires: exp, link: link?.ok === true ? link.url : undefined });
      this.#askOnce();
      return { held, exp };
    }
  }

  /** The first code is up: the other devices are asked to look, once, and what came of it is kept for the page. */
  #askOnce(): void {
    if (this.#asked) {
      return;
    }
    this.#asked = true;
    const asking = this.#input.ask?.();
    if (asking === undefined) {
      this.#set({ asked: "none" });
      return;
    }
    // A retry while it is under way keeps what it says (#restart carries it), so the answer lands whatever run is current then.
    void asking.then(
      (answer) => this.#set({ asked: answer.ok && answer.sent > 0 ? "sent" : "none" }),
      () => this.#set({ asked: "none" }),
    );
  }

  async #typed(run: number, lookup: string, secret: string): Promise<void> {
    // A code works for 90 seconds at most (rule 129): a lookup waits out a limit no longer than that.
    const found = await outwaiting(this.#clock(run), this.#now() + PAIRING_EXP_MAX_MS, () => this.#input.backend.find(lookup));
    if (!found.ok) {
      return this.#end(run, found.code === "pairing_not_found" ? "not_found" : found.code);
    }
    if (found.value.kind !== "device") {
      return this.#end(run, "wrong_kind");
    }
    const device = await this.#joiner(run);
    const joined = joinedOrRefused(device, found.value, secret);
    if (typeof joined === "string") {
      return this.#end(run, joined);
    }
    const held: Held = { pairing: joined.pairing, id: found.value.id, ticket: this.#random(TICKET_BYTES) };
    this.#hold(held);
    const finished = held.pairing.finish({ peer: found.value.share, now: this.#now() });
    if (!finished.ok) {
      return this.#end(run, finished.code);
    }
    return this.#offer(run, device, held, joined.share);
  }

  /** The offer and the place, sent; then the wait for the person on the other phone, and the claim. `share` is this side's, as the responder. */
  async #offer(run: number, device: JoinerDevice, held: Held, share: Uint8Array | undefined): Promise<void> {
    this.#set({ step: "waiting", code: undefined, link: undefined, expires: undefined });
    const offered = await device.offer(held.pairing, this.#input.label());
    this.#live(run);
    if (!offered.ok) {
      return this.#end(run, offered.code);
    }
    const entry = offered.entry.id;
    if (!(entry instanceof Uint8Array)) {
      return this.#end(run, "invalid_object");
    }
    // Each try asks for a place token just before it offers (rule 141), so none goes stale while a limit is waited out.
    const sent = await outwaiting(this.#clock(run), this.#now() + PAIRING_APPROVAL_MS, async () => {
      const place = await this.#input.backend.place();
      this.#live(run);
      return place.ok
        ? this.#input.backend.offer(held.id, { ticket: held.ticket, offer: offered.box, place: place.value, ...(share === undefined ? {} : { share }) })
        : place;
    });
    if (!sent.ok) {
      return this.#end(run, sent.code);
    }
    const claimed = await untilApproved(this.#polling(run, held), this.#now() + PAIRING_APPROVAL_MS);
    if (claimed.state === "declined") {
      return this.#end(run, "declined");
    }
    if (claimed.transfer === undefined || claimed.session === undefined) {
      return this.#end(run, "unexpected");
    }
    held.ticket.fill(0);
    // Approved from a device on another account: its transfer stays unopened and its session unused, so nothing of that account is kept here.
    const expected = this.#input.signedInAs?.();
    if (expected !== undefined && claimed.session.user !== expected) {
      return this.#end(run, "wrong_account");
    }
    return this.#claim(run, device, held, { transfer: claimed.transfer, session: claimed.session, entry });
  }

  /**
   * The claim: the account's chain read with the new session, the transfer opened against it, the transfer's head stored (rule 133), and
   * this phone's device bound to that head only as the backend serves it. Then kept, registered, signed in. A head already in the chain, as
   * an approving phone of an earlier version stored it, is bound as served.
   */
  async #claim(
    run: number,
    device: JoinerDevice,
    held: Held,
    claim: { readonly transfer: Uint8Array; readonly session: ClaimedSession; readonly entry: Uint8Array },
  ): Promise<void> {
    this.#set({ step: "joining" });
    const { backend } = this.#input;
    const token = claim.session.backendToken;
    const chain = await backend.chain(token);
    this.#live(run);
    if (!chain.ok) {
      return this.#end(run, chain.code);
    }
    const at = chain.value.findIndex((each) => device.lists(each, claim.entry));
    const before = at < 0 ? chain.value : chain.value.slice(0, at);
    const opened = device.open(held.pairing, claim.transfer, before);
    if (!opened.ok) {
      return this.#end(run, opened.code);
    }
    if (at < 0) {
      const stored = await backend.postHead(token, opened.head);
      this.#live(run);
      // `line_missing`: the head changes the trusted set of an account that has a line, so the backend takes it only with its line
      // statement, which the phone that approved it sends (crypto objects spec, rule 357). The head is waited for below, as served.
      if (!stored.ok && stored.code !== LINE_MISSING) {
        opened.drop();
        return this.#end(run, stored.code);
      }
    }
    const head = at < 0 ? await this.#headOf(run, token, opened.summary.seq) : chain.value[at];
    const bound = head === undefined ? undefined : opened.bind(head);
    if (bound === undefined || !bound.ok) {
      opened.drop();
      return this.#end(run, bound === undefined ? "head_missing" : bound.code);
    }
    const { joining } = bound;
    try {
      await this.#input.keep(joining);
    } catch {
      joining.drop();
      return this.#end(run, "keep");
    }
    // On the account whatever its registration, which says only what platform it runs on, as a device joined with the words is.
    await backend
      .register(token, joining.id, this.#input.platform(), (request) => joining.requestProof({ ...request, account: joining.account() }), joining.coreVersion)
      .catch(() => undefined);
    this.#held = undefined;
    appLog.record("pairing.done", { side: "joiner", role: this.#snapshot.role });
    this.#set({ step: "joined" });
    this.#input.signIn(claim.session);
  }

  /** The head at `seq` once the backend serves it, waited for a short while; undefined if it never comes. */
  async #headOf(run: number, token: string, seq: number): Promise<Uint8Array | undefined> {
    const until = this.#now() + HEAD_WAIT_MS;
    while (this.#now() < until) {
      await this.#wait(POLL_MS);
      this.#live(run);
      const chain = await this.#input.backend.chain(token);
      this.#live(run);
      if (chain.ok && chain.value.length > seq) {
        return chain.value[seq];
      }
    }
    return undefined;
  }

  /** This run's clock: a wait on it stops at its next step once another start replaced the run. */
  #clock(run: number): JoinerClock {
    return { now: this.#now, wait: this.#wait, live: () => this.#live(run) };
  }

  /** This run's polls of the pairing in hand. */
  #polling(run: number, held: Held): JoinerWait {
    return { ...this.#clock(run), poll: () => this.#input.backend.poll(held.id, held.ticket) };
  }

  async #joiner(run: number): Promise<JoinerDevice> {
    this.#device ??= this.#input.device();
    const device = await this.#device;
    this.#live(run);
    if (device === undefined) {
      throw new Ended("no_device");
    }
    return device;
  }

  /** Runs one pairing, ending it with the code of whatever stopped it; a run another start replaced just stops. */
  async #guard(run: number, body: () => Promise<void>): Promise<void> {
    try {
      await body();
    } catch (error) {
      if (!(error instanceof Stopped)) {
        this.#end(run, error instanceof Ended ? error.code : "unexpected");
      }
    }
  }

  #hold(held: Held): void {
    this.#forget();
    this.#held = held;
  }

  /** Drops the pairing in hand and wipes its ticket. */
  #forget(): void {
    const held = this.#held;
    this.#held = undefined;
    if (held !== undefined) {
      held.ticket.fill(0);
      held.pairing.drop();
    }
  }

  #restart(snapshot: JoinSnapshot): number {
    this.#run += 1;
    this.#forget();
    const { asked } = this.#snapshot;
    this.#snapshot = asked === undefined ? snapshot : { ...snapshot, asked };
    this.#tell();
    return this.#run;
  }

  #live(run: number): void {
    if (run !== this.#run) {
      throw new Stopped();
    }
  }

  #end(run: number, code: string): void {
    if (run !== this.#run) {
      return;
    }
    this.#forget();
    appLog.record("pairing.ended", { side: "joiner", role: this.#snapshot.role, outcome: code.startsWith("keys:") ? "keys" : code });
    this.#set({ step: "ended", code: undefined, link: undefined, expires: undefined, ended: ended(code, "joiner") });
  }

  #set(change: Change<JoinSnapshot>): void {
    this.#snapshot = patched(this.#snapshot, change);
    this.#tell();
  }

  #tell(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

/** This side of a pairing the typed code found, or the code of why the core took no part in it (a secret it refuses, say). */
function joinedOrRefused(device: JoinerDevice, found: FoundPairing, secret: string): { readonly pairing: Pairing; readonly share: Uint8Array } | string {
  try {
    return device.join({ kind: found.kind, initiator: found.initiator, exp: found.exp, pairing: found.id, secret });
  } catch {
    return "invalid_share";
  }
}
