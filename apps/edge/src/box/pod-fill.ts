// The pod answers a sign-in request from the copies of "On its own" logins it keeps (client protocol rule 1093; crypto objects spec, rules 299 to 301). The one boundary: the
// sign-in handler calls `PodFill.answer` for a request that opens for a password, in the lab mode only, and gets back the sealed fill for the box or nothing. Nothing here opens a
// copy: the core does, inside `SyloKeys.sealPodFill`, and returns only the seal, so a password is never in this file, a log line, a frame or a result.
//
// The pod answers only when all of these hold: the mode keeps pod copies (`on`, lab on a deployment that honours modes); it holds `logins` for the run (`SyloKeys.sealPodFill`
// refuses otherwise, and a task's release serves its own task alone); no full device answered within `POD_WAIT_MS`, or none is connected; a copy is filed under the request
// origin's registrable domain, and the page is of the frame's login site (`sameSite`, as the core's rule 301 step 5 asks); and the run is inside its caps. The pick is the login
// this run already filled at this origin, else the newest version, ties by item id; when the core refuses that newest one (a copy kept for another port of the site, or for another
// page of it, is `wrong_origin` here: the core seals only a copy's own origins and their `www.` twins, change `allow-origin-site-once`), the next filed under the domain is tried, at most `POD_TRIES` in all, each
// refusal logged by the core's code. A run that already filled at this origin never moves on to another account. A field that takes a new password (`offer.new`) at a site with no copy
// filed is the one place the pod makes: `make` has the core draw a login and seal it twice, the copy kept (`PodLogins.keepMade`) and the fill for the box, with no wait for a device (none has anything to
// answer for a login that does not exist), whether or not other copies are filed for the site: a new password never receives a saved one. The form's confirm field is then an ordinary fill of
// the login this run made, the only copy a new field is ever filled from. A run makes one login for a site, three in all, and the account twenty a day. A request it cannot answer stays open for a device, as it is without a pod. The first answer wins (rule 742): a device that answered first leaves the request not `open`, and the pod
// stands down.
import type { Result } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { BoxFillOffer } from "@sylo/protocol/box/ops";
import type { Log } from "../log.ts";
import type { PodLogins, StoredPodLogin } from "../pod-logins.ts";
import type { Holder } from "../sylo-keys.ts";

/** How long a full device that is connected is given to answer a request before the pod does (provisional, client protocol rule 1093). */
export const POD_WAIT_MS = 20_000;
/** The most distinct logins the pod fills for one run. */
export const POD_LOGINS_PER_RUN = 10;
/** The most answers the pod gives one run. */
export const POD_ANSWERS_PER_RUN = 30;
/** The most copies the pod tries for one request, the next filed after each the core refuses: a site's few accounts, never a scan of every copy. */
export const POD_TRIES = 5;
/** The most logins the pod makes for one run: one for each site it signs up at. */
export const POD_MAKES_PER_RUN = 3;
/** The most logins the pod makes for one account in a UTC day. */
export const POD_MAKES_PER_DAY = 20;
/** How long a make waits for the `logins` sub-intent a device sent just before its answer, to be taken by the object. */
export const POD_SETTLE_MS = 5000;
/** How long a seal the pod makes lets the filler use it, at most (crypto objects spec, rule 301). */
const SEAL_MS = 10 * 60_000;

/**
 * Waits up to `ms` while `open()` holds, looking each `tick` ms: false the moment it turns false (the request closed, or a device vetoed it), true at `ms` if it never did. So a
 * request a device answers ends the pod's wait then, not at the end of the 20 seconds.
 */
export function waitWhile(ms: number, open: () => boolean, tick = 1000): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const end = Date.now() + ms;
    const look = (): void => {
      if (!open()) {
        resolve(false);
      } else if (Date.now() >= end) {
        resolve(true);
      } else {
        setTimeout(look, Math.min(tick, end - Date.now()));
      }
    };
    look();
  });
}

/** What counting an answer in the account's daily count came to (`SignIns`' `AutoSpend`): counted, or the count that is used up. */
export type PodSpend = "ok" | "task" | "hour" | "day";

