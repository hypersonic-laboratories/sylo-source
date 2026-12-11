// Paying with a card from the person's store at a checkout (the browser-box spec, rules 92 to 102 and 111 to 118): the own ops `pay_offer`,
// `pay_start`, `pay_part`, `pay_fulfill`, `pay_end`, `pay_again`, `checkout_read` and `checkout_submit`, over a driver of Chrome. One file serves
// both browsers that carry them out: the cloud box's runtime (a Chrome of its own, in a container) and the extension's (the person's own Chrome,
// in tabs of Sylo's). What differs between them is passed in: how to reach the driver, whether the person's hands are on the page, the clock and
// the random bytes, and, for the extension, the check of the phone's approval that every `pay_start` passes before anything is typed or pressed.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CHECKOUT_MINOR, MAX_PAY_BYTES, PAY_MINOR, PAY_PART_BYTES, TOKEN_PAY_MINOR } from "@sylo/protocol/box/ops";
import { type Recogniser, recogniserForFrame, recognisers } from "@sylo/protocol/box/recognisers";
import type { BrowserDriver, CheckoutPlace, PayPlace } from "./browser.ts";
import { failed, type RunningCall, refused } from "./calls.ts";
import { AGAIN_MS, heldText, type PaymentAnswer, type PaymentHold } from "./hold.ts";

/** The ops of a payment and of a checkout. */
export const PAY_OPS: readonly string[] = ["pay_offer", "pay_start", "pay_part", "pay_fulfill", "pay_end", "pay_again", "checkout_read", "checkout_submit"];

/** A checkout's id and a payment's id: 16 random bytes each (rules 94 and 112). */
const ID_BYTES = 16;
/** How long a pending payment lasts after its offer (rule 94; provisional). */
export const PENDING_PAY_MS = 20 * 60_000;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const HEADER_VALUE = /^[\x20-\x7e]{0,1024}$/;

/** A pending payment (rule 94), and once `pay_start` held its request, the hold, the request's text, and the answer's parts as they come. */
export interface PendingPay {
  readonly id: string;
  readonly run: string;
  readonly recogniser: Recogniser;
  readonly place: PayPlace;
  readonly offeredAt: number;
  started: boolean;
  /** Whether `pay_again` asked for the processor's second request already: once a payment (rule 143). */
  again?: boolean;
  hold?: PaymentHold;
  held?: Uint8Array | undefined;
  answer?: { readonly parts: number; readonly size: number; readonly chunks: Uint8Array[] } | undefined;
}

/** What a browser gives its payments. */
export interface PayOpsOptions {
  /** The driver over the browser's Chrome, started or attached on first use. */
  readonly driver: () => Promise<BrowserDriver>;
  /** Whether the person's hands are on the tab `target` names (rule 51): while they are, no `pay_start` types or presses and no `checkout_submit` presses. */
  readonly personHas: (where: { readonly target?: string | undefined }) => Promise<boolean>;
  /** The recognisers this build knows (rule 92); a test may give its own. */
  readonly recognisers?: readonly Recogniser[];
  readonly now?: () => number;
  readonly random?: (count: number) => Uint8Array;
  /**
   * Run by `pay_start` before the extension types or presses anything, with the checkout the run read: a refusal it throws stops the payment there. The
   * cloud box has none (it is Sylo's own and the cloud's check of the approval is the edge's); the person's own Chrome checks the phone's approval itself.
   */
  readonly approve?: (call: RunningCall, context: { readonly pay: PendingPay; readonly read: CheckoutPlace | undefined }) => Promise<void>;
  /**
   * Whether the processor's answer may carry only the headers the recogniser lets one carry back, and no redirect: a browser of the person's has a profile
   * that a `Set-Cookie` of an answer would land in. The box's profile is its own.
   */
  readonly strictAnswer?: boolean;
}

export class PayOps {
  readonly #driver: () => Promise<BrowserDriver>;
  readonly #personHas: PayOpsOptions["personHas"];
  readonly #recognisers: readonly Recogniser[];
  readonly #now: () => number;
  readonly #random: (count: number) => Uint8Array;
  readonly #approve: PayOpsOptions["approve"];
  readonly #strict: boolean;
  /** Each run's pending checkout, by its id (rule 112): one per run. Memory alone. */
  readonly #checkouts = new Map<string, { readonly run: string; readonly place: CheckoutPlace }>();
  /** Each run's pending payment, by its id (rule 94): one per run. Memory alone. */
  readonly #pays = new Map<string, PendingPay>();

