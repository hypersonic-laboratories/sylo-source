// The key page's fill engine (client protocol, rule 593): while the page is unlocked it hears the person's sign-in requests on its own edge connection and
// answers the ones the shared rule says to answer with no tap (every login but one the person set to `ask`), sealing the login inside the core. It hands the
// rule each login's `fills` as the vault wrote it and adds no check of its own.
//
// What must never happen, one boundary each:
// - An answer while locked, after the lock, or from a request the engine wasn't handed: `take` is reached only from `connection.ts`'s decoder, the engine acts
//   only while it holds a session (set in `attach`, dropped synchronously in `detach`, before `lock()` returns), and every step that waited is checked again.
// - An answer outside rule 593: the choice is `byItselfChoice` of `@sylo/protocol/client/signin-by-itself`, the only place that decides it.
// - A password in this code: `sealLoginFill` / `sealOtpFill` of the core open the record and seal the fill in one call; this file sees the seal alone.
// - A seal to a key the page did not check: `#place` is the only way to a key, a task's plain key by `checkFillKey` or a paired Chrome's signed key by
//   `verifyHostFillKey` against this page's own chain (rule 592), and it is asked again at every seal; the seal goes to the key the core returned.

import type { BundleChain, Result, SeedFillInput, SyloCrypto, VaultFillInput } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame, SigninAnswerFrame, SigninDeclineFrame, SigninFrame, SigninHoldFrame } from "@sylo/protocol/client/frames";
import { type ByItselfLook, byItselfChoice } from "@sylo/protocol/client/signin-by-itself";
import { toBase64url } from "./bytes.ts";
import type { VaultRecords } from "./records.ts";

/** How long the filler may use a fill (rule 126): the least the core takes an `exp` for. */
export const FILL_MS = 600_000;
/** How long an answer that the person's chat holds the run is believed (DESIGN-3 3.2). */
export const HOLDS_RUN_MS = 600_000;
/** The most requests kept at once: a page is told of the person's open requests, which are few. */
const MOST_REQUESTS = 64;
/** A little over the app's 2 seconds to answer `holds_run`: no answer is "not held". */
const ASK_WAIT_MS = 2_500;

/** What the engine seals with: the web device's handle, and the chain it was opened against. */
export interface FillVault {
  readonly webDevice: {
    sealLoginFill(input: VaultFillInput): Result<{ readonly sealed: Uint8Array }>;
    sealOtpFill(input: SeedFillInput): Result<{ readonly sealed: Uint8Array }>;
  };
  chain(): BundleChain;
}

export interface FillDeps {
  readonly crypto: Pick<SyloCrypto, "checkFillKey" | "loginMatch" | "registrableDomain">;
  /** Asks the app whether the person's chat holds this run (`AppLink.ask`); resolves false for no answer. */
  readonly ask: (run: string) => Promise<boolean>;
  /** Sends a frame on this page's edge connection; false where it isn't open. */
  readonly send: (frame: SigninAnswerFrame | SigninDeclineFrame | SigninHoldFrame) => boolean;
  readonly now: () => number;
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (timer: unknown) => void;
  /** The engine's silence in a code alone: never a request, a record, an origin or a word of one. */
  readonly log?: (code: string) => void;
}

interface Request {
  readonly frame: SigninFrame;
  /** Final: answered, or not to be answered by itself. */
  done: boolean;
  /** The engine's own refusal (a paired Chrome's key, a task the app's chat does not hold): another device's to answer, and nothing to tell of it. */
  mute?: boolean;
  /** The word said of it to its Sylo (`signin_hold`), once. */
  said?: string;
  /** The records are being read again for it, as it arrived after a minute of none. */
  reading: boolean;
  /** The app said the chat does not hold its run. */
  notHeld: boolean;
  /** Answered: nothing more is sent for it. */
  settled?: boolean;
}

/** Where a placed request goes (rule 592): the cloud's browser, or the person's Chrome (by its grant's label, none where the grant has none). */
type Where = { readonly kind: "cloud" } | { readonly kind: "chrome"; readonly label: string | null };

/** A request the page placed: the key every seal for it goes to (the one the core returned, never bytes the request carried), and where it goes. */
interface Placed {
  readonly key: Uint8Array;
  readonly where: Where;
}