/** Why the pod did not answer: a code in the log, never a site, a login or a value. */
export type PodWhy =
  | "field"
  | "device_answered"
  | "no_copy"
  | "capped_logins"
  | "capped_answers"
  | "capped_makes"
  | "make_refused"
  | "day"
  | "no_key"
  | "no_lease"
  | "declined"
  | "unanswered"
  | "vetoed"
  | "refused";

/**
 * What the core gives for a login it made (`SyloKeys.makePodLogin`, with the `logins` epoch the copy is sealed to): the item and numbers, the copy to keep and the fill for the box.
 * No member holds a password or a username: the password is in the two seals alone, and a test fails the day a member that could hold one is added.
 */
export interface PodMade {
  readonly item: string;
  readonly version: 1;
  readonly epoch: number;
  readonly domains: readonly string[];
  readonly copy: Uint8Array;
  readonly sealed: Uint8Array;
}

export interface PodFillParts {
  /** Whether the mode keeps pod copies: lab on a deployment that honours modes, and nowhere else (`offersPodLogins`). Read at each request. */
  on(): boolean;
  readonly logins: Pick<PodLogins, "candidates" | "stored" | "keepMade" | "makesOn" | "countMake">;
  /** The core's seal of a login from its stored copy, or its refusal code (`SyloKeys.sealPodFill`). `as` is the run's holder, so only its own release serves it. */
  seal(
    input: {
      readonly copy: Pick<StoredPodLogin, "item" | "version" | "sealed">;
      readonly key: Uint8Array;
      readonly run: string;
      readonly fill: Uint8Array;
      readonly origin: string;
      readonly top: string;
      readonly expires: number;
    },
    as: Holder,
  ): Result<{ readonly sealed: Uint8Array }>;
  /** The core's making of a login for a sign-up (`SyloKeys.makePodLogin`) or its refusal code; `username` is the account the form was given, when the task named one. */
  make(
    input: {
      readonly key: Uint8Array;
      readonly run: string;
      readonly fill: Uint8Array;
      readonly origin: string;
      readonly top: string;
      readonly expires: number;
      readonly username?: string;
    },
    as: Holder,
  ): Result<PodMade>;
  /** A host's registrable domain (crypto objects spec, rule 180), undefined for none. */
  registrableDomain(host: string): string | undefined;
  /** Whether a frame's origin and its page's are of one login site (rule 181, `SyloKeys.sameLoginSite`): what the core's rule 301 step 5 asks, false when it can't say. */
  sameSite(origin: string, top: string): boolean;
  /** A paired Chrome's signed fill key checked against its hands grant: the key to seal to, in base64url (as `MailLookParts.verifySigned`). */
  verifySigned?(input: { readonly signed: string; readonly grant: string; readonly run: string }): Promise<string | undefined>;
  /** The run's holder of keys (a task's own release, or none). */
  holder(runId: string): Holder;
  /** Whether a full device that can answer is connected now: when none is, the pod need not wait. */
  deviceOnline(): boolean;
  /** Whether the run holds `logins` now (a release naming it for its own task, or the sub-intent): checked before anything is counted, so a run without it burns none of the day. */
  holds(as: Holder): boolean;
  /**
   * The person's confirmation of a make (`vault_make`): `ask` opens, or finds, the durable Vault card for the run and the site and resolves with how it ended, a confirmation that
   * stood once spent. `done` means a device passed its own check, sent its `logins` sub-intent and answered, in that order; `failed` is a card that could not open or was refused.
   */
  readonly grant: {
    ask(input: {
      readonly runId: string;
      readonly site: string;
      readonly username?: string;
    }): Promise<"done" | "declined" | "expired" | "closed" | "failed" | "unconfirmable">;
  };
  /** Counts one answer in the account's day (the same count the by-itself sign-ins share, commands spec rule 72). */
  spend(runId: string): Promise<PodSpend>;
  now(): number;
  /** Waits up to `ms`; a test gives its own clock. Resolves false as soon as `open` turns false (the request closed, or a device vetoed it), else `open()` at the end. */
  wait(ms: number, open: () => boolean): Promise<boolean>;
  readonly log: Log;
}