  constructor(options: PayOpsOptions) {
    this.#driver = options.driver;
    this.#personHas = options.personHas;
    this.#recognisers = options.recognisers ?? recognisers;
    this.#now = options.now ?? Date.now;
    this.#random = options.random ?? ((count) => crypto.getRandomValues(new Uint8Array(count)));
    this.#approve = options.approve;
    this.#strict = options.strictAnswer === true;
  }

  run(call: RunningCall): Promise<string> {
    switch (call.op) {
      case "checkout_read":
        return this.#checkoutRead(call);
      case "checkout_submit":
        return this.#checkoutSubmit(call);
      default:
        return this.#payments(call);
    }
  }

  /** The tabs a payment or a checkout is pending in: never pictured (rule 181). */
  pendingTargets(): string[] {
    return [...[...this.#pays.values()].map((each) => each.place.field.targetId), ...[...this.#checkouts.values()].map((each) => each.place.targetId)];
  }

  /** The checkout the run read last and still holds. */
  checkoutOf(run: string): CheckoutPlace | undefined {
    return [...this.#checkouts.values()].find((each) => each.run === run)?.place;
  }

  /** Pending checkouts go (a new Chrome holds none of the pages they were read on). */
  forgetCheckouts(): void {
    this.#checkouts.clear();
  }

  /** Every pending payment ends, and a request still held fails. */
  async endAll(): Promise<void> {
    for (const id of [...this.#pays.keys()]) {
      await this.#payEnd(id);
    }
  }

  // A payment's ops (rules 94 to 99), on a connection of minor 5 or more; while the person holds control, no `pay_start` types or presses.
  async #payments(call: RunningCall): Promise<string> {
    if (call.minor < PAY_MINOR) {
      throw refused("unsupported");
    }
    await this.#lapsePays();
    switch (call.op) {
      case "pay_offer":
        return this.#payOffer(call);
      case "pay_start": {
        const field = this.#pays.get(String(call.args.pay ?? ""))?.place.field;
        if (await this.#personHas({ target: field?.targetId })) {
          throw refused("person_active");
        }
        return this.#payStart(call);
      }
      case "pay_part":
        return this.#payPart(call);
      case "pay_fulfill":
        return this.#payFulfill(call);
      case "pay_again":
        if (call.minor < TOKEN_PAY_MINOR) {
          throw refused("unsupported");
        }
        return this.#payAgain(call);
      default:
        return this.#payEnd(String(call.args.pay));
    }
  }

  /**
   * `pay_offer` (rule 94): the card field checked, then the first recogniser whose frames hold its frame's origin. One does: a new pending
   * payment, the run's only one. None does: the frame's host when it is another site's, so your Sylo can count it, or that it is the merchant's.
   */
  async #payOffer(call: RunningCall): Promise<string> {
    const run = String(call.args.run);
    const place = await (await this.#driver()).payPlace(call);
    const recogniser = recogniserForFrame(place.frame.origin, this.#recognisers);
    if (recogniser === undefined) {
      const frameHost = new URL(place.frame.origin).hostname;
      return JSON.stringify(sameSite(frameHost, new URL(place.top.origin).hostname) ? { own: true } : { unrecognised: frameHost });
    }
    for (const pending of [...this.#pays.values()].filter((each) => each.run === run)) {
      await this.#payEnd(pending.id);
    }
    const id = encodeBase64url(this.#random(ID_BYTES));
    this.#pays.set(id, { id, run, recogniser, place, offeredAt: this.#now(), started: false });
    return JSON.stringify({ pay: id, recogniser: recogniser.id, host: recogniser.host, frame: place.frame.origin, top: place.top.origin });
  }

  // `pay_start` (rule 95): once per pending payment, whatever happens next; the held request kept as its text for `pay_part`.
  async #payStart(call: RunningCall): Promise<string> {
    const pending = this.#pays.get(String(call.args.pay));
    if (pending === undefined || pending.started) {
      throw refused("not_found");
    }
    pending.started = true;
    await this.#approve?.(call, { pay: pending, read: this.checkoutOf(pending.run) });
    const { hold, request } = await (await this.#driver()).payStart(call, pending.place, pending.recogniser);
    const text = heldText(request);
    if (text.length > MAX_PAY_BYTES) {
      await hold.end();
      throw failed("too_large");
    }
    pending.hold = hold;
    pending.held = text;
    hold.onEnd(() => {
      pending.held = undefined;
    });
    return JSON.stringify({ pay: pending.id, size: text.length, parts: Math.ceil(text.length / PAY_PART_BYTES) });
  }

  // `pay_part` (rule 97): one part of the held request, as `logins_part` answers one of an archive.
  #payPart(call: RunningCall): string {
    const held = this.#pays.get(String(call.args.pay))?.held;
    const part = Number(call.args.part);
    if (held === undefined || !Number.isInteger(part) || part < 1 || part > Math.ceil(held.length / PAY_PART_BYTES)) {
      throw refused("not_found");
    }
    return encodeBase64url(held.subarray((part - 1) * PAY_PART_BYTES, part * PAY_PART_BYTES));
  }

  /**
   * `pay_fulfill` (rule 98): the processor's answer in parts, in order, as `logins_load` takes an archive's; with the last, given to the held
   * request as its response, which ends the hold.
   */
  async #payFulfill(call: RunningCall): Promise<string> {
    const pending = this.#pays.get(String(call.args.pay));
    if (pending?.hold?.state !== "held") {
      throw refused("not_found");
    }
    const part = Number(call.args.part);
    const parts = Number(call.args.parts);
    const size = Number(call.args.size);
    const data = decodeBase64url(String(call.args.data)) ?? new Uint8Array();
    const before = part === 1 ? undefined : pending.answer;
    if (part !== 1 && (before === undefined || before.parts !== parts || before.size !== size || before.chunks.length !== part - 1)) {
      throw refused("out_of_order");
    }
    const answer = { parts, size, chunks: [...(before?.chunks ?? []), data] };
    pending.answer = answer;
    if (part < parts) {
      return JSON.stringify({ part, parts });
    }
    pending.answer = undefined;
    const read = readAnswer(concat(answer.chunks), this.#strict ? pending.recogniser : undefined);
    if (read === undefined) {
      throw refused("bad_answer");
    }
    if (!(await pending.hold.fulfil(read))) {
      throw failed("failed");
    }
    return JSON.stringify({ fulfilled: read.status });
  }

  // `pay_again` (rule 143): at a token recogniser whose first request was answered, the processor's second request, as `pay_start` hands
  // out the first; `no_request` once the watch ends with none.
  async #payAgain(call: RunningCall): Promise<string> {
    const pending = this.#pays.get(String(call.args.pay));
    const hold = pending?.hold;
    if (pending === undefined || hold === undefined || !hold.again || pending.again) {
      throw refused("not_found");
    }
    pending.again = true;
    const held = await hold.arrivalAgain(Math.max(0, Math.min(AGAIN_MS, call.deadline - Date.now() - 1000)), call.cancelled);
    if (held === undefined) {
      await hold.end();
      throw failed("no_request");
    }
    const text = held.kind === "held" ? heldText(held.request) : undefined;
    if (text === undefined || text.length > MAX_PAY_BYTES) {
      await hold.end();
      throw failed("too_large");
    }
    pending.held = text;
    return JSON.stringify({ pay: pending.id, size: text.length, parts: Math.ceil(text.length / PAY_PART_BYTES) });
  }

  // `pay_end` (rule 99): the pending payment and its held request's parts dropped, the request failed if still held, the hold ended.
  async #payEnd(id: string): Promise<string> {
    const pending = this.#pays.get(id);
    this.#pays.delete(id);
    await pending?.hold?.end();
    return JSON.stringify({ pay: id, ended: true });
  }

  // A pending payment lapses 20 minutes after its offer (rule 94).
  async #lapsePays(): Promise<void> {
    for (const pending of [...this.#pays.values()].filter((each) => this.#now() - each.offeredAt >= PENDING_PAY_MS)) {
      await this.#payEnd(pending.id);
    }
  }

  // `checkout_read` (rule 112), on a connection of minor 6 or more: a certain read kept as the run's one pending checkout, or why it isn't.
  async #checkoutRead(call: RunningCall): Promise<string> {
    if (call.minor < CHECKOUT_MINOR) {
      throw refused("unsupported");
    }
    const run = String(call.args.run);
    const place = await (await this.#driver()).checkoutPlace(call);
    for (const [id, pending] of this.#checkouts) {
      if (pending.run === run) {
        this.#checkouts.delete(id);
      }
    }
    const { top, total, card } = place.read;
    if (!total.ok) {
      return JSON.stringify({ top, uncertain: total.code });
    }
    const checkout = encodeBase64url(this.#random(ID_BYTES));
    this.#checkouts.set(checkout, { run, place });
    const field = card.kind === "site" ? {} : { field: card.ref, role: card.role, ...(card.name === "" ? {} : { name: card.name }) };
    return JSON.stringify({
      checkout,
      top,
      amount: total.amount,
      currency: total.currency,
      card: card.kind,
      ...field,
      ...(total.from === undefined ? {} : { from: total.from }),
      ...(total.unsure === undefined ? {} : { unsure: total.unsure }),
    });
  }

  // `checkout_submit` (rule 117): the pending checkout used once whatever happens next, then the driver's checks and its press.
  async #checkoutSubmit(call: RunningCall): Promise<string> {
    if (call.minor < CHECKOUT_MINOR) {
      throw refused("unsupported");
    }
    const checkout = String(call.args.checkout);
    if (await this.#personHas({ target: this.#checkouts.get(checkout)?.place.targetId })) {
      throw refused("person_active");
    }
    const pending = this.#checkouts.get(checkout);
    if (pending === undefined) {
      throw refused("not_found");
    }
    this.#checkouts.delete(checkout);
    if (pending.place.read.card.kind === "field") {
      throw refused("wrong_kind");
    }
    const approved = { amount: Number(call.args.amount), currency: String(call.args.currency) };
    await (await this.#driver()).checkoutPress(call, pending.place, approved);
    return JSON.stringify({ checkout, pressed: true });
  }
}

/**
 * The processor's answer as `pay_fulfill` brings it (rule 98): one JSON object of exactly `status`, `headers` and `body`; undefined otherwise. With a
 * recogniser, its headers are the ones the recogniser lets an answer carry back and no others, and its status is not a redirect, which the page would follow.
 */
export function readAnswer(bytes: Uint8Array, recogniser?: Recogniser): PaymentAnswer | undefined {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const { status, headers, body, ...rest } = value as Record<string, unknown>;
  const pairs = Array.isArray(headers) ? headers : undefined;
  const passes = recogniser === undefined ? undefined : new Set(recogniser.answer.headers);
  const fits = (pair: unknown) =>
    Array.isArray(pair) &&
    pair.length === 2 &&
    typeof pair[0] === "string" &&
    HEADER_NAME.test(pair[0]) &&
    (passes === undefined || passes.has(pair[0].toLowerCase())) &&
    typeof pair[1] === "string" &&
    HEADER_VALUE.test(pair[1]);
  const decoded = typeof body === "string" ? decodeBase64url(body) : undefined;
  if (Object.keys(rest).length > 0 || typeof status !== "number" || !Number.isInteger(status) || status < 100 || status > 599) {
    return undefined;
  }
  if (recogniser !== undefined && status >= 300 && status < 400) {
    return undefined;
  }
  const empty = body === undefined;
  if (pairs === undefined || pairs.length > 32 || !pairs.every(fits) || (!empty && (decoded === undefined || decoded.length === 0))) {
    return undefined;
  }
  return { status, headers: pairs as [string, string][], body: decoded ?? new Uint8Array() };
}

/**
 * Whether a frame's host is the merchant's own site rather than another's (rule 94): the same registrable domain, read here as the host's last
 * two labels, or three where the second-level label is a short one under a country's code (`shop.co.uk`).
 */
export function sameSite(frameHost: string, topHost: string): boolean {
  return siteOf(frameHost) === siteOf(topHost);
}

function siteOf(host: string): string {
  const labels = host.split(".");
  const country = (labels.at(-1) ?? "").length === 2;
  const short = (labels.at(-2) ?? "").length <= 3;
  return labels.slice(country && short && labels.length >= 3 ? -3 : -2).join(".");
}

function concat(chunks: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