interface Session {
  readonly vault: FillVault;
  readonly records: VaultRecords;
}

/** A look that finds nothing and says the site is not to be filled: every refusal of the engine's own is final for the request. */
/** The most tasks whose pins are kept in memory. */
const MOST_RUNS_KEPT = 256;

const REFUSED: ByItselfLook = { neverFilled: true, found: [], domain: undefined, topDomain: undefined };

export class FillEngine {
  readonly #deps: FillDeps;
  #session: Session | undefined;
  readonly #requests = new Map<string, Request>();
  /** The login or seed a run answered with at an origin for a field: later answers there keep to it, and never switch to another account. */
  readonly #pins = new Map<string, string>();
  readonly #holds = new Map<string, number>();
  readonly #asking = new Set<string>();
  /** Runs that carried a signed key (a paired Chrome's): this device never goes back to a plain key for one (rule 782). */
  readonly #computerRuns = new Set<string>();

  constructor(deps: FillDeps) {
    this.#deps = deps;
  }

  /** Whether the engine holds an unlocked vault. */
  get attached(): boolean {
    return this.#session !== undefined;
  }

  /** The vault unlocked: from now on requests may be answered. The records are read first; nothing is answered before they are. */
  attach(vault: FillVault, records: VaultRecords): void {
    const session: Session = { vault, records };
    this.#session = session;
    void records.load().then(() => this.#reconsider(session));
  }

  /** The lock: everything held for the vault goes, synchronously. Requests heard are forgotten; the connection's next sync tells them again. */
  detach(): void {
    this.#session = undefined;
    this.#requests.clear();
    this.#holds.clear();
    this.#asking.clear();
  }

  /** A frame of this page's own edge connection; the only way a request reaches the engine. */
  take(frame: ServerFrame): void {
    if (frame.type === "signin") {
      this.#heard(frame);
    }
  }

  #heard(frame: SigninFrame): void {
    const session = this.#session;
    if (frame.signed !== undefined) {
      this.#computerRuns.add(frame.runId);
    }
    if (session === undefined) {
      return;
    }
    const known = this.#requests.get(frame.requestId);
    if (frame.state !== "open") {
      // taken, failed, or ended: this page's chance to answer is over, and it is not asked again if the server says it again
      this.#requests.set(frame.requestId, { frame, done: true, settled: true, reading: false, notHeld: false });
      return;
    }
    if (known !== undefined) {
      return;
    }
    if (this.#requests.size >= MOST_REQUESTS) {
      this.#forgetDone();
    }
    const request: Request = { frame, done: false, reading: session.records.stale(), notHeld: false };
    this.#requests.set(frame.requestId, request);
    if (request.reading) {
      // the records are older than a minute (or never read): read them again before this request is judged, and judge it on what that read found
      void session.records.load().then((read) => {
        request.reading = false;
        if (!read) {
          request.done = true;
        }
        this.#consider(session, request);
      });
      return;
    }
    this.#consider(session, request);
  }