/** What one request is, as the pod reads it. */
export interface PodAsk {
  readonly runId: string;
  readonly offer: BoxFillOffer;
  readonly expires: number;
  /** The account the task named for a sign-up (`sylo browser fill --account`): the username a made login holds, and nothing for an ordinary fill. */
  readonly account?: string;
  /** Told once when the pod made a login for this request, so the task is told so (never the login itself). */
  made?(): void;
  /** Ends the request with the task told how, where the person's no or no answer to the card of the make ended it: `declined`, or `expired` for none. */
  ended(how: "declined" | "expired"): void;
  /** Whether the request is still `open`: nothing is sealed for one a device answered, or that ended. */
  open(): boolean;
  /** Whether a device vetoed the request (`never_fill` or `vault_unreadable`, `SignIns.hold`): that word is final, so the pod never answers it, whatever the copy says. */
  vetoed(): boolean;
}

interface RunCounts {
  /** The login this run filled at each origin: the next page of the same form uses the same one. */
  readonly byOrigin: Map<string, string>;
  /** The distinct logins this run has filled. */
  readonly logins: Set<string>;
  /** The login this run made for each site (registrable domain). */
  readonly made: Map<string, string>;
  answers: number;
}

export class PodFill {
  readonly #parts: PodFillParts;
  readonly #runs = new Map<string, RunCounts>();

  constructor(parts: PodFillParts) {
    this.#parts = parts;
  }

  /** Whether the mode keeps pod copies and so makes the login of a new password's field: a request for one is the pod's alone (`SignIns`). */
  on(): boolean {
    return this.#parts.on();
  }

  /** The run ended: what the pod kept of it is dropped. */
  forget(runId: string): void {
    this.#runs.delete(runId);
  }

  /**
   * The sealed fill for a request, in base64url, or undefined when the pod does not answer it (the request then stays open for a device). Every refusal is one code in the log.
   * The seal is for the request's own fill and origins, expiring with the request or in 10 minutes.
   */
  async answer(ask: PodAsk): Promise<string | undefined> {
    // Where the mode keeps no pod copies the pod is not there: it answers nothing and writes nothing, so the default mode and production are as they were.
    if (!this.#parts.on()) {
      return undefined;
    }
    const started = this.#parts.now();
    const why = await this.#try(ask);
    if (typeof why !== "string") {
      this.#parts.log("pod.fill", { ok: true, ms: this.#parts.now() - started, answers: why.answers, logins: why.logins });
      return why.sealed;
    }
    this.#parts.log("pod.fill", { ok: false, why, ms: this.#parts.now() - started });
    return undefined;
  }

  async #try(ask: PodAsk): Promise<PodWhy | { readonly sealed: string; readonly answers: number; readonly logins: number }> {
    const { offer, runId } = ask;
    if (offer.field !== "password") {
      return "field";
    }
    // A device that is connected is given its time; the wait ends the moment the request closes or a device vetoes it, and the pod answers for the request that is still open after it
    // and not vetoed, or at once when no device is there to answer. A login the pod makes, and the one this run made at the site, wait for none: no device holds them.
    const live = () => ask.open() && !ask.vetoed();
    const kind = this.#kindOf(offer, runId);
    if (kind === "none" && this.#parts.deviceOnline() && !(await this.#parts.wait(POD_WAIT_MS, live))) {
      return this.#over(ask);
    }
    if (!live()) {
      return this.#over(ask);
    }
    if (typeof kind === "object" && "domain" in kind) {
      return this.#make(ask, kind.domain, live);
    }
    const found = this.#choose(offer, runId, typeof kind === "object" && "mine" in kind ? kind.mine : undefined);
    if (typeof found === "string") {
      return found;
    }
    const { tries, counts } = found;
    // Nothing is counted for a run that does not hold `logins`: the day's count is spent only once the core would take the request and a copy is filed for it.
    if (!this.#parts.holds(this.#parts.holder(runId))) {
      return "no_lease";
    }
    const key = await this.#keyOf(offer, runId);
    if (key === undefined) {
      return "no_key";
    }
    // The checks above took time: a device may have answered, vetoed it, or the request ended.
    if (!live()) {
      return this.#over(ask);
    }
    const fill = decodeBase64url(offer.fill);
    if (fill === undefined) {
      return "refused";
    }
    if ((await this.#parts.spend(runId)) !== "ok") {
      return "day";
    }
    if (!live()) {
      return this.#over(ask);
    }
    return this.#sealFirst(ask, tries, counts, { key, fill }, live);
  }