  #forgetDone(): void {
    for (const [id, request] of this.#requests) {
      if (request.done) {
        this.#requests.delete(id);
      }
    }
  }

  #reconsider(session: Session | undefined): void {
    if (session === undefined || this.#session !== session) {
      return;
    }
    for (const request of [...this.#requests.values()]) {
      this.#consider(session, request);
    }
  }

  #consider(session: Session, request: Request): void {
    if (this.#session !== session || request.done || request.reading || request.settled === true) {
      return;
    }
    const { frame } = request;
    const now = this.#deps.now();
    const choice = byItselfChoice({
      request: { link: frame.link, state: frame.state, expires: frame.expires, runId: frame.runId, origin: frame.origin, field: frame.field },
      now,
      look: () => this.#look(session, request),
    });
    if (typeof choice !== "string") {
      // A no that needs the person says why, once, as the app's devices do (capability `signin_hold`); a refusal of the engine's own says nothing.
      if (choice.why !== undefined && request.mute !== true) {
        this.#say(request, { type: "signin_hold", requestId: frame.requestId, state: "needs_you", why: choice.why });
      }
      request.done = choice.final && (choice.why === undefined || request.mute === true || request.said !== undefined);
      return;
    }
    request.done = true;
    request.settled = true;
    this.#say(request, { type: "signin_hold", requestId: frame.requestId, state: "answering" });
    this.#answer(session, request, choice, now);
  }

  #refused(request: Request): ByItselfLook {
    request.mute = true;
    return REFUSED;
  }

  #say(request: Request, hold: SigninHoldFrame): void {
    const key = hold.state === "answering" ? "answering" : `needs_you:${hold.why}`;
    if (request.said !== key && this.#deps.send(hold)) {
      request.said = key;
    }
  }

  /**
   * Where a request goes, from this page's own check (rule 592), or none: a plain key is a task's own by `checkFillKey` (and only in a task that never carried a
   * signed one: a plain key after a signed one is a downgrade, rule 782); a signed key is a paired Chrome's only when `verifyHostFillKey` accepts it against this
   * page's own chain, clock and cancel records, which are none (a web device signs no cancel, so its list is empty; rule 916), and then every seal goes to the key
   * the core returned. A key and a signed key together, neither, or a failed check place nothing.
   */
  #place(session: Session, frame: SigninFrame): Placed | undefined {
    if (frame.link === true) {
      return undefined;
    }
    return frame.signed === undefined ? this.#placePlain(frame) : this.#placeSigned(session, frame, frame.signed);
  }

  /** A paired Chrome's signed key, verified against this page's own chain, clock and (empty) cancel records. */
  #placeSigned(session: Session, frame: SigninFrame, signedText: string): Placed | undefined {
    const signed = decodeBase64url(signedText);
    const grant = decodeBase64url(frame.grant ?? "");
    if (frame.key !== undefined || signed === undefined || grant === undefined) {
      return undefined;
    }
    let verified: ReturnType<BundleChain["verifyHostFillKey"]>;
    try {
      verified = session.vault.chain().verifyHostFillKey({ intent: grant, signed, run: frame.runId, now: this.#deps.now(), cancelled: [] });
    } catch {
      this.#deps.log?.("host_key_threw");
      return undefined;
    }
    return verified.ok && verified.run === frame.runId ? { key: verified.key, where: { kind: "chrome", label: verified.grant.label } } : undefined;
  }

  /** The cloud's browser's plain key, a task's own by `checkFillKey`, in a task that never carried a signed one. */
  #placePlain(frame: SigninFrame): Placed | undefined {
    if (frame.grant !== undefined || this.#computerRuns.has(frame.runId)) {
      return undefined;
    }
    const key = decodeBase64url(frame.key ?? "");
    const checked = key === undefined ? undefined : this.#deps.crypto.checkFillKey({ key, run: frame.runId });
    return key !== undefined && checked?.ok === true && checked.run === frame.runId ? { key, where: { kind: "cloud" } } : undefined;
  }

  /** The device's part of rule 593, in its order: the request's key is one for its task, the person's chat holds the run, then what the vault reads. */
  #look(session: Session, request: Request): "wait" | ByItselfLook {
    const { frame } = request;
    if (this.#place(session, frame) === undefined || frame.fill === undefined || decodeBase64url(frame.fill) === undefined) {
      return this.#refused(request);
    }
    const held = this.#holdsRun(request);
    if (held === "wait") {
      return "wait";
    }
    if (!held) {
      return this.#refused(request);
    }
    const { crypto } = this.#deps;
    const looked = session.records.look(
      { field: frame.field === "code" ? "code" : "password", origin: frame.origin, top: frame.top },
      {
        match: (row, origin) => {
          const found = crypto.loginMatch({ origins: row.origins, allow: row.allow ?? null, origin });
          if (found.ok) {
            return found.match;
          }
          return row.origins.includes(origin) ? "exact" : "none";
        },
        domainOf: (origin) => {
          const found = crypto.registrableDomain(hostOf(origin));
          return found.ok ? found.domain : undefined;
        },
        hints: { pinned: this.#pins.get(pinKey(frame)) },
      },
    );
    if (looked === "wait" || frame.field !== "username") {
      return looked;
    }
    // A step that asks for the email or username alone is answered by a login that holds a username, a password or not (an email-code or a social login).
    return { ...looked, found: looked.found.map((each) => ({ ...each, hasUsername: holdsUsername(session.records.shownOf(each.id)) })) };
  }

  /** Whether the app's chat holds the run: believed for 10 minutes once said yes; asked again for a new request after a no; a no ends the request asked. */
  #holdsRun(request: Request): boolean | "wait" {
    const run = request.frame.runId;
    const said = this.#holds.get(run);
    if (said !== undefined && this.#deps.now() - said < HOLDS_RUN_MS) {
      return true;
    }
    if (request.notHeld) {
      return false;
    }
    if (!this.#asking.has(run)) {
      this.#asking.add(run);
      void this.#asked(run);
    }
    return "wait";
  }

  async #asked(run: string): Promise<void> {
    const session = this.#session;
    let timer: unknown;
    const silent = new Promise<false>((resolve) => {
      timer = this.#deps.setTimeout(() => resolve(false), ASK_WAIT_MS);
    });
    const held = await Promise.race([this.#deps.ask(run).catch(() => false), silent]);
    this.#deps.clearTimeout(timer);
    if (this.#session === undefined || this.#session !== session) {
      return;
    }
    this.#asking.delete(run);
    if (held) {
      this.#holds.set(run, this.#deps.now());
    } else {
      this.#holds.delete(run);
      for (const request of this.#requests.values()) {
        if (request.frame.runId === run && !request.done) {
          request.notHeld = true;
        }
      }
    }
    this.#reconsider(session);
  }

  /** The seal, then the answer: the seal is made at once (one call to the core) and the answer goes on the connection. */
  #answer(session: Session, request: Request, id: string, now: number): void {
    const { frame } = request;
    // the key is checked again at this seal, and the seal goes to the one the check returned
    const sealed = this.#seal(session, frame, id, now);
    if (sealed === undefined) {
      return;
    }
    this.#pins.set(pinKey(frame), id);
    // a page open for days sees many tasks: the oldest let go of
    while (this.#pins.size > MOST_RUNS_KEPT) {
      this.#pins.delete(this.#pins.keys().next().value as string);
    }
    if (!this.#deps.send({ type: "signin_answer", requestId: frame.requestId, sealed: toBase64url(sealed) })) {
      this.#deps.log?.("answer_not_sent");
    }
  }

  /** The login or seed `id` sealed to the request's fill, for its key as `#place` finds it now; the seal alone, or none (and a code to the log). */
  #seal(session: Session, frame: SigninFrame, id: string, now: number): Uint8Array | undefined {
    const record = session.records.envelopeOf(id);
    const placed = this.#place(session, frame);
    const fill = decodeBase64url(frame.fill ?? "");
    if (record === undefined || placed === undefined || fill === undefined) {
      return undefined;
    }
    const base = {
      chain: session.vault.chain(),
      id,
      version: record.version,
      seen: session.records.seenOf(id),
      envelope: record.envelope,
      key: placed.key,
      run: frame.runId,
      fill,
      field: frame.field === "code" ? ("code" as const) : ("password" as const),
      origin: frame.origin,
      top: frame.top,
      now,
    };
    let sealed: Result<{ readonly sealed: Uint8Array }>;
    try {
      sealed = frame.field === "code" ? session.vault.webDevice.sealOtpFill(base) : session.vault.webDevice.sealLoginFill({ ...base, exp: now + FILL_MS });
    } catch {
      this.#deps.log?.("seal_threw");
      return undefined;
    }
    if (!sealed.ok) {
      this.#deps.log?.(`seal_refused:${sealed.code}`);
      return undefined;
    }
    return sealed.sealed;
  }
}

/** Whether a login, as the vault shows it, holds a username to seal. */
function holdsUsername(shown: { readonly username: string | null } | undefined): boolean {
  return shown !== undefined && shown.username !== null && shown.username !== "";
}

/**
 * What a pin is kept under: the task, the request's origin and its field, as the app keeps it (`signin-core.ts`). An identifier step (`username`) and the
 * password step of the same site share one pin, so the password step after a username answer is answered with the same login or not at all, never another account.
 */
function pinKey({ runId, origin, field }: SigninFrame): string {
  return `${runId} ${origin} ${field === "username" ? "password" : field}`;
}

function hostOf(origin: string): string {
  const host = origin.slice("https://".length);
  const colon = host.indexOf(":");
  return colon === -1 ? host : host.slice(0, colon);
}