  /**
   * What a request is of: `{ domain }` when it is for a new password at a site this run made no login for, so the pod makes one, whatever else is filed there; "mine" when this run made
   * the login of its site (the confirm field), an ordinary fill of that login alone, which needs no device; else "none", an ordinary fill. `new` is the box's word from the field's
   * attributes and form, never from a page's words.
   */
  #kindOf(offer: BoxFillOffer, runId: string): { readonly domain: string } | { readonly mine: string } | "none" {
    const domain = this.#domainOf(offer.origin, offer.top);
    if (offer.new !== true || domain === undefined) {
      return "none";
    }
    const mine = this.#countsOf(runId).made.get(domain);
    return mine === undefined ? { domain } : { mine };
  }

  /**
   * Makes a login for a new password's field (rules 1164 and 1165): under the caps, with `logins` held, the core draws it and seals it twice. The copy is kept, marked made, and the
   * fill goes to the box as any fill of a copy does. Counted as an answer, and as one of the run's logins, so every cap that bounds a fill bounds a make.
   */
  async #make(
    ask: PodAsk,
    domain: string,
    live: () => boolean,
  ): Promise<PodWhy | { readonly sealed: string; readonly answers: number; readonly logins: number }> {
    const { offer, runId } = ask;
    const counts = this.#countsOf(runId);
    if (counts.answers >= POD_ANSWERS_PER_RUN) {
      return "capped_answers";
    }
    if (counts.logins.size >= POD_LOGINS_PER_RUN) {
      return "capped_logins";
    }
    if (counts.made.size >= POD_MAKES_PER_RUN || this.#parts.logins.makesOn(this.#dayOf()) >= POD_MAKES_PER_DAY) {
      return "capped_makes";
    }
    const lease = await this.#granted(ask, domain, live);
    if (lease !== "held") {
      return lease;
    }
    const key = await this.#keyOf(offer, runId);
    if (key === undefined) {
      return "no_key";
    }
    if (!live()) {
      return this.#over(ask);
    }
    const fill = decodeBase64url(offer.fill);
    if (fill === undefined) {
      return "refused";
    }
    if ((await this.#parts.spend(runId)) !== "ok") {
      return "day";
    }
    if (!live()) {
      return this.#over(ask);
    }
    // From here to the count nothing waits: a second request for the same site that was behind this one finds the copy filed, or the caps used, and makes none.
    const day = this.#dayOf();
    if (counts.made.has(domain) || counts.made.size >= POD_MAKES_PER_RUN || this.#parts.logins.makesOn(day) >= POD_MAKES_PER_DAY) {
      return "capped_makes";
    }
    const now = this.#parts.now();
    const made = this.#parts.make(
      {
        key,
        run: runId,
        fill,
        origin: offer.origin,
        top: offer.top,
        expires: Math.min(now + SEAL_MS, ask.expires),
        ...(ask.account === undefined ? {} : { username: ask.account }),
      },
      this.#parts.holder(runId),
    );
    if (!made.ok) {
      this.#parts.log("pod.fill", { ok: false, why: "core", code: made.code, made: true });
      return "make_refused";
    }
    const kept = this.#parts.logins.keepMade({ item: made.item, version: made.version, epoch: made.epoch, domains: made.domains, sealed: made.copy });
    if (kept !== "kept") {
      this.#parts.log("pod.fill", { ok: false, why: "make_refused", code: kept, made: true });
      return "make_refused";
    }
    this.#parts.logins.countMake(day);
    counts.made.set(domain, made.item);
    counts.answers += 1;
    counts.logins.add(made.item);
    counts.byOrigin.set(offer.origin, made.item);
    ask.made?.();
    return { sealed: encodeBase64url(made.sealed), answers: counts.answers, logins: counts.logins.size };
  }

  /**
   * The person's confirmation of this make, and `logins` held to make it with. Every make asks once: a durable card on their Vault devices (and a push) for the run and the site,
   * confirmed by the device's own check, which then signs `logins` and answers. The card is the wait, and it ends with the card or the request: `declined` and `expired` end the request
   * with the task told so, never a silent wait. A confirmation that stood from an earlier ask (the object slept) is used here, once.
   */
  async #granted(ask: PodAsk, domain: string, live: () => boolean): Promise<"held" | "declined" | "unanswered" | "no_lease" | "vetoed" | "device_answered"> {
    const as = this.#parts.holder(ask.runId);
    const card: { end?: Awaited<ReturnType<PodFillParts["grant"]["ask"]>> } = {};
    const asked = this.#parts.grant.ask({ runId: ask.runId, site: domain, ...(ask.account === undefined ? {} : { username: ask.account }) }).then((ended) => {
      card.end = ended;
    });
    // The wait is the request's own clock; it stops at once when the card ends, or when the request does.
    await Promise.race([asked, this.#parts.wait(Math.max(0, ask.expires - this.#parts.now()), () => live() && card.end === undefined)]);
    const { end } = card;
    if (end === undefined) {
      return this.#over(ask);
    }
    if (end !== "done") {
      ask.ended(end === "declined" ? "declined" : "expired");
      return end === "declined" ? "declined" : "unanswered";
    }
    // The device sent its `logins` sub-intent before its answer, in order on one socket; the object may still be taking it as the answer arrives, so it is given a moment.
    await this.#parts.wait(POD_SETTLE_MS, () => live() && !this.#parts.holds(as));
    if (!this.#parts.holds(as)) {
      return live() ? "no_lease" : this.#over(ask);
    }
    return live() ? "held" : this.#over(ask);
  }

  #dayOf(): string {
    return new Date(this.#parts.now()).toISOString().slice(0, 10);
  }

  /**
   * The seal of the first of `tries` the core takes, counted for the run; each it refuses is logged by the core's code and the next is tried, while the
   * request still stands. "refused" when the core refused them all.
   */
  #sealFirst(
    ask: PodAsk,
    tries: readonly { readonly chosen: string; readonly copy: StoredPodLogin }[],
    counts: RunCounts,
    to: { readonly key: Uint8Array; readonly fill: Uint8Array },
    live: () => boolean,
  ): PodWhy | { readonly sealed: string; readonly answers: number; readonly logins: number } {
    const { offer, runId } = ask;
    for (const [at, { chosen, copy }] of tries.entries()) {
      if (at > 0 && !live()) {
        return this.#over(ask);
      }
      const now = this.#parts.now();
      const sealed = this.#parts.seal(
        { copy, key: to.key, run: runId, fill: to.fill, origin: offer.origin, top: offer.top, expires: Math.min(now + SEAL_MS, ask.expires) },
        this.#parts.holder(runId),
      );
      if (sealed.ok) {
        counts.answers += 1;
        counts.logins.add(chosen);
        counts.byOrigin.set(offer.origin, chosen);
        return { sealed: encodeBase64url(sealed.sealed), answers: counts.answers, logins: counts.logins.size };
      }
      // The core's code is a fixed word (`wrong_scope`, `wrong_origin`, `never_fill`, ...): the log names it, and which try it was.
      this.#parts.log("pod.fill", { ok: false, why: "core", code: sealed.code, tried: at + 1 });
    }
    return "refused";
  }

  /** Why a request is not the pod's to answer: a device vetoed it (final), else it was answered or ended. */
  #over(ask: PodAsk): "vetoed" | "device_answered" {
    return ask.vetoed() ? "vetoed" : "device_answered";
  }

  /** The logins to try, in order, with their stored copies, or why there is none: no copy filed under the site, or the run's caps. */
  #choose(
    offer: BoxFillOffer,
    runId: string,
    only?: string,
  ): PodWhy | { readonly tries: readonly { readonly chosen: string; readonly copy: StoredPodLogin }[]; readonly counts: RunCounts } {
    const domain = this.#domainOf(offer.origin, offer.top);
    if (domain === undefined) {
      return "no_copy";
    }
    const counts = this.#countsOf(runId);
    // A new field's confirm is filled from the login this run made for the site and from no other.
    const picked = only === undefined ? this.#pick(domain, offer.origin, counts) : [only];
    if (picked === "none") {
      return "no_copy";
    }
    if (picked === "capped") {
      return counts.answers >= POD_ANSWERS_PER_RUN ? "capped_answers" : "capped_logins";
    }
    const tries: { readonly chosen: string; readonly copy: StoredPodLogin }[] = [];
    for (const chosen of picked) {
      const copy = this.#parts.logins.stored(chosen);
      if (copy !== undefined) {
        tries.push({ chosen, copy });
      }
    }
    return tries.length === 0 ? "no_copy" : { tries, counts };
  }

  /**
   * The registrable domain of the request's frame, under which its copies are filed (rule 299), when the page it is on is of the frame's login site (rule 181, as the
   * core's rule 301 step 5 asks): a page on another customer's host of a shared host has none, so no copy is offered to the core only to be refused.
   */
  #domainOf(origin: string, top: string): string | undefined {
    const [frame, page] = [hostOf(origin), hostOf(top)];
    if (frame === undefined || page === undefined || !this.#parts.sameSite(origin, top)) {
      return undefined;
    }
    const domain = this.#parts.registrableDomain(frame);
    return domain !== undefined && domain === this.#parts.registrableDomain(page) ? domain : undefined;
  }

  #countsOf(runId: string): RunCounts {
    let counts = this.#runs.get(runId);
    if (counts === undefined) {
      counts = { byOrigin: new Map(), logins: new Set(), made: new Map(), answers: 0 };
      this.#runs.set(runId, counts);
    }
    return counts;
  }

  /**
   * The logins to try, in order: the one this run filled at this origin if it is still kept, and that one alone (a run never moves on to another account
   * there); else the newest filed under the domain (ties by item id), then the next ones, for when the core refuses one, each within the caps, at most
   * `POD_TRIES`. "capped" when the first is past the caps.
   */
  #pick(domain: string, origin: string, counts: RunCounts): readonly string[] | "none" | "capped" {
    const filed = this.#parts.logins.candidates(domain);
    const first = filed[0];
    if (first === undefined) {
      return "none";
    }
    if (counts.answers >= POD_ANSWERS_PER_RUN) {
      return "capped";
    }
    const within = (item: string): boolean => counts.logins.has(item) || counts.logins.size < POD_LOGINS_PER_RUN;
    const same = counts.byOrigin.get(origin);
    if (same !== undefined && filed.some((each) => each.item === same)) {
      return within(same) ? [same] : "capped";
    }
    if (!within(first.item)) {
      return "capped";
    }
    return filed
      .map((each) => each.item)
      .filter(within)
      .slice(0, POD_TRIES);
  }

  /** The key to seal to: the request's own (the cloud's box), or a paired Chrome's signed key checked with the core (rule 781). */
  async #keyOf(offer: BoxFillOffer, runId: string): Promise<Uint8Array | undefined> {
    if (offer.key !== undefined) {
      return decodeBase64url(offer.key);
    }
    if (offer.signed === undefined || offer.grant === undefined || this.#parts.verifySigned === undefined) {
      return undefined;
    }
    const verified = await this.#parts.verifySigned({ signed: offer.signed, grant: offer.grant, run: runId });
    return verified === undefined ? undefined : decodeBase64url(verified);
  }
}

function hostOf(origin: string): string | undefined {
  try {
    return new URL(origin).hostname;
  } catch {
    return undefined;
  }
}
