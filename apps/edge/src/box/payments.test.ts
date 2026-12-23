// Paying from the card store on your Sylo's side (the client protocol, rules 655 to 664; the commands spec, rule 107), against a scripted
// box and scripted devices: the request opened with the box's read, the first approval taken, the checkout read again before the box pays,
// the held request to the approving device alone and its answer back, each way a payment ends and what the task reads of it, the stop, and
// a processor no recogniser knows counted by its host alone, and what a companion is told. Nothing of a card or of the held request reaches a
// log, a record or the task, and nothing of a card in the processor's answer reaches anything but the box.

import type { BrowserAnswer, HostArg } from "@sylo/cli/context";
import type { PaymentRequest } from "@sylo/crypto";
import { WINDOW_CLOSES } from "@sylo/loop/runs";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { BoxCheckout } from "@sylo/protocol/box/ops";
import { readHeads } from "@sylo/protocol/box/pay-heads";
import type { PayFrame, PayRequestFrame, PayStopFrame, PayWaitingFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { holds } from "../test-absent.ts";
import {
  BROWSER_GONE,
  BROWSER_GONE_AFTER_CARD,
  FINISH_ON_PAGE,
  HANDED_MS,
  MAYBE_PAID,
  NOT_PAID,
  PAID,
  PAID_UNSEEN,
  PAY_ANSWER_MS,
  PAY_CLOSED_BY_WORDS,
  PAY_CLOSED_BY_WORDS_AFTER_CARD,
  PAY_LINK_GRACE_MS,
  PAY_REQUEST_MS,
  PAY_STOP_KEY,
  PAYMENTS_STOPPED,
  type PayAsked,
  Payments,
  type PurchaseKept,
  payMinorFor,
  REPEAT_WINDOW_MS,
  readHeld,
  type SettledPurchase,
  SUBMITTED,
} from "./payments.ts";

const RUN = "run-7";
const PAY = "AAECAwQFBgcICQoLDA0ODw";
const TOP = "https://shop.example.com";
const CONTROL = { ref: "e3", role: "button", name: "Place order" } as const;
const READ: Extract<BoxCheckout, { kind: "certain" }> = {
  kind: "certain",
  checkout: "BBECAwQFBgcICQoLDA0ODw",
  top: TOP,
  amount: 2499,
  currency: "USD",
  card: { kind: "field", ref: "e5", role: "textbox", name: "Card number" },
};
const OFFER = { pay: PAY, recogniser: "stripe", host: "api.stripe.com", frame: "https://js.stripe.com", top: TOP };
const URL_HELD = "https://api.stripe.com/v1/payment_intents/pi_example/confirm";
/** What the box holds back: the test card where the processor reads the card, and the page's own fields. */
const BODY = new URLSearchParams([
  ["payment_method_data[card][number]", "4242424242424242"],
  ["payment_method_data[card][cvc]", "123"],
  ["key", "pk_test_example"],
]).toString();
/** A canary card the phone pays with, whose number, code and expiry must reach nothing your Sylo keeps or the task reads. */
const CANARY = ["5555555555554444", "4444", "987", "08/31"];
const PAGE = 'Page: "Thank you"\nURL: https://shop.example.com/done';
/** A Stripe confirm's answer with the PaymentIntent in `status`, as the core rewrote it: what the success signal reads (rule 661). */
const stripeAnswer = (status: string) => ({
  status: 200,
  headers: [["content-type", "application/json"]] as [string, string][],
  body: encodeBase64url(
    new TextEncoder().encode(JSON.stringify({ id: "pi_example", object: "payment_intent", status, amount: 2499, payment_method: { card: { last4: "4242" } } })),
  ),
});

interface Socket {
  readonly device: string | undefined;
  readonly sent: ServerFrame[];
}

interface World {
  payments: Payments;
  /** A new instance over the same storage and keys: what a restart of the object makes. The old one's timers are gone with it. */
  build(): Payments;
  /** Whether the keys are not held (a restart before a device unlocks). */
  locked: boolean;
  /** The times the object's alarm was asked for. */
  readonly wakes: number[];
  /** The runs whose hand-over lapsed. */
  readonly lapsed: string[];
  /** The page the task's box shows now, as the payment's outcome reads it; none when it could not be read (a moved task's page off its site). */
  page: string | undefined;
  readonly calls: { readonly op: string; readonly args: Readonly<Record<string, HostArg>> }[];
  /** The minor every connection speaks. */
  minor: number;
  /** Whether the only full device connected is older than the minor asked (the host's `onlyOlder`). */
  olderOnly: boolean;
  readonly broadcasts: { readonly frame: PayFrame; readonly device: string | undefined; readonly minor: number }[];
  readonly companions: PayWaitingFrame[];
  readonly toDevice: { readonly device: string; readonly frame: PayRequestFrame }[];
  readonly stops: PayStopFrame[];
  /** The runs a decline stopped (the task's wait ends with the decline). */
  readonly declineStops: string[];
  readonly outcomes: string[];
  /** Whether the task is still live: false makes the task's outcome come back unread, so the payments hand it to the conversation. */
  live: boolean;
  /** How many times the conversation was asked to look at its inbox. */
  turned: number;
  readonly records: PurchaseKept[];
  /** The purchases kept sealed, as the object's storage keeps them: a new instance after a restart reads them. */
  readonly stored: SettledPurchase[];
  /** How many purchases kept in the window could not be opened. */
  unreadable: number;
  /** The page the task's box shows waits on this when set: a payment's end not yet recorded. */
  pageGate: Promise<void> | undefined;
  /** Whether reading the page throws. */
  pageFails: boolean;
  /** The newest seq in the conversation, which a purchase that ends keeps as the seq a message of the person's must pass to ask for it again. */
  seq: number;
  /** The seq of the message of the person's that started each run, as the loop's `startedBy` reads it; none for a run no message started. */
  readonly starts: Map<string, number>;
  /** When the routine occurrence each run serves was due, as a routine's runs read it; none for a run no routine started. */
  readonly occurrences: Map<string, { routine: string; due: number }>;
  /** Whether reading the conversation's newest seq fails. */
  seqFails: boolean;
  /** Whether keeping a purchase sealed fails. */
  recordFails: boolean;
  /** The site's own card purchases the approval desk holds that have not ended, as its `standingPurchases` reads them. */
  cards: { run: string; merchant: string; amount: number; currency: string; state: "reading" | "open" | "approved" }[];
  readonly unrecognised: string[];
  readonly logs: string[];
  readonly refused: Socket[];
  readonly uses: string[];
  readonly handOvers: { count: number };
  /** The heads the object would give a box that checks the approval itself; none by default. */
  heads: Uint8Array[] | undefined;
  /** When the approval's signed `exp` is, in epoch milliseconds; none by default. */
  approvalEnds: number | undefined;
  /** The time a press was given to be sent by, one per call that was. */
  readonly untils: { readonly op: string; readonly until: AbortSignal | undefined }[];
  readonly timers: { readonly ms: number; readonly run: () => void }[];
  readonly kept: Map<string, unknown>;
  phoneA: Socket;
  phoneB: Socket;
  /** What the box answers each op with; the scripted one by default. */
  box: (op: string, args: Readonly<Record<string, HostArg>>) => BrowserAnswer | undefined;
  /** The box's read of the checkout waits on this when set: an approval taken, the card not yet on its way. */
  readGate: Promise<void> | undefined;
  /** The core's check waits on this when set: an approval in flight. */
  gate: Promise<void> | undefined;
  /** What the core's check says of an approval. */
  verdict: { ok: true } | { ok: false; code: string };
  held: string;
  readAgain: object;
  ask(): Promise<PayAsked>;
}

const done = (value: unknown): BrowserAnswer => ({ outcome: "done", text: typeof value === "string" ? value : JSON.stringify(value) });

/** At a token recogniser (rules 753 to 756): Shopify's, whose card session's answer is a session id. */
const TOKEN = {
  offer: { pay: PAY, recogniser: "shopify", host: "checkout.pci.shopifyinc.com", frame: "https://checkout.pci.shopifyinc.com", top: TOP },
  url: "https://checkout.pci.shopifyinc.com/sessions",
  body: JSON.stringify({ credit_card: { number: "4242 4242 4242 4242", month: 12, year: 2034, verification_value: "123", name: "A Card Holder" } }),
};
const sessionAnswer = {
  status: 200,
  headers: [["content-type", "application/json"]] as [string, string][],
  body: encodeBase64url(new TextEncoder().encode('{"id":"east-0a1b2c"}')),
};

function world(options: { readonly token?: boolean } = {}): World {
  const offer = options.token === true ? TOKEN.offer : OFFER;
  let random = 16;
  const socket = (device: string | undefined): Socket => ({ device, sent: [] });
  const made: World = {
    page: PAGE,
    calls: [],
    minor: 1000,
    olderOnly: false,
    broadcasts: [],
    companions: [],
    toDevice: [],
    stops: [],
    declineStops: [],
    outcomes: [],
    live: true,
    turned: 0,
    records: [],
    stored: [],
    unreadable: 0,
    pageGate: undefined,
    pageFails: false,
    seq: 10,
    seqFails: false,
    recordFails: false,
    starts: new Map([[RUN, 10]]),
    occurrences: new Map(),
    cards: [],
    unrecognised: [],
    logs: [],
    refused: [],
    uses: [],
    handOvers: { count: 0 },
    heads: undefined,
    approvalEnds: undefined,
    untils: [],
    timers: [],
    kept: new Map(),
    phoneA: socket("device-a"),
    phoneB: socket("device-b"),
    box: () => undefined,
    readGate: undefined,
    gate: undefined,
    verdict: { ok: true },
    held: JSON.stringify({
      method: "POST",
      url: options.token === true ? TOKEN.url : URL_HELD,
      headers: [["content-type", options.token === true ? "application/json" : "application/x-www-form-urlencoded"]],
      body: encodeBase64url(new TextEncoder().encode(options.token === true ? TOKEN.body : BODY)),
    }),
    readAgain: { checkout: READ.checkout, top: TOP, amount: 2499, currency: "USD", card: "field", field: "e5", role: "textbox", name: "Card number" },
    payments: undefined as unknown as Payments,
    build: undefined as unknown as () => Payments,
    locked: false,
    wakes: [],
    lapsed: [],
    ask: () => made.payments.ask(RUN, CONTROL, READ, () => (made.handOvers.count += 1)),
  };
  const scripted = (op: string, args: Readonly<Record<string, HostArg>>): BrowserAnswer => {
    switch (op) {
      case "pay_offer":
        return done(offer);
      case "checkout_read":
        return done(made.readAgain);
      case "pay_start": {
        const size = new TextEncoder().encode(made.held).length;
        return done({ pay: PAY, size, parts: Math.ceil(size / 15_000) });
      }
      case "pay_part":
        return done(encodeBase64url(new TextEncoder().encode(made.held)));
      case "pay_fulfill": {
        const answer = JSON.parse(new TextDecoder().decode(decodeBase64url(String(args.data)))) as { status: number };
        return done({ fulfilled: answer.status });
      }
      default:
        return done({ pay: PAY, ended: true });
    }
  };
  const build = (): Payments => {
    made.timers.splice(0);
    return new Payments({
      own: async (op, args, _run, until) => {
        made.calls.push({ op, args });
        made.untils.push({ op, until });
        if (op === "checkout_read") {
          await made.readGate;
        }
        return made.box(op, args) ?? scripted(op, args);
      },
      pageNow: async () => {
        await made.pageGate;
        if (made.pageFails) {
          throw new Error("the box could not say");
        }
        return made.page;
      },
      outcome: async (_runId, text) => {
        if (!made.live) {
          return false;
        }
        made.outcomes.push(text);
        return true;
      },
      toTurns: () => {
        made.turned += 1;
      },
      broadcast: (frame, device, minor) => made.broadcasts.push({ frame, device, minor }),
      toCompanions: (frame) => made.companions.push(frame),
      toDevice: (device, frame) => {
        made.toDevice.push({ device, frame });
        return 1;
      },
      announceStop: (frame) => made.stops.push(frame),
      stop: (runId) => made.declineStops.push(runId),
      send: (to, frame) => (to as unknown as Socket).sent.push(frame),
      refuse: (to) => made.refused.push(to as unknown as Socket),
      deviceOf: (of) => (of as unknown as Socket).device,
      minorOf: () => made.minor,
      onlyOlder: () => made.olderOnly,
      verify: async (input: { request: PaymentRequest }) => {
        expect([RUN, "run-8"]).toContain(input.request.run);
        expect(input.request).toMatchObject({
          merchant: "example.com",
          amount: 2499,
          currency: "USD",
          top: TOP,
          recogniser: offer.recogniser,
          host: offer.host,
        });
        await made.gate;
        return made.verdict.ok ? { ok: true, id: new Uint8Array(32).fill(7), device: new Uint8Array(16).fill(1), role: "biometric", count: 1 } : made.verdict;
      },
      use: async (id) => {
        made.uses.push(encodeBase64url(id));
      },
      heads: async () => made.heads,
      approvalEnds: () => made.approvalEnds,
      record: (purchase) => {
        if (made.recordFails) {
          return false;
        }
        made.records.push(purchase);
        made.stored.push({
          runId: purchase.runId,
          merchant: purchase.merchant,
          amount: purchase.amount,
          currency: purchase.currency,
          state: purchase.state,
          at: Date.now(),
          ...(purchase.afterSeq === undefined ? {} : { afterSeq: purchase.afterSeq }),
          ...(purchase.routine === undefined ? {} : { routine: purchase.routine }),
        });
        return true;
      },
      purchasesSince: (at) => ({ purchases: made.stored.filter((each) => each.at >= at), unreadable: made.unreadable }),
      startedBy: (runId) => made.starts.get(runId),
      occurrenceOf: (runId) => made.occurrences.get(runId),
      pendingCards: () => made.cards,
      newestSeq: async () => {
        if (made.seqFails) {
          throw new Error("no seq");
        }
        return made.seq;
      },
      unrecognised: (host) => made.unrecognised.push(host),
      kept: { get: (key) => made.kept.get(key), put: (key, value) => made.kept.set(key, value), delete: (key) => made.kept.delete(key) },
      // The stand-in seal hides the bytes; what matters is that the request is read back only while the keys are held.
      seal: {
        // Bound to the request's id, as the core's context is: a blob opens only for the id it was sealed for.
        sealed: (plain, id) => (made.locked ? undefined : Uint8Array.from([...plain.map((byte) => byte ^ 0x5a), ...new TextEncoder().encode(`|${id}`)])),
        open: (sealed, id) => {
          const tail = new TextEncoder().encode(`|${id}`);
          const body = sealed.slice(0, sealed.length - tail.length);
          const bound = sealed.slice(sealed.length - tail.length).every((byte, at) => byte === tail[at]);
          return made.locked || !bound ? undefined : body.map((byte) => byte ^ 0x5a);
        },
      },
      wake: (at) => made.wakes.push(at),
      lapsed: (runId) => made.lapsed.push(runId),
      log: (event, fields) => made.logs.push(JSON.stringify({ event, ...fields })),
      failed: (error) => {
        if (made.pageFails) {
          return;
        }
        throw error;
      },
      // Each request's id its own for a token's follow-up; the same as always for the rest.
      random: () => Uint8Array.from({ length: 16 }, (_, index) => (options.token === true ? random++ : 16) + index),
      later: (ms, run) => {
        const timer = { ms, run };
        made.timers.push(timer);
        return () => made.timers.splice(made.timers.indexOf(timer), 1);
      },
    });
  };
  made.build = build;
  made.payments = build();
  // The approving device's id, as the core's check names it: device A's bytes in base64url.
  made.phoneA = socket(encodeBase64url(new Uint8Array(16).fill(1)));
  return made;
}

const ws = (socket: Socket): WebSocket => socket as unknown as WebSocket;
const statesOf = (made: World): string[] => made.broadcasts.map((each) => each.frame.state);
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

async function approved(made: World): Promise<string> {
  const asked = await made.ask();
  if (typeof asked !== "object" || !("requestId" in asked)) {
    throw new Error(`no request: ${JSON.stringify(asked)}`);
  }
  await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: asked.requestId, action: "AAAA", approval: "BBBB" });
  await settled();
  return asked.requestId;
}

describe("a press is never sent after its approval's signed exp", () => {
  it("gives the press the time the approval ends, and hands the task a plain error when the press was refused as late", async () => {
    const made = world();
    made.approvalEnds = Date.now() + 30_000;
    made.box = (op) => (op === "pay_start" ? { outcome: "refused", code: "approval_expired", detail: "ended" } : undefined);
    await approved(made);
    const given = made.untils.find((each) => each.op === "pay_start")?.until;
    expect(given).toBeInstanceOf(AbortSignal);
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "handed", reason: "approval_expired" });
    expect(made.outcomes).toEqual([
      "The payment couldn't be made from their device: the approval had run out before it could be sent, so nothing was paid. Tell them in one line, and that they can ask you to try again, then end your reply.",
    ]);
    expect(made.toDevice).toEqual([]);
    // the cancelled timer is gone: nothing is left to fire
    expect(made.timers.filter((each) => each.ms <= 30_000 && each.ms > 0)).toEqual([]);
  });

  it("ends the press's time at the approval's exp, by the clock the requests use", async () => {
    const made = world();
    made.approvalEnds = Date.now() + 30_000;
    let during: AbortSignal | undefined;
    made.box = (op) => {
      if (op === "pay_start") {
        during = made.untils.find((each) => each.op === "pay_start")?.until;
        const timer = made.timers.find((each) => each.ms > 20_000 && each.ms <= 30_000);
        expect(timer).toBeDefined();
        expect(during?.aborted).toBe(false);
        timer?.run();
        expect(during?.aborted).toBe(true);
      }
      return undefined;
    };
    await approved(made);
    expect(during).toBeDefined();
  });

  it("gives an approval that is already past its exp a press that is over before it starts", async () => {
    const made = world();
    made.approvalEnds = Date.now() - 1;
    let aborted: boolean | undefined;
    made.box = (op) => {
      if (op === "pay_start") {
        aborted = made.untils.find((each) => each.op === "pay_start")?.until?.aborted;
      }
      return undefined;
    };
    await approved(made);
    expect(aborted).toBe(true);
  });

  it("gives a press no time when the approval says none (control)", async () => {
    const made = world();
    await approved(made);
    expect(made.untils.find((each) => each.op === "pay_start")?.until).toBeUndefined();
  });
});

describe("a box that checks the approval itself", () => {
  it("is given the approval, the action, the account's heads and the request's members with pay_start", async () => {
    const made = world();
    made.heads = [new Uint8Array(40).fill(3), new Uint8Array(55).fill(4)];
    const requestId = await approved(made);
    const args = made.calls.find((call) => call.op === "pay_start")?.args;
    expect(args).toMatchObject({
      pay: PAY,
      ...CONTROL,
      approval: "BBBB",
      action: "AAAA",
      request: requestId,
      merchant: "example.com",
      amount: 2499,
      currency: "USD",
      expires: expect.any(Number),
    });
    const sent = readHeads(decodeBase64url(String(args?.heads)) ?? new Uint8Array());
    expect(sent).toEqual(made.heads);
  });

  it("is given none of it when the object has no heads, as a box in the cloud is not", async () => {
    const made = world();
    await approved(made);
    expect(made.calls.find((call) => call.op === "pay_start")?.args).toEqual({ pay: PAY, ...CONTROL });
  });
});

describe("a payment request", () => {
  it("opens with the box's read on every full device, and a held request goes to the approving device alone once the checkout reads the same", async () => {
    const made = world();
    const requestId = await approved(made);
    expect(made.broadcasts[0]?.frame).toEqual({
      type: "pay",
      requestId,
      state: "open",
      runId: RUN,
      top: TOP,
      merchant: "example.com",
      amount: 2499,
      currency: "USD",
      recogniser: "stripe",
      host: "api.stripe.com",
      expires: expect.any(Number),
    });
    expect(made.uses).toHaveLength(1);
    expect(statesOf(made)).toEqual(["open", "approved", "paying"]);
    expect(made.broadcasts[1]?.device).toBe(made.phoneA.device);
    expect(made.calls.map((call) => call.op)).toEqual(["pay_offer", "checkout_read", "pay_start", "pay_part"]);
    expect(made.calls[0]?.args).toEqual({ run: RUN, ref: "e5", role: "textbox", name: "Card number" });
    expect(made.calls[2]?.args).toEqual({ pay: PAY, ...CONTROL });
    expect(made.toDevice).toEqual([
      {
        device: made.phoneA.device,
        frame: { type: "pay_request", requestId, method: "POST", url: URL_HELD, headers: expect.any(Array), body: expect.any(String) },
      },
    ]);
    // A reconnecting approving device gets the held request again; another device gets the request alone.
    expect(made.payments.deviceFrames(ws(made.phoneA), 54).map((frame) => frame.type)).toEqual(["pay", "pay_request"]);
    expect(made.payments.deviceFrames(ws(made.phoneB), 54)).toEqual([]);
    expect(made.payments.syncFrames(false, 54).map((frame) => frame.type)).toEqual(["pay_stop", "pay"]);
    expect(made.payments.syncFrames(true, 54).map((frame) => frame.type)).toEqual(["pay_stop"]);
    expect(made.broadcasts.every((each) => each.minor === 54)).toBe(true);
  });

  it("tells the task only that it went through when the page cannot be shown it: a moved task's page off its site is not put in the outcome or the record", async () => {
    const made = world();
    made.page = undefined;
    const requestId = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") });
    await settled();
    expect(made.outcomes).toEqual([PAID_UNSEEN]);
    expect(made.records.map((each) => each.page)).toEqual([undefined]);
  });

  it("gives the approving device's answer to the box, and the task reads that it went through with the page; nothing of it is kept", async () => {
    const made = world();
    const requestId = await approved(made);
    const answer = stripeAnswer("succeeded");
    // Another device's answer is dropped, and it is told how the request stands.
    await made.payments.answer(ws(made.phoneB), { type: "pay_answer", requestId, ...answer });
    expect(made.phoneB.sent.map((frame) => (frame as PayFrame).state)).toEqual(["paying"]);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...answer });
    await settled();
    expect(made.calls.filter((call) => call.op === "pay_fulfill")).toHaveLength(1);
    expect(statesOf(made).at(-1)).toBe("paid");
    expect(made.broadcasts.at(-1)).toMatchObject({ frame: { state: "paid" }, device: made.phoneA.device });
    expect(made.outcomes).toEqual([`${PAID}\n${PAGE}`]);
    expect(made.records).toEqual([
      {
        runId: RUN,
        action: expect.any(Uint8Array),
        approval: expect.any(Uint8Array),
        payment: "vault-card",
        state: "paid",
        page: PAGE,
        merchant: "example.com",
        amount: 2499,
        currency: "USD",
        afterSeq: 10,
      },
    ]);
    expect(made.payments.deviceFrames(ws(made.phoneA), 67)).toEqual([]);
    // A second answer finds it ended.
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...answer });
    expect(made.calls.filter((call) => call.op === "pay_fulfill")).toHaveLength(1);
    const said = [...made.logs, ...made.outcomes, JSON.stringify(made.records.map((each) => each.page))].join("\n");
    for (const secret of [...CANARY, "4242424242424242", "pk_test_example", URL_HELD, "2499", TOP]) {
      expect(holds(made.logs.join("\n"), secret)).toBe(false);
    }
    for (const secret of CANARY) {
      expect(holds(said, secret)).toBe(false);
    }
  });

  it("passes the processor's answer to the box and nowhere else, whatever it holds: a card said back in it is in no frame, call, record, storage, log or outcome", async () => {
    const made = world();
    const requestId = await approved(made);
    const [number, last4, code, expiry] = CANARY;
    // An answer the phone's core had not taken the card out of, as it does: what your Sylo does with the answer must not depend on that.
    const card = { number, last4, cvc: code, exp: expiry };
    const said = JSON.stringify({ id: "pi_example", object: "payment_intent", status: "succeeded", amount: 2499, payment_method: { card } });
    const body = encodeBase64url(new TextEncoder().encode(said));
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded"), body });
    await settled();
    expect(statesOf(made).at(-1)).toBe("paid");
    const fulfilled = made.calls.filter((call) => call.op === "pay_fulfill").map((call) => new TextDecoder().decode(decodeBase64url(String(call.args.data))));
    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0]).toContain(body);

    const text = (value: unknown): string =>
      JSON.stringify(value, (_key, each: unknown) => (each instanceof Uint8Array ? new TextDecoder().decode(each.map((byte) => byte ^ 0x5a)) : each));
    const paused = made.toDevice.map(({ frame }) => new TextDecoder().decode(decodeBase64url(frame.body ?? "")));
    expect(paused).toEqual([BODY]);
    const sinks = {
      "paused request": text([made.toDevice, paused]),
      frames: text([made.broadcasts, made.companions, made.stops, made.phoneA.sent, made.phoneB.sent]),
      "other box calls": text(made.calls.filter((call) => call.op !== "pay_fulfill")),
      records: text([made.records, made.stored]),
      storage: text([...made.kept]),
      logs: made.logs.join("\n"),
      outcomes: made.outcomes.join("\n"),
    };
    for (const [name, held] of Object.entries(sinks)) {
      expect(held.length, name).toBeGreaterThan(2);
      expect(
        [...CANARY, body].filter((secret) => holds(held, secret)),
        name,
      ).toEqual([]);
    }
  });

  it("ends refused for a status that isn't a success, and failed when the box no longer held the request", async () => {
    const declinedAtBank = world();
    const requestId = await approved(declinedAtBank);
    await declinedAtBank.payments.answer(ws(declinedAtBank.phoneA), { type: "pay_answer", requestId, status: 402, headers: [] });
    await settled();
    expect(statesOf(declinedAtBank).at(-1)).toBe("refused");
    expect(declinedAtBank.outcomes).toEqual([`${NOT_PAID}\n${PAGE}`]);

    const lost = world();
    const lostId = await approved(lost);
    lost.box = (op) => (op === "pay_fulfill" ? { outcome: "refused", code: "not_found" } : undefined);
    await lost.payments.answer(ws(lost.phoneA), { type: "pay_answer", requestId: lostId, status: 200, headers: [] });
    await settled();
    expect(lost.broadcasts.at(-1)?.frame).toMatchObject({ state: "failed", reason: "outcome_unknown" });
    expect(lost.outcomes).toEqual([MAYBE_PAID]);
    expect(lost.handOvers.count).toBe(0);
  });

  it("reads the answer by its recogniser's success signal: the bank's check ends handed to the person, never paid", async () => {
    const check = world();
    const requestId = await approved(check);
    await check.payments.answer(ws(check.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("requires_action") });
    await settled();
    // The answer still reaches the page, which shows the bank's check; the task asks the person to finish it in the live view.
    expect(check.calls.filter((call) => call.op === "pay_fulfill")).toHaveLength(1);
    expect(check.broadcasts.at(-1)).toMatchObject({ frame: { state: "handed", reason: "finish_on_page" }, device: check.phoneA.device });
    expect(statesOf(check)).not.toContain("paid");
    expect(check.outcomes).toEqual([FINISH_ON_PAGE]);
    expect(check.handOvers.count).toBe(1);
    expect(check.records).toEqual([
      {
        runId: RUN,
        action: expect.any(Uint8Array),
        approval: expect.any(Uint8Array),
        payment: "vault-card",
        state: "handed.finish_on_page",
        merchant: "example.com",
        amount: 2499,
        currency: "USD",
        afterSeq: 10,
      },
    ]);
    expect(check.logs.some((line) => line.includes('"read":"finish"'))).toBe(true);

    const processing = world();
    const processingId = await approved(processing);
    await processing.payments.answer(ws(processing.phoneA), { type: "pay_answer", requestId: processingId, ...stripeAnswer("processing") });
    await settled();
    expect(processing.broadcasts.at(-1)?.frame).toMatchObject({ state: "handed", reason: "finish_on_page" });

    // Authorised for the merchant to capture later is made, as far as the person is concerned.
    const capture = world();
    const captureId = await approved(capture);
    await capture.payments.answer(ws(capture.phoneA), { type: "pay_answer", requestId: captureId, ...stripeAnswer("requires_capture") });
    await settled();
    expect(statesOf(capture).at(-1)).toBe("paid");
  });

  it("ends a success status whose signal reads neither paid nor finish as an outcome unknown, never paid", async () => {
    for (const answer of [
      stripeAnswer("requires_payment_method"),
      { status: 200, headers: [] as [string, string][] },
      { status: 201, headers: [] as [string, string][], body: encodeBase64url(new TextEncoder().encode("<html>ok</html>")) },
      { status: 200, headers: [] as [string, string][], body: encodeBase64url(new TextEncoder().encode('{"status":{"value":"succeeded"}}')) },
    ]) {
      const made = world();
      const requestId = await approved(made);
      await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...answer });
      await settled();
      expect(made.broadcasts.at(-1)?.frame, JSON.stringify(answer)).toMatchObject({ state: "failed", reason: "outcome_unknown" });
      expect(made.outcomes).toEqual([MAYBE_PAID]);
    }
  });

  it("holds when the checkout read again names another total, pressing nothing", async () => {
    const made = world();
    made.readAgain = { ...(made.readAgain as object), amount: 2600 };
    await approved(made);
    expect(made.calls.map((call) => call.op)).toEqual(["pay_offer", "checkout_read", "pay_end"]);
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "handed", reason: "changed" });
    expect(made.outcomes).toEqual([
      "The payment couldn't be made from their device: the page changed. Tell them in one line, and that they can ask you to try again, then end your reply.",
    ]);
    expect(made.toDevice).toEqual([]);
  });

  it("relays no held request to another host, and hands the step over when the page sent nothing to pay", async () => {
    const elsewhere = world();
    elsewhere.held = JSON.stringify({ method: "POST", url: "https://evil.example.com/v1/payment_intents/pi_1/confirm", headers: [] });
    await approved(elsewhere);
    expect(elsewhere.toDevice).toEqual([]);
    expect(elsewhere.broadcasts.at(-1)?.frame).toMatchObject({ state: "handed", reason: "request_mismatch" });
    expect(elsewhere.calls.at(-1)?.op).toBe("pay_end");

    const nothing = world();
    nothing.box = (op) => (op === "pay_start" ? { outcome: "failed", code: "no_request" } : undefined);
    await approved(nothing);
    expect(nothing.broadcasts.at(-1)?.frame).toMatchObject({ state: "handed", reason: "no_request" });
    expect(nothing.outcomes[0]).toContain(": the page sent nothing to pay.");
  });

  it("never tries again once the card may have gone: no answer in time, or the device says so", async () => {
    const quiet = world();
    await approved(quiet);
    const answerTimer = quiet.timers.find((timer) => timer.ms === PAY_ANSWER_MS);
    answerTimer?.run();
    await settled();
    expect(quiet.broadcasts.at(-1)?.frame).toMatchObject({ state: "failed", reason: "outcome_unknown" });
    expect(quiet.outcomes).toEqual([MAYBE_PAID]);
    expect(quiet.calls.filter((call) => call.op === "pay_start")).toHaveLength(1);

    const sent = world();
    const sentId = await approved(sent);
    sent.payments.failedOnDevice(ws(sent.phoneA), { type: "pay_failed", requestId: sentId, code: "outcome_unknown", sent: true });
    await settled();
    expect(sent.broadcasts.at(-1)?.frame).toMatchObject({ state: "failed", reason: "outcome_unknown" });

    const refused = world();
    const refusedId = await approved(refused);
    refused.payments.failedOnDevice(ws(refused.phoneA), { type: "pay_failed", requestId: refusedId, code: "wrong_host", sent: false });
    await settled();
    expect(refused.broadcasts.at(-1)?.frame).toMatchObject({ state: "handed", reason: "request_mismatch" });
  });

  it("reads the exact code of an answer the phone's core refused as an outcome unknown, the code in the log alone", async () => {
    for (const [code, sent] of [
      ["bad_answer", true],
      ["answer_holds_card", true],
      // A phone of 1.64 or less sent none of these, but one that did with `sent` false still had the card go.
      ["answer_holds_card", false],
    ] as const) {
      const made = world();
      const requestId = await approved(made);
      made.payments.failedOnDevice(ws(made.phoneA), { type: "pay_failed", requestId, code, sent });
      await settled();
      expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "failed", reason: "outcome_unknown" });
      expect(made.outcomes).toEqual([MAYBE_PAID]);
      expect(made.logs.some((line) => line.includes(`"code":"${code}"`))).toBe(true);
    }
  });

  it("takes the first approval that passes; one the core refuses is told its code and the request stays open", async () => {
    const made = world();
    made.verdict = { ok: false, code: "wrong_action" };
    const asked = await made.ask();
    const requestId = typeof asked === "object" && "requestId" in asked ? asked.requestId : "";
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId, action: "AAAA", approval: "BBBB" });
    expect(made.phoneA.sent).toEqual([{ type: "pay_refused", requestId, code: "wrong_action" }]);
    expect(statesOf(made)).toEqual(["open"]);
    made.verdict = { ok: true };
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId, action: "AAAA", approval: "BBBB" });
    await made.payments.approve(ws(made.phoneB), { type: "pay_approve", requestId, action: "AAAA", approval: "BBBB" });
    expect(made.uses).toHaveLength(1);
    expect((made.phoneB.sent[0] as PayFrame | undefined)?.state).not.toBe("open");
    await made.payments.approve(ws(made.phoneB), { type: "pay_approve", requestId: "never-held", action: "AAAA", approval: "BBBB" });
    expect(made.refused).toEqual([made.phoneB]);
  });

  it("ends the task's open request declined when the person answers it in words, tells every device, and the task reads no decline line", async () => {
    const made = world();
    const asked = await made.ask();
    const requestId = typeof asked === "object" && "requestId" in asked ? asked.requestId : "";
    expect(made.payments.answeredInWords("run-other")).toBeUndefined();
    expect(made.payments.asking(RUN)).toBe(true);
    expect(made.payments.answeredInWords(RUN)).toBe(PAY_CLOSED_BY_WORDS);
    // Every full device hears it end, with no `mine`, and every companion; the box drops the payment and nothing is approved or kept.
    expect(made.broadcasts.at(-1)).toMatchObject({ frame: { type: "pay", requestId, state: "declined" }, device: undefined });
    expect(made.broadcasts.at(-1)?.frame).not.toHaveProperty("mine");
    expect(made.companions.at(-1)).toMatchObject({ requestId, state: "declined" });
    expect(made.payments.asking(RUN)).toBe(false);
    expect(made.payments.isOpen(requestId)).toBe(false);
    expect(made.timers).toEqual([]);
    await settled();
    expect(made.calls.map((call) => call.op)).toEqual(["pay_offer", "pay_end"]);
    expect(made.outcomes).toEqual([]);
    expect(made.uses).toEqual([]);
    expect(made.records).toEqual([]);
    expect(made.handOvers.count).toBe(0);
    // A request already ended says nothing more, and the constant is the spec's line.
    const told = made.broadcasts.length;
    expect(made.payments.answeredInWords(RUN)).toBeUndefined();
    expect(made.broadcasts).toHaveLength(told);
    expect(PAY_CLOSED_BY_WORDS).toBe(`The payment request on their device closed when they answered you here. Nothing was paid. ${WINDOW_CLOSES}`);
  });

  it("pays nothing for an approval that comes after the words, or was being checked when they came", async () => {
    const late = world();
    const asked = await late.ask();
    const requestId = typeof asked === "object" && "requestId" in asked ? asked.requestId : "";
    late.payments.answeredInWords(RUN);
    await late.payments.approve(ws(late.phoneA), { type: "pay_approve", requestId, action: "AAAA", approval: "BBBB" });
    expect(late.phoneA.sent).toMatchObject([{ type: "pay", requestId, state: "declined" }]);
    expect(late.uses).toEqual([]);
    expect(late.calls.map((call) => call.op)).not.toContain("checkout_read");
    expect(late.calls.map((call) => call.op)).not.toContain("pay_start");
    expect(late.toDevice).toEqual([]);

    // The core is still checking the approval when the words come: the request has ended by the time it passes, so it is not taken or used.
    const racing = world();
    let release: () => void = () => undefined;
    racing.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const asking = await racing.ask();
    const racingId = typeof asking === "object" && "requestId" in asking ? asking.requestId : "";
    const approving = racing.payments.approve(ws(racing.phoneA), { type: "pay_approve", requestId: racingId, action: "AAAA", approval: "BBBB" });
    expect(racing.payments.answeredInWords(RUN)).toBe(PAY_CLOSED_BY_WORDS);
    release();
    await approving;
    await settled();
    expect(racing.phoneA.sent).toMatchObject([{ type: "pay", requestId: racingId, state: "declined" }]);
    expect(racing.uses).toEqual([]);
    expect(statesOf(racing)).toEqual(["open", "declined"]);
    expect(racing.calls.map((call) => call.op)).toEqual(["pay_offer", "pay_end"]);
    expect(racing.toDevice).toEqual([]);
    expect(racing.outcomes).toEqual([]);
  });

  it("closes only a request still open: one with an approval taken runs on, and the words end nothing of it", async () => {
    const made = world();
    const requestId = await approved(made);
    expect(made.payments.answeredInWords(RUN)).toBeUndefined();
    expect(statesOf(made).at(-1)).toBe("paying");
    expect(made.toDevice).toHaveLength(1);
    // Once it has paid there is nothing left to close either.
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") });
    await settled();
    expect(statesOf(made).at(-1)).toBe("paid");
    expect(made.payments.answeredInWords(RUN)).toBeUndefined();
  });

  it("leaves a request alone that is approved and not yet paying, and the approval goes on to the card", async () => {
    const made = world();
    let release: () => void = () => undefined;
    made.readGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const asked = await made.ask();
    const requestId = typeof asked === "object" && "requestId" in asked ? asked.requestId : "";
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    // Approved, with the checkout still being read again: the box has not been asked to press anything.
    expect(statesOf(made)).toEqual(["open", "approved"]);
    expect(made.calls.map((call) => call.op)).toEqual(["pay_offer", "checkout_read"]);
    expect(made.payments.answeredInWords(RUN)).toBeUndefined();
    expect(statesOf(made)).toEqual(["open", "approved"]);
    expect(made.payments.asking(RUN)).toBe(true);
    expect(made.calls.map((call) => call.op)).not.toContain("pay_end");
    expect(made.outcomes).toEqual([]);
    release();
    await settled();
    expect(statesOf(made)).toEqual(["open", "approved", "paying"]);
    expect(made.calls.map((call) => call.op)).toContain("pay_start");
    expect(made.toDevice).toHaveLength(1);
  });

  it("ends declined, expired, taken or ended, and the task reads the first two", async () => {
    const declined = world();
    const asked = await declined.ask();
    declined.payments.decline(ws(declined.phoneB), {
      type: "pay_decline",
      requestId: typeof asked === "object" && "requestId" in asked ? asked.requestId : "",
    });
    await settled();
    expect(declined.outcomes).toEqual([`error declined: The person declined paying on their device. ${WINDOW_CLOSES}`]);
    // the decline itself ends the task's wait, and an expiry or a take-over does not
    expect(declined.declineStops).toEqual([RUN]);

    const expired = world();
    await expired.ask();
    expired.timers.find((timer) => timer.ms === PAY_REQUEST_MS)?.run();
    await settled();
    expect(expired.outcomes).toEqual(["error expired: The person didn't approve the payment in time, so nothing was paid."]);
    expect(expired.declineStops).toEqual([]);

    const taken = world();
    await taken.ask();
    taken.payments.taken(RUN);
    const ended = world();
    await ended.ask();
    ended.payments.taskEnded(RUN);
    await settled();
    expect([statesOf(taken).at(-1), statesOf(ended).at(-1)]).toEqual(["taken", "ended"]);
    expect([...taken.outcomes, ...ended.outcomes]).toEqual([]);
  });

  it("ends only the requests of the tasks the cloud box held when it goes: a payment made in the person's Chrome stays", async () => {
    const cloud = world();
    await cloud.ask();
    cloud.payments.boxGone((run) => run === RUN);
    const chrome = world();
    await chrome.ask();
    chrome.payments.boxGone((run) => run !== RUN);
    expect([statesOf(cloud).at(-1), statesOf(chrome).at(-1)]).toEqual(["ended", "open"]);
  });
});

describe("a companion", () => {
  it("is told how each request stands, content-free, and its sync holds those still live", async () => {
    const made = world();
    const requestId = await approved(made);
    expect(made.companions.map((frame) => frame.state)).toEqual(["open", "approved", "paying"]);
    expect(made.companions[0]).toEqual({ type: "pay_waiting", requestId, runId: RUN, state: "open", expires: expect.any(Number) });
    expect(made.payments.waitingFrames(67)).toEqual([{ type: "pay_waiting", requestId, runId: RUN, state: "paying", expires: expect.any(Number) }]);
    expect(made.payments.isOpen(requestId)).toBe(false);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") });
    await settled();
    expect(made.companions.at(-1)?.state).toBe("paid");
    expect(made.payments.waitingFrames(67)).toEqual([]);
    // `expires` is the one clock-derived number a frame holds (epoch ms), so any digits can end it: it is checked as a number and left out of the text search.
    for (const frame of made.companions) {
      expect(frame.expires).toEqual(expect.any(Number));
    }
    const told = JSON.stringify(made.companions.map(({ expires: _expires, ...rest }) => rest));
    for (const secret of ["example.com", "2499", "USD", "stripe", "api.stripe.com", TOP]) {
      expect(told).not.toContain(secret);
    }
  });

  it("knows a request is open only until it leaves open", async () => {
    const made = world();
    const asked = await made.ask();
    const requestId = typeof asked === "object" && "requestId" in asked ? asked.requestId : "";
    expect(made.payments.isOpen(requestId)).toBe(true);
    made.payments.decline(ws(made.phoneB), { type: "pay_decline", requestId });
    expect(made.payments.isOpen(requestId)).toBe(false);
    expect(made.payments.isOpen("never-held")).toBe(false);
  });
});

describe("stopping payments", () => {
  it("keeps the stop, tells every device, ends what isn't paying, and opens no request while it's on", async () => {
    const made = world();
    await made.ask();
    made.payments.setStop(true);
    await settled();
    expect(made.kept.get(PAY_STOP_KEY)).toEqual({ on: true, at: expect.any(Number) });
    expect(made.stops).toEqual([{ type: "pay_stop", on: true, at: expect.any(Number) }]);
    expect(statesOf(made).at(-1)).toBe("stopped");
    expect(made.outcomes).toEqual([PAYMENTS_STOPPED]);
    expect(made.payments.stopped()).toBe(true);
    expect(await made.ask()).toBe("stopped");
    expect(made.calls.filter((call) => call.op === "pay_offer")).toHaveLength(1);
    made.payments.setStop(false);
    expect(made.payments.stopped()).toBe(false);
  });

  it("lets a request already paying run to its end", async () => {
    const made = world();
    const requestId = await approved(made);
    made.payments.setStop(true);
    expect(statesOf(made).at(-1)).toBe("paying");
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") });
    await settled();
    expect(statesOf(made).at(-1)).toBe("paid");
  });
});

describe("a checkout the card store doesn't pay at", () => {
  it("counts a processor no recogniser knows by its host alone, and none for the merchant's own field", async () => {
    for (const [answer, events] of [
      [{ unrecognised: "checkout.processor.example" }, ["checkout.processor.example"]],
      [{ unrecognised: "pay.example.com" }, []],
      [{ own: true }, []],
    ] as const) {
      const made = world();
      made.box = (op) => (op === "pay_offer" ? done(answer) : undefined);
      expect(await made.ask()).toBe("not_here");
      expect(made.unrecognised).toEqual(events);
      expect(made.broadcasts).toEqual([]);
    }
  });

  it("hands over at a recogniser this build doesn't have, and says the page changed when the field did", async () => {
    const unknown = world();
    unknown.box = (op) => (op === "pay_offer" ? done({ ...OFFER, recogniser: "other-pay" }) : undefined);
    expect(await unknown.ask()).toBe("not_here");
    expect(unknown.calls.map((call) => call.op)).toEqual(["pay_offer", "pay_end"]);
    const changed = world();
    changed.box = (op) => (op === "pay_offer" ? { outcome: "refused", code: "changed" } : undefined);
    expect(await changed.ask()).toBe("page_changed");
  });

  it("names a browser that takes no payments, or acts on no such page, for what it said, and opens no request", async () => {
    for (const refusal of [
      { outcome: "refused", code: "unsupported" },
      { outcome: "refused", code: "person_active", detail: "observe_only" },
    ] as const) {
      const made = world();
      made.box = (op) => (op === "pay_offer" ? refusal : undefined);
      expect(await made.ask()).toBe("browser_cant");
      expect(made.broadcasts).toEqual([]);
      expect(made.calls.map((call) => call.op)).toEqual(["pay_offer"]);
    }
    // A card field the box found in the merchant's own site is still a checkout the card store doesn't pay at.
    const own = world();
    own.box = (op) => (op === "pay_offer" ? done({ own: true }) : undefined);
    expect(await own.ask()).toBe("not_here");
  });
});

describe("a browser that could not check the approval", () => {
  it("hands the payment over saying so, not that the page changed", async () => {
    for (const code of ["bad_seal", "unsupported"]) {
      const made = world();
      made.box = (op) => (op === "pay_start" ? { outcome: "refused", code, detail: "wrong_chain" } : undefined);
      await approved(made);
      expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "handed", reason: "unverified" });
      expect(made.outcomes).toEqual([
        "The payment couldn't be made from their device: their browser couldn't check the approval, so nothing was paid. Tell them in one line, and that they can ask you to try again, then end your reply.",
      ]);
      expect(made.toDevice).toEqual([]);
    }
  });
});

describe("the held request as your Sylo reads it", () => {
  it("is exactly a method, an address, headers and a body within their limits", () => {
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    expect(readHeld("r1", bytes({ method: "POST", url: URL_HELD, headers: [["accept", "*/*"]] }))).toEqual({
      type: "pay_request",
      requestId: "r1",
      method: "POST",
      url: URL_HELD,
      headers: [["accept", "*/*"]],
    });
    for (const broken of [
      { method: "post", url: URL_HELD, headers: [] },
      { method: "POST", url: URL_HELD },
      { method: "POST", url: URL_HELD, headers: [["Accept", "x"]] },
      { method: "POST", url: URL_HELD, headers: [], body: "" },
      { method: "POST", url: URL_HELD, headers: [], cookie: "x" },
    ]) {
      expect(readHeld("r1", bytes(broken)), JSON.stringify(broken)).toBeUndefined();
    }
  });
});

describe("a payment at a token recogniser", () => {
  async function submitted(made: World): Promise<string> {
    const requestId = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...sessionAnswer });
    await settled();
    return requestId;
  }

  it("goes only to connections of minor 67, and ends submitted, never paid, when the processor asks for nothing more", async () => {
    const made = world({ token: true });
    made.box = (op) => (op === "pay_again" ? { outcome: "failed", code: "no_request" } : undefined);
    const requestId = await submitted(made);
    expect(payMinorFor("shopify")).toBe(67);
    expect(payMinorFor("stripe")).toBe(54);
    expect([payMinorFor("braintree"), payMinorFor("mercado-pago"), payMinorFor("braintree-sandbox")]).toEqual([67, 67, 54]);
    expect(made.broadcasts.every((each) => each.minor === 67)).toBe(true);
    expect(statesOf(made)).toEqual(["open", "approved", "paying", "submitted"]);
    expect(made.calls.map((call) => call.op)).toEqual(["pay_offer", "checkout_read", "pay_start", "pay_part", "pay_fulfill", "pay_again", "pay_end"]);
    expect(made.outcomes).toEqual([`${SUBMITTED}\n${PAGE}`]);
    expect(made.records).toEqual([
      {
        runId: RUN,
        action: expect.any(Uint8Array),
        approval: expect.any(Uint8Array),
        payment: "vault-card",
        state: "submitted",
        page: PAGE,
        merchant: "example.com",
        amount: 2499,
        currency: "USD",
        afterSeq: 10,
      },
    ]);
    expect(made.payments.syncFrames(false, 67).map((frame) => frame.type)).toEqual(["pay_stop"]);
    expect(requestId).toBeDefined();
  });

  it("is told to no connection below minor 67 in a sync, a device's sync or a companion's", async () => {
    const made = world({ token: true });
    await approved(made);
    expect(made.payments.syncFrames(false, 66).map((frame) => frame.type)).toEqual(["pay_stop"]);
    expect(made.payments.syncFrames(false, 67).map((frame) => frame.type)).toEqual(["pay_stop", "pay"]);
    expect(made.payments.deviceFrames(ws(made.phoneA), 66)).toEqual([]);
    expect(made.payments.waitingFrames(66)).toEqual([]);
    expect(made.payments.waitingFrames(67)).toHaveLength(1);
  });

  it("opens a follow-up for the processor's second request, relays it on its own approval with no read or press, and the task reads one outcome", async () => {
    const made = world({ token: true });
    const second = JSON.stringify({
      method: "POST",
      url: TOKEN.url,
      headers: [["content-type", "application/json"]],
      body: encodeBase64url(new TextEncoder().encode(TOKEN.body)),
    });
    made.box = (op) => {
      if (op === "pay_again") {
        made.held = second;
        return done({ pay: PAY, size: new TextEncoder().encode(second).length, parts: 1 });
      }
      return undefined;
    };
    const first = await submitted(made);
    const follow = made.broadcasts.at(-1)?.frame;
    expect(follow).toMatchObject({ state: "open", follows: first, recogniser: "shopify", amount: 2499, top: TOP });
    expect(follow?.requestId).not.toBe(first);
    expect(made.broadcasts.find((each) => each.frame.requestId === first && each.frame.state === "submitted")).toBeDefined();
    // The first's card went: its payment in the box goes on as the follow-up's, and the task waits for the follow-up.
    expect(made.calls.map((call) => call.op)).not.toContain("pay_end");
    expect(made.outcomes).toEqual([]);
    expect(made.records.map((each) => each.state)).toEqual(["submitted"]);
    const before = made.calls.length;
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: follow?.requestId ?? "", action: "CCCC", approval: "DDDD" });
    await settled();
    expect(made.calls.slice(before).map((call) => call.op)).toEqual([]);
    expect(made.toDevice.at(-1)).toEqual({
      device: made.phoneA.device,
      frame: { type: "pay_request", requestId: follow?.requestId, method: "POST", url: TOKEN.url, headers: expect.any(Array), body: expect.any(String) },
    });
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId: follow?.requestId ?? "", ...sessionAnswer });
    await settled();
    // A follow-up is followed by none: the box is asked for no third request.
    expect(made.calls.slice(before).map((call) => call.op)).toEqual(["pay_fulfill", "pay_end"]);
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: follow?.requestId, state: "submitted", follows: first });
    expect(made.outcomes).toEqual([`${SUBMITTED}\n${PAGE}`]);
    expect(made.records.map((each) => each.state)).toEqual(["submitted", "submitted"]);
  });

  it("ends a follow-up nobody approves as any request, the box's payment with it, and the task reads that", async () => {
    const made = world({ token: true });
    made.box = (op) => (op === "pay_again" ? done({ pay: PAY, size: new TextEncoder().encode(made.held).length, parts: 1 }) : undefined);
    await submitted(made);
    const follow = made.broadcasts.at(-1)?.frame;
    made.payments.decline(ws(made.phoneA), { type: "pay_decline", requestId: follow?.requestId ?? "" });
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: follow?.requestId, state: "declined" });
    expect(made.calls.at(-1)?.op).toBe("pay_end");
    expect(made.outcomes).toEqual([`error declined: The person declined paying on their device. ${WINDOW_CLOSES}`]);
  });

  it("tells the task only that the card went when words close a follow-up, and nothing was paid is not claimed", async () => {
    const made = world({ token: true });
    made.box = (op) => (op === "pay_again" ? done({ pay: PAY, size: new TextEncoder().encode(made.held).length, parts: 1 }) : undefined);
    await submitted(made);
    const follow = made.broadcasts.at(-1)?.frame;
    expect(follow).toMatchObject({ state: "open", follows: expect.any(String) });
    expect(made.payments.answeredInWords(RUN)).toBe(PAY_CLOSED_BY_WORDS_AFTER_CARD);
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: follow?.requestId, state: "declined" });
    expect(PAY_CLOSED_BY_WORDS_AFTER_CARD).not.toContain("Nothing was paid");
    // a declined payment never leaves the person told that the page stays open: the window ends with the task
    expect(PAY_CLOSED_BY_WORDS_AFTER_CARD).toContain(WINDOW_CLOSES);
    expect(PAY_CLOSED_BY_WORDS_AFTER_CARD).not.toContain("\u2014");
    await settled();
    // The task reads no outcome of its own: the words' line is relayed by the caller, and no decline error is read.
    expect(made.outcomes).toEqual([]);
  });
});

describe("a payment request across a restart", () => {
  const stored = (made: World): string =>
    JSON.stringify([...made.kept].map(([key, value]) => [key, ArrayBuffer.isView(value) ? [...(value as Uint8Array)] : value]));
  const approveAfter = async (made: World, requestId: string): Promise<void> => {
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId, action: "AAAA", approval: "BBBB" });
    await settled();
  };

  it("is still open after the object restarts, and the approval that comes then pays once", async () => {
    const made = world();
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    made.payments = made.build();
    // Before keys are read back the request is held for its task; once they are, it is open again with the same id.
    expect(made.payments.holds(asked.requestId)).toBe(true);
    made.payments.restore();
    expect(made.payments.syncFrames(false, 54).map((frame) => frame.type)).toEqual(["pay_stop", "pay"]);
    await approveAfter(made, asked.requestId);
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: asked.requestId, state: "paying" });
    expect(made.calls.filter((call) => call.op === "pay_start")).toHaveLength(1);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId: asked.requestId, ...stripeAnswer("succeeded") });
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: asked.requestId, state: "paid" });
    expect(made.outcomes.at(-1)).toContain(PAID);
    // Nothing is kept once it ended.
    expect(made.payments.holds(asked.requestId)).toBe(false);
    expect(JSON.stringify([...made.kept.keys()])).not.toContain(asked.requestId);
  });

  it("keeps nothing of the purchase in the clear: the merchant, the total and the page are sealed, the index says only where it stands", async () => {
    const made = world();
    await made.ask();
    const text = stored(made);
    expect(text).not.toContain("example.com");
    expect(holds(text, "2499")).toBe(false);
    expect(text).not.toContain("Place order");
    expect(text).toContain(RUN);
  });

  it("waits for keys after a restart without them: held for its task, read back when they come, lapsed by the alarm when they never do", async () => {
    const made = world();
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    made.locked = true;
    made.payments = made.build();
    made.payments.restore();
    expect(made.payments.holds(asked.requestId)).toBe(true);
    expect(made.payments.syncFrames(false, 54).map((frame) => frame.type)).toEqual(["pay_stop"]);
    made.locked = false;
    made.payments.restore();
    expect(made.payments.syncFrames(false, 54).map((frame) => frame.type)).toEqual(["pay_stop", "pay"]);

    const never = world();
    const lost = await never.ask();
    if (typeof lost !== "object" || !("requestId" in lost)) {
      throw new Error("no request");
    }
    never.locked = true;
    never.payments = never.build();
    expect(never.payments.alarm(Date.now())).toBeGreaterThan(Date.now());
    never.payments.alarm(Date.now() + PAY_REQUEST_MS + 1);
    await settled();
    expect(never.outcomes).toEqual([expect.stringContaining("didn't approve the payment in time")]);
    expect(never.payments.holds(lost.requestId)).toBe(false);
  });

  it("runs the second step again for a request the restart cut off after its approval, and pays no second time", async () => {
    const made = world();
    made.readGate = new Promise(() => undefined);
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: asked.requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "approved" });
    made.readGate = undefined;
    made.payments = made.build();
    made.payments.restore();
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: asked.requestId, state: "paying" });
    expect(made.calls.filter((call) => call.op === "pay_start")).toHaveLength(1);
  });

  it("keeps a request that was paying when the restart took its held request, so the device's answer still reaches the page, and fails it when none comes", async () => {
    const made = world();
    const requestId = await approved(made);
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "paying" });
    made.payments = made.build();
    made.payments.restore();
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId, state: "paying" });
    expect(made.calls.filter((call) => call.op === "pay_end")).toHaveLength(0);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") });
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId, state: "paid" });

    const silent = world();
    const quiet = await approved(silent);
    silent.payments = silent.build();
    silent.payments.restore();
    silent.timers.find((each) => each.ms === PAY_ANSWER_MS)?.run();
    await settled();
    expect(silent.broadcasts.at(-1)?.frame).toMatchObject({ requestId: quiet, state: "failed", reason: "outcome_unknown" });
    expect(silent.outcomes.at(-1)).toBe(MAYBE_PAID);
  });

  it("does not run the second step again when the copy kept is older than where the request got to", async () => {
    const made = world();
    let release: () => void = () => undefined;
    made.readGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: asked.requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    // No key is held when the held request goes to the device: the copy kept still says `approved`, the index says where it got to.
    made.locked = true;
    release();
    await settled();
    expect(statesOf(made).at(-1)).toBe("paying");
    expect(made.calls.filter((call) => call.op === "pay_start")).toHaveLength(1);
    made.locked = false;
    made.readGate = undefined;
    made.payments = made.build();
    made.payments.restore();
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: asked.requestId, state: "paying" });
    expect(made.calls.filter((call) => call.op === "pay_start")).toHaveLength(1);
  });

  it("ends an open request that was kept when payments were stopped meanwhile", async () => {
    const made = world();
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    made.payments = made.build();
    made.payments.setStop(true);
    made.payments.restore();
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: asked.requestId, state: "stopped" });
  });

  it("tells the task what is true of a request that may have paid and was never read back, and never that nothing was paid", async () => {
    const paying = world();
    await approved(paying);
    paying.locked = true;
    paying.payments = paying.build();
    const now = Date.now();
    paying.payments.alarm(now + PAY_REQUEST_MS + 1);
    paying.payments.alarm(now + PAY_REQUEST_MS + 2);
    await settled();
    expect(paying.outcomes).toEqual([MAYBE_PAID]);
    // The sealed request stays for the restore, which ends the box's payment and keeps the purchase when keys come.
    paying.locked = false;
    paying.payments.restore();
    await settled();
    expect(paying.broadcasts.at(-1)?.frame).toMatchObject({ state: "paying" });

    const waiting = world();
    waiting.readGate = new Promise(() => undefined);
    const asked = await waiting.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    await waiting.payments.approve(ws(waiting.phoneA), { type: "pay_approve", requestId: asked.requestId, action: "AAAA", approval: "BBBB" });
    waiting.locked = true;
    waiting.payments = waiting.build();
    waiting.payments.alarm(Date.now() + PAY_REQUEST_MS + 1);
    await settled();
    expect(waiting.outcomes).toHaveLength(1);
    expect(waiting.outcomes[0]).toContain("so nothing was paid");
    expect(waiting.outcomes[0]).toContain("Tell them in one line");
  });

  it("does not run the second step again for a request restored after payments were stopped", async () => {
    const made = world();
    made.readGate = new Promise(() => undefined);
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: asked.requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    made.readGate = undefined;
    made.payments = made.build();
    made.payments.setStop(true);
    made.payments.restore();
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: asked.requestId, state: "stopped" });
    expect(made.calls.filter((call) => call.op === "pay_start")).toHaveLength(0);
  });

  it("reads a sealed request back only for the id it was sealed for", async () => {
    const made = world({ token: true });
    const a = await made.ask();
    const b = await made.payments.ask(RUN, CONTROL, { ...READ, amount: 3000 }, () => undefined);
    if (typeof a !== "object" || !("requestId" in a) || typeof b !== "object" || !("requestId" in b)) {
      throw new Error("no request");
    }
    // Someone with the object's storage puts one request's blob under the other's key.
    made.kept.set(`pay.request.${a.requestId}`, made.kept.get(`pay.request.${b.requestId}`));
    made.payments = made.build();
    made.payments.restore();
    const back = made.payments.syncFrames(false, 67).filter((frame) => frame.type === "pay");
    expect(back.map((frame) => frame.requestId)).toEqual([b.requestId]);
  });

  it("lapses an open request by the object's alarm when no timer survived", async () => {
    const made = world();
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    made.payments = made.build();
    made.payments.restore();
    const now = Date.now();
    const next = made.payments.alarm(now);
    expect(next).toBeGreaterThan(now);
    expect(made.wakes.length).toBeGreaterThan(0);
    made.payments.alarm(now + PAY_REQUEST_MS + 1);
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: asked.requestId, state: "expired" });
    expect(made.outcomes.at(-1)).toContain("didn't approve the payment in time");
  });
});

describe("the task asks again about the checkout it already has a request for", () => {
  it("keeps the request the person is deciding on, with the box's new pending payment, and ends nothing", async () => {
    const made = world();
    const first = await made.ask();
    if (typeof first !== "object" || !("requestId" in first)) {
      throw new Error("no request");
    }
    const newPay = "B".repeat(22);
    made.box = (op) => (op === "pay_offer" ? done({ ...OFFER, pay: newPay }) : undefined);
    const again = await made.ask();
    expect(again).toEqual(first);
    // The person's devices hear it asked again (the same request, counted), so a sheet put away comes back.
    expect(statesOf(made)).toEqual(["open", "open"]);
    // The approval that comes now starts the new pending payment.
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: first.requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    expect(made.calls.find((call) => call.op === "pay_start")?.args).toMatchObject({ pay: newPay });
  });

  it("gives an approved request the box's new pending payment too, which its second step then starts", async () => {
    const made = world();
    made.readGate = new Promise(() => undefined);
    const first = await made.ask();
    if (typeof first !== "object" || !("requestId" in first)) {
      throw new Error("no request");
    }
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: first.requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    const newPay = "B".repeat(22);
    made.box = (op) => (op === "pay_offer" ? done({ ...OFFER, pay: newPay }) : undefined);
    expect(await made.ask()).toEqual(first);
    made.readGate = undefined;
    // (the read waited on the gate: let it go by building the step again from a restart, as the task's ask does not)
    made.payments = made.build();
    made.payments.restore();
    await settled();
    expect(made.calls.find((call) => call.op === "pay_start")?.args).toMatchObject({ pay: newPay });
  });

  it("ends the earlier request when the checkout is another's", async () => {
    // (the token world gives each request an id of its own)
    const made = world({ token: true });
    const first = await made.ask();
    if (typeof first !== "object" || !("requestId" in first)) {
      throw new Error("no request");
    }
    const other = await made.payments.ask(RUN, CONTROL, { ...READ, amount: 3000 }, () => undefined);
    expect(other).not.toEqual(first);
    expect(made.broadcasts.some((each) => each.frame.requestId === first.requestId && each.frame.state === "ended")).toBe(true);
  });
});

describe("a payment whose press the page never saw", () => {
  it("tells the task which it was, and shows the clients the reason they know", async () => {
    for (const [detail, line] of [
      ["not_pressed", ": the press never reached the page's button."],
      ["page_error", ": the page showed an error after the press."],
    ] as const) {
      const made = world();
      made.box = (op) => (op === "pay_start" ? { outcome: "failed", code: "no_request", detail } : undefined);
      await approved(made);
      expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "handed", reason: "no_request" });
      expect(made.outcomes[0]).toContain(line);
    }
    const plain = world();
    plain.box = (op) => (op === "pay_start" ? { outcome: "failed", code: "no_request" } : undefined);
    await approved(plain);
    expect(plain.outcomes[0]).toContain(": the page sent nothing to pay.");
  });
});

describe("a hand-over has an end", () => {
  const handed = async (): Promise<World> => {
    const made = world();
    made.box = (op) => (op === "pay_start" ? { outcome: "failed", code: "no_request" } : undefined);
    await approved(made);
    return made;
  };
  /** A payment that ends with the person's own step on the page: still a live purchase. */
  const onThePage = async (): Promise<World> => {
    const made = world();
    const requestId = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("requires_action") });
    await settled();
    return made;
  };

  it("marks no wait for a payment that ends handed over: the task is told, nothing runs a clock", async () => {
    const made = await handed();
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "handed", reason: "no_request" });
    expect(made.outcomes).toEqual([
      "The payment couldn't be made from their device: the page sent nothing to pay. Tell them in one line, and that they can ask you to try again, then end your reply.",
    ]);
    // The task is not marked as asking, so its next ask is a new purchase's and nothing waits `HANDED_MS`.
    expect(made.handOvers.count).toBe(0);
    expect(made.timers.find((each) => each.ms === HANDED_MS)).toBeUndefined();
    expect(made.wakes.some((at) => Math.abs(at - (Date.now() + HANDED_MS)) < 10_000)).toBe(false);
    made.payments.alarm(Date.now() + HANDED_MS + 1);
    expect(made.lapsed).toEqual([]);
  });

  it("does the same for a failed payment, whichever way the page went wrong, and tells the task not to pay again", async () => {
    const made = world();
    const requestId = await approved(made);
    made.payments.failedOnDevice(ws(made.phoneA), { type: "pay_failed", requestId, code: "outcome_unknown", sent: true });
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "failed" });
    expect(made.outcomes).toEqual([MAYBE_PAID]);
    expect(MAYBE_PAID).toContain("don't pay again");
    expect(made.handOvers.count).toBe(0);
    expect(made.timers.find((each) => each.ms === HANDED_MS)).toBeUndefined();
    for (const detail of ["not_pressed", "page_error"] as const) {
      const pressed = world();
      pressed.box = (op) => (op === "pay_start" ? { outcome: "failed", code: "no_request", detail } : undefined);
      await approved(pressed);
      await settled();
      expect(pressed.handOvers.count).toBe(0);
      expect(pressed.timers.find((each) => each.ms === HANDED_MS)).toBeUndefined();
    }
  });

  it("keeps the clock for a payment the person finishes on the page, which is not over", async () => {
    const made = await onThePage();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "handed", reason: "finish_on_page" });
    expect(made.handOvers.count).toBe(1);
    const timer = made.timers.find((each) => each.ms === HANDED_MS);
    expect(timer).toBeDefined();
    expect(made.wakes.some((at) => at > Date.now())).toBe(true);
    timer?.run();
    expect(made.lapsed).toEqual([RUN]);
  });

  it("lets the alarm end the page hand-over when the timer did not survive a restart", async () => {
    const made = await onThePage();
    made.payments = made.build();
    made.payments.restore();
    const now = Date.now();
    expect(made.payments.alarm(now)).toBeGreaterThan(now);
    expect(made.lapsed).toEqual([]);
    made.payments.alarm(now + HANDED_MS + 1);
    expect(made.lapsed).toEqual([RUN]);
    // Once.
    made.payments.alarm(now + HANDED_MS + 2);
    expect(made.lapsed).toEqual([RUN]);
  });

  it("is ended by the person taking the browser, the task ending, or their words", async () => {
    for (const end of [(p: Payments) => p.taken(RUN), (p: Payments) => p.taskEnded(RUN), (p: Payments) => void p.answeredInWords(RUN)]) {
      const made = await onThePage();
      end(made.payments);
      made.timers.find((each) => each.ms === HANDED_MS)?.run();
      made.payments.alarm(Date.now() + HANDED_MS + 1);
      expect(made.lapsed).toEqual([]);
    }
  });

  it("opens a new request for the run's next ask, never reaching back into the one that ended", async () => {
    const made = await handed();
    await settled();
    expect(made.payments.asking(RUN)).toBe(false);
    await made.ask();
    await settled();
    expect(made.payments.asking(RUN)).toBe(true);
    expect(made.handOvers.count).toBe(0);
  });
});

// owner-pay-5, defect 2, and owner-pay-8 (k5): a purchase belongs to the person, not to the task that made it. A task read "The payment went through", pressed pay once
// more on the page that still showed the form, and a second request opened (its sheet asked the person to pay again). Then the task that paid ended, a
// conversation turn read its report and started a second task, which opened a second request at the same shop for the same total: the guard was a note keyed
// to the run that paid, deleted when that run ended. Now one check reads the requests and the purchases kept sealed, whatever run asks.
describe("a purchase that went through stands in the way of a repeat, whatever run asks", () => {
  const secondRun = "run-8";
  async function paid(made: World = world()): Promise<World> {
    const requestId = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") });
    await settled();
    expect(statesOf(made).at(-1)).toBe("paid");
    return made;
  }
  /** What a repeat must leave alone: the box, every device and the companions, and no task marked as asking. */
  const watch = (made: World) => ({ calls: made.calls.length, broadcasts: made.broadcasts.length, companions: made.companions.length });
  function leftAlone(made: World, before: ReturnType<typeof watch>, run: string): void {
    expect(made.calls).toHaveLength(before.calls);
    expect(made.broadcasts).toHaveLength(before.broadcasts);
    expect(made.companions).toHaveLength(before.companions);
    expect(made.payments.asking(run)).toBe(false);
    expect(made.handOvers.count).toBe(0);
  }
  const opens = { requestId: expect.any(String) };
  const ask = (made: World, run: string, read = READ, again = false) => made.payments.ask(run, CONTROL, read, () => undefined, again);
  /** What a held repeat answers: how the purchase stands. */
  const heldAs = (of: string, more: object = {}) => ({ held: expect.objectContaining({ of, ...more }) });
  const logged = (of: string, run: string) => JSON.stringify({ event: "box.pay", step: "already_paid", of, run });

  it("answers a second ask at the checkout that just paid with `paid`: no request, no offer to the box, nothing for the person's devices", async () => {
    const made = await paid();
    const before = watch(made);
    expect(await made.ask()).toMatchObject(heldAs("paid"));
    await settled();
    leftAlone(made, before, RUN);
    expect(made.payments.syncFrames(false, 54).map((frame) => frame.type)).toEqual(["pay_stop"]);
    // and the task reads one outcome only: its own
    expect(made.outcomes).toHaveLength(1);
    expect(made.logs).toContain(logged("paid", "same"));
  });

  // The k5 replay: the run that paid ended 6 s after it paid, and a second run asked at once.
  it("holds a second task's ask once the task that paid has ended: `paid`, no request, nothing for any device", async () => {
    const made = await paid();
    made.payments.taskEnded(RUN);
    made.starts.set(secondRun, 10);
    const before = watch(made);
    expect(await ask(made, secondRun)).toMatchObject(heldAs("paid"));
    await settled();
    leftAlone(made, before, secondRun);
    expect(made.logs).toContain(logged("paid", "other"));
    // a run no message of the person's started (a report's turn) is held the same
    made.starts.delete(secondRun);
    expect(await ask(made, secondRun)).toMatchObject(heldAs("paid"));
    leftAlone(made, before, secondRun);
  });

  // owner-pay-9: a message that only says the purchase again is not a clear ask for a second one. Nothing the person writes lifts the hold by itself: the task, which reads
  // their words, attests with `again`, and only once a message of theirs newer than the purchase started the run or was written to it.
  it("is lifted by the task's `again` once a message of the person's newer than the purchase is in the run, and by nothing else", async () => {
    const made = await paid();
    made.payments.taskEnded(RUN);
    // a newer message started the run: still held, but the task is told it may lift it
    made.starts.set(secondRun, 11);
    const told = await ask(made, secondRun);
    expect(told).toMatchObject(heldAs("paid", { again: true }));
    expect(made.logs).toContain(logged("paid", "other"));
    // and lifts it when it says so
    expect(await ask(made, secondRun, READ, true)).toMatchObject(opens);
    // the message the purchase answered, or an older one, is not asking again: `again` lifts nothing and the task is not told it may
    for (const seq of [9, 10]) {
      const older = await paid();
      older.starts.set(secondRun, seq);
      expect(await ask(older, secondRun)).toMatchObject(heldAs("paid", { again: false }));
      expect(await ask(older, secondRun, READ, true)).toMatchObject(heldAs("paid", { again: false }));
    }
    // no message of the person's started it (a report's turn): `again` lifts nothing
    const none = await paid();
    none.payments.taskEnded(RUN);
    expect(await ask(none, secondRun, READ, true)).toMatchObject(heldAs("paid"));
    // or the person spoke to a run that an older message started
    const spoken = await paid();
    spoken.starts.set(secondRun, 3);
    expect(await ask(spoken, secondRun)).toMatchObject(heldAs("paid", { again: false }));
    spoken.payments.spoke(secondRun, 11);
    expect(await ask(spoken, secondRun)).toMatchObject(heldAs("paid", { again: true }));
    expect(await ask(spoken, secondRun, READ, true)).toMatchObject(opens);
    // what ends or changes the task is not the person asking
    for (const end of [(p: Payments) => p.taskEnded(RUN), (p: Payments) => p.taken(RUN), (p: Payments) => void p.answeredInWords(RUN)]) {
      const ended = await paid();
      end(ended.payments);
      expect(await ended.ask()).toMatchObject(heldAs("paid"));
    }
  });

  it("tells how long ago a purchase ended and what it was, from the purchase itself", async () => {
    const made = await paid();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 90 * 60_000);
    try {
      const told = await ask(made, secondRun);
      expect(told).toMatchObject(heldAs("paid", { merchant: "example.com", amount: READ.amount, currency: READ.currency }));
      const held = typeof told === "object" && "held" in told ? told.held : undefined;
      expect(held?.agoMs).toBeGreaterThanOrEqual(89 * 60_000);
      expect(held?.agoMs).toBeLessThanOrEqual(91 * 60_000);
    } finally {
      clock.mockRestore();
    }
  });

  it("holds a repeat while the purchase is on its way, and when its outcome is unknown, and says which: nothing opens", async () => {
    const paying = world();
    await approved(paying);
    paying.starts.set(secondRun, 10);
    const before = watch(paying);
    expect(await ask(paying, secondRun)).toMatchObject(heldAs("paying", { again: false }));
    leftAlone(paying, before, secondRun);
    expect(paying.logs).toContain(logged("paying", "other"));
    const unknown = world();
    const requestId = await approved(unknown);
    unknown.payments.failedOnDevice(ws(unknown.phoneA), { type: "pay_failed", requestId, code: "outcome_unknown", sent: true });
    await settled();
    unknown.starts.set(secondRun, 10);
    const afterwards = watch(unknown);
    expect(await ask(unknown, secondRun)).toMatchObject(heldAs("unknown"));
    leftAlone(unknown, afterwards, secondRun);
    expect(unknown.logs).toContain(logged("unknown", "other"));
    // a newer message of the person's lifts it only through the task's `again`
    unknown.starts.set(secondRun, 11);
    expect(await ask(unknown, secondRun)).toMatchObject(heldAs("unknown", { again: true }));
    expect(await ask(unknown, secondRun, READ, true)).toMatchObject(opens);
  });

  it("counts a card that only went to a token processor as maybe paid (the shop may still decline it), and a payment that ended any other way as none", async () => {
    const token = world({ token: true });
    const requestId = await approved(token);
    await token.payments.answer(ws(token.phoneA), { type: "pay_answer", requestId, ...sessionAnswer });
    await settled();
    // the follow-up is the box's to watch for; with none, the first request ended `submitted`
    expect(statesOf(token).at(-1)).toBe("submitted");
    token.starts.set(secondRun, 10);
    expect(await ask(token, secondRun)).toMatchObject(heldAs("submitted"));
    expect(token.logs).toContain(logged("submitted", "other"));
    const declined = world();
    const asked = await declined.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    declined.payments.decline(ws(declined.phoneA), { type: "pay_decline", requestId: asked.requestId });
    await settled();
    declined.starts.set(secondRun, 10);
    expect(await ask(declined, secondRun)).toMatchObject(opens);
  });

  // The restart: the object's memory is gone, the purchase kept sealed is not.
  it("holds a repeat after a restart, from the purchase kept sealed", async () => {
    const made = await paid();
    expect(made.stored).toHaveLength(1);
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 60_000);
    try {
      const restarted = made.build();
      restarted.restore();
      const before = watch(made);
      expect(await restarted.ask(secondRun, CONTROL, READ, () => undefined)).toMatchObject(heldAs("paid"));
      expect(await restarted.ask(RUN, CONTROL, READ, () => undefined)).toMatchObject(heldAs("paid"));
      expect(made.calls).toHaveLength(before.calls);
      expect(made.broadcasts).toHaveLength(before.broadcasts);
      // and the task's `again`, after a newer message of the person's, lifts it there too
      made.starts.set(secondRun, 11);
      expect(await restarted.ask(secondRun, CONTROL, READ, () => undefined)).toMatchObject(heldAs("paid", { again: true }));
      expect(await restarted.ask(secondRun, CONTROL, READ, () => undefined, true)).toMatchObject(opens);
    } finally {
      clock.mockRestore();
    }
  });

  it("holds a repeat after a restart while the purchase was on its way, from the request kept sealed", async () => {
    const made = world();
    await approved(made);
    const restarted = made.build();
    restarted.restore();
    made.starts.set(secondRun, 10);
    expect(await restarted.ask(secondRun, CONTROL, READ, () => undefined)).toMatchObject({ held: expect.objectContaining({ again: false }) });
  });

  it("holds for a day and no longer", async () => {
    const made = await paid();
    made.starts.set(secondRun, 10);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + REPEAT_WINDOW_MS - 1_000);
    try {
      expect(await ask(made, secondRun)).toMatchObject(heldAs("paid"));
      clock.mockReturnValue(now + REPEAT_WINDOW_MS + 1_000);
      expect(await ask(made, secondRun)).toMatchObject(opens);
    } finally {
      clock.mockRestore();
    }
  });

  it("holds a repeat after the person finished a bank's check on the page: the card went, and the checkout asks again", async () => {
    const made = world();
    const requestId = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("requires_action") });
    await settled();
    expect(statesOf(made).at(-1)).toBe("handed");
    made.starts.set(secondRun, 10);
    expect(await ask(made, secondRun)).toMatchObject(heldAs("unknown"));
    expect(made.stored.at(-1)?.state).toBe("handed.finish_on_page");
    // a restart finds it kept too
    const restarted = made.build();
    expect(await restarted.ask(secondRun, CONTROL, READ, () => undefined)).toMatchObject(heldAs("unknown"));
  });

  // owner-pay-9 (1): a request that still waits on the person's approval is told as that, never as a payment someone is checking.
  it("tells a second task that another task's request for the same purchase waits on the person's approval, and that one they approved is on its way, and no message lifts it", async () => {
    const waiting = world();
    const opened = await waiting.ask();
    expect(opened).toMatchObject(opens);
    waiting.starts.set(secondRun, 10);
    const before = watch(waiting);
    expect(await ask(waiting, secondRun)).toMatchObject(heldAs("waiting", { merchant: "example.com", amount: READ.amount, again: false }));
    leftAlone(waiting, before, secondRun);
    // the run that asked is not held by its own request: it is the same request asked again
    expect(await waiting.ask()).toMatchObject(opens);
    // a message newer than the request was opened lifts nothing: it waits for them still
    waiting.starts.set(secondRun, 11);
    expect(await ask(waiting, secondRun)).toMatchObject(heldAs("waiting", { again: false }));
    expect(await ask(waiting, secondRun, READ, true)).toMatchObject(heldAs("waiting", { again: false }));
    // approved on their device, it is on its way
    const approvedOne = world();
    await approved(approvedOne);
    approvedOne.starts.set(secondRun, 11);
    expect(await ask(approvedOne, secondRun, READ, true)).toMatchObject(heldAs("paying", { again: false }));
  });

  // The site's own card goes through the approval desk, not the card store: another task's card that waits on the person is the same order, told as waiting.
  // review-1807 N1: a read with no card up is told as another task being at the checkout, never as a payment waiting on the person.
  it("tells a task that another task is at the same checkout with no approval card up as that, and an unreadable purchase without naming this shop", async () => {
    const made = world();
    made.cards = [{ run: "run_other", merchant: "example.com", amount: READ.amount, currency: "USD", state: "reading" }];
    expect(await ask(made, secondRun)).toMatchObject(heldAs("reading", { merchant: "example.com", again: false }));
    // a purchase kept in the day that could not be opened holds every shop, and names none
    const unread = world();
    unread.unreadable = 1;
    const held = await ask(unread, secondRun);
    expect(held).toMatchObject(heldAs("unknown"));
    expect(held).not.toMatchObject({ held: expect.objectContaining({ merchant: expect.anything() }) });
  });

  it("tells a task that another task has the same purchase up for approval with the site's own card that it waits, and that one they approved is on its way, whatever they wrote", async () => {
    const made = world();
    made.cards = [{ run: "run_other", merchant: "example.com", amount: READ.amount, currency: "USD", state: "open" }];
    made.starts.set(secondRun, 10);
    const before = watch(made);
    expect(await ask(made, secondRun)).toMatchObject(heldAs("waiting", { merchant: "example.com", amount: READ.amount, again: false }));
    leftAlone(made, before, secondRun);
    // a message of the person's and the task's say that they asked for another lifts nothing: it waits for them still
    made.starts.set(secondRun, 11);
    expect(await ask(made, secondRun, READ, true)).toMatchObject(heldAs("waiting", { again: false }));
    made.cards = [{ run: "run_other", merchant: "example.com", amount: READ.amount, currency: "USD", state: "approved" }];
    expect(await ask(made, secondRun, READ, true)).toMatchObject(heldAs("paying", { again: false }));
    // a different total or shop is a different order
    for (const other of [
      { amount: READ.amount + 1, merchant: "example.com" },
      { amount: READ.amount, merchant: "other.example" },
    ]) {
      const apart = world();
      apart.cards = [{ run: "run_other", currency: "USD", state: "open", ...other }];
      expect(await ask(apart, secondRun)).toMatchObject(opens);
    }
    // the task's own card is not a repeat of itself
    const own = world();
    own.cards = [{ run: secondRun, merchant: "example.com", amount: READ.amount, currency: "USD", state: "open" }];
    expect(await ask(own, secondRun)).toMatchObject(opens);
  });

  it("keeps the purchase sealed before the request is let go of: a restart while the page is being read still finds it", async () => {
    const made = world();
    let release: () => void = () => undefined;
    made.pageGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requestId = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") });
    await settled();
    expect(made.stored).toHaveLength(0);
    const restarted = made.build();
    restarted.restore();
    made.starts.set(secondRun, 10);
    expect(await restarted.ask(secondRun, CONTROL, READ, () => undefined)).toMatchObject({ held: expect.objectContaining({ again: false }) });
    release();
    await settled();
    expect(made.stored).toHaveLength(1);
  });

  it("keeps the purchase even when the box can't say what the page shows", async () => {
    const made = world();
    made.pageFails = true;
    const requestId = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") }).catch(() => undefined);
    await settled();
    expect(made.stored.map((each) => each.state)).toEqual(["paid"]);
  });

  it("holds a repeat while a purchase kept in the day can't be opened, whatever it was", async () => {
    const made = world();
    made.unreadable = 1;
    made.starts.set(secondRun, 11);
    expect(await ask(made, secondRun)).toMatchObject(heldAs("unknown", { again: false }));
    expect(await ask(made, secondRun, READ, true)).toMatchObject(heldAs("unknown"));
    expect(made.logs).toContain(logged("unknown", "other"));
    made.unreadable = 0;
    expect(await ask(made, secondRun)).toMatchObject(opens);
  });

  it("lets a different purchase through: another total or currency at the same shop, or another shop", async () => {
    const made = await paid();
    made.starts.set(secondRun, 10);
    expect(await ask(made, secondRun, { ...READ, amount: 999 })).toMatchObject(opens);
    const again = await paid();
    again.starts.set(secondRun, 10);
    expect(await ask(again, secondRun, { ...READ, currency: "EUR" })).toMatchObject(opens);
    const elsewhere = await paid();
    elsewhere.starts.set(secondRun, 10);
    elsewhere.box = (op) => (op === "pay_offer" ? done({ ...OFFER, top: "https://shop.example.org" }) : undefined);
    expect(await ask(elsewhere, secondRun, { ...READ, top: "https://shop.example.org" })).toMatchObject(opens);
  });

  // owner-pay-9 (2): a different total, or a different shop, is a different purchase: nothing is held and the task is not told of the other one.
  it("tells the task nothing of a purchase at another total or shop, whatever it says", async () => {
    const made = await paid();
    made.starts.set(secondRun, 11);
    expect(made.payments.repeatAt(secondRun, "example.com", { amount: READ.amount * 2, currency: READ.currency }, true)).toBeUndefined();
    expect(made.payments.repeatAt(secondRun, "other-shop.example", { amount: READ.amount, currency: READ.currency })).toBeUndefined();
  });

  // review-1820: a second payment is told to, and approved by, only the builds that show it as one (client protocol, rule 1001).
  it("tells a request that repeats an earlier purchase to builds at 177 or more alone, and refuses its approval from an older one", async () => {
    const made = world();
    made.occurrences.set(RUN, { routine: "oat-milk", due: Date.now() - 1000 });
    await paid(made);
    made.payments.taskEnded(RUN);
    made.occurrences.set(secondRun, { routine: "oat-milk", due: Date.now() + 60_000 });
    const asked = await ask(made, secondRun);
    expect(asked).toMatchObject({ requestId: expect.any(String) });
    const requestId = (asked as { requestId: string }).requestId;
    // told to the builds that show it, and to no older one; a companion that approves nothing is told it waits, as for any request
    expect(made.broadcasts.at(-1)).toMatchObject({ minor: 177, frame: { state: "open", repeat: expect.any(Number) } });
    expect(made.companions.at(-1)).toMatchObject({ requestId, state: "open" });
    expect(made.payments.syncFrames(false, 176).map((frame) => frame.type)).toEqual(["pay_stop"]);
    expect(made.payments.syncFrames(false, 177).map((frame) => frame.type)).toEqual(["pay_stop", "pay"]);
    // an approval from an older build is refused, and the request stays open for a build that shows it
    made.minor = 176;
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId, action: "AAAA", approval: "BBBB" });
    expect(made.phoneA.sent.at(-1)).toEqual({ type: "pay_refused", requestId, code: "update_needed" });
    expect(made.broadcasts.at(-1)?.frame.state).toBe("open");
    made.minor = 177;
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    expect(made.broadcasts.some((each) => each.frame.state === "approved")).toBe(true);
  });

  // review-1820: where the only device connected is too old to show a second payment, nothing opens to wait and expire unseen.
  it("tells the task to have the person update when a second payment's only connected device is an older build, and opens nothing", async () => {
    const made = world();
    made.occurrences.set(RUN, { routine: "oat-milk", due: Date.now() - 1000 });
    await paid(made);
    made.payments.taskEnded(RUN);
    made.occurrences.set(secondRun, { routine: "oat-milk", due: Date.now() + 60_000 });
    made.olderOnly = true;
    const before = watch(made);
    expect(await ask(made, secondRun)).toBe("update_needed");
    await settled();
    leftAlone(made, before, secondRun);
    expect(made.logs).toContain(JSON.stringify({ event: "box.pay", step: "update_needed" }));
    // a newer device connects, the task asks again: the request opens and is told to it
    made.olderOnly = false;
    expect(await ask(made, secondRun)).toMatchObject(opens);
    expect(made.broadcasts.at(-1)).toMatchObject({ minor: 177, frame: { state: "open", repeat: expect.any(Number) } });
  });

  it("opens a first payment for an older build as before: only a second payment needs the newer one", async () => {
    const made = world();
    made.olderOnly = true;
    expect(await made.ask()).toMatchObject(opens);
    expect(made.broadcasts.at(-1)?.frame).not.toHaveProperty("repeat");
  });

  // A daily routine buying the same thing: the person signed the routine and its schedule, so each scheduled occurrence is their asking for its own day, for what
  // that routine's earlier occurrences bought.
  it("lets a routine's next occurrence buy what its last one bought, and holds a retry within the same occurrence", async () => {
    const made = world();
    // the routine's occurrence of yesterday bought it
    made.occurrences.set(RUN, { routine: "oat-milk", due: Date.now() - 1000 });
    await paid(made);
    made.payments.taskEnded(RUN);
    const bought = Date.now();
    // a run no message of the person's started and no routine did: held
    expect(await ask(made, secondRun)).toMatchObject(heldAs("paid"));
    // the occurrence that bought it (due before the purchase ended), asking again: held
    made.occurrences.set(secondRun, { routine: "oat-milk", due: bought - 60_000 });
    expect(await ask(made, secondRun)).toMatchObject(heldAs("paid"));
    // another routine's occurrence is no say for this routine's day: held
    made.occurrences.set(secondRun, { routine: "other", due: bought + 60_000 });
    expect(await ask(made, secondRun)).toMatchObject(heldAs("paid"));
    // the routine's next occurrence, due after the purchase ended: theirs to ask, and the request says it repeats the purchase
    made.occurrences.set(secondRun, { routine: "oat-milk", due: bought + 60_000 });
    expect(await ask(made, secondRun)).toMatchObject(opens);
    expect(made.logs).toContain(JSON.stringify({ event: "box.pay", step: "repeat_lifted", by: "occurrence" }));
    expect(made.logs).toContain(JSON.stringify({ event: "box.pay", step: "opened", recogniser: "stripe", repeat: true }));
    // every device is told it from what the server knows: the frame carries when the earlier purchase ended, and a first request carries none
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "open", repeat: expect.any(Number) });
    expect(made.broadcasts.find((each) => each.frame.state === "open")?.frame).not.toHaveProperty("repeat");
    // and the same from the purchase kept sealed, after a restart
    const restarted = world();
    restarted.stored.push({
      runId: RUN,
      merchant: "example.com",
      amount: READ.amount,
      currency: READ.currency,
      state: "paid",
      at: bought,
      afterSeq: 10,
      routine: "oat-milk",
    });
    expect(await ask(restarted, secondRun)).toMatchObject(heldAs("paid"));
    restarted.occurrences.set(secondRun, { routine: "oat-milk", due: bought + 60_000 });
    expect(await ask(restarted, secondRun)).toMatchObject(opens);
    // a purchase the person made in the chat is not the routine's to repeat: held, whatever the routine's occurrence is
    const chat = world();
    chat.stored.push({ runId: RUN, merchant: "example.com", amount: READ.amount, currency: READ.currency, state: "paid", at: bought, afterSeq: 10 });
    chat.occurrences.set(secondRun, { routine: "oat-milk", due: bought + 60_000 });
    expect(await ask(chat, secondRun)).toMatchObject(heldAs("paid"));
    // a purchase whose end is not known (it can't be opened) is not lifted by it
    const unread = world();
    unread.unreadable = 1;
    unread.occurrences.set(secondRun, { routine: "oat-milk", due: bought + 60_000 });
    expect(await ask(unread, secondRun)).toMatchObject(heldAs("unknown"));
  });

  // review-1807 finding 1: a run now (a tap on Run now, or the model's `sylo schedule run`) is no scheduled occurrence: `occurrenceOf` reads none for it.
  it("holds a run now a minute after the purchase, as it holds any task", async () => {
    const made = world();
    made.occurrences.set(RUN, { routine: "oat-milk", due: Date.now() - 1000 });
    await paid(made);
    made.payments.taskEnded(RUN);
    // a run now has no entry in `occurrences` (the routines read none for a 'now' row), so a minute later it is a task like any other
    expect(await ask(made, secondRun)).toMatchObject(heldAs("paid"));
    const kept = world();
    kept.stored.push({
      runId: RUN,
      merchant: "example.com",
      amount: READ.amount,
      currency: READ.currency,
      state: "paid",
      at: Date.now() - 60_000,
      afterSeq: 10,
      routine: "oat-milk",
    });
    expect(await ask(kept, secondRun)).toMatchObject(heldAs("paid"));
  });

  // review-1807 finding 3: two tasks reach one checkout together; the box's offer is a round trip, so the second reads the first's request after it.
  it("opens one request when two tasks reach the same checkout together, and holds the other, ending its offer", async () => {
    const made = world();
    made.starts.set(secondRun, 10);
    const both = await Promise.all([ask(made, RUN), ask(made, secondRun)]);
    expect(both.filter((each) => typeof each === "object" && "requestId" in each)).toHaveLength(1);
    expect(both.filter((each) => typeof each === "object" && "held" in each)).toHaveLength(1);
    expect(both.find((each) => typeof each === "object" && "held" in each)).toMatchObject(heldAs("waiting", { again: false }));
    expect(statesOf(made)).toEqual(["open"]);
  });

  // review-1807 finding 6: the seq a message must pass is the one the purchase ended at; until it is read, or for good when it cannot be, nothing is lifted.
  it("lifts nothing for a purchase whose end seq has not been read, or cannot be", async () => {
    const made = world();
    made.seqFails = true;
    await paid(made);
    made.payments.taskEnded(RUN);
    made.starts.set(secondRun, 11);
    expect(await ask(made, secondRun, READ, true)).toMatchObject(heldAs("paid", { again: false }));
  });

  // review-1807 finding 8: a purchase that could not be kept sealed still holds the shop.
  it("keeps holding a purchase that could not be kept sealed, in memory", async () => {
    const made = world();
    made.recordFails = true;
    await paid(made);
    made.payments.taskEnded(RUN);
    expect(await ask(made, secondRun)).toMatchObject(heldAs("paid"));
  });

  // A purchase with the shop's own card is the same order as one with a card typed: the guard keys on the purchase, whatever it was paid with.
  it("holds a repeat of a purchase made with the shop's own card: kept as submitted, or cut off", async () => {
    const repeatOf = (state: string) => {
      const made = world();
      made.stored.push({ runId: RUN, merchant: "example.com", amount: READ.amount, currency: READ.currency, state, at: Date.now(), afterSeq: 10 });
      made.starts.set(secondRun, 10);
      return made.payments.repeatAt(secondRun, "example.com", READ);
    };
    expect(repeatOf("submitted")).toMatchObject({ of: "submitted", merchant: "example.com", amount: READ.amount });
    expect(repeatOf("failed.outcome_unknown")).toMatchObject({ of: "unknown" });
    // held at the press: nothing was pressed, so nothing stands in the way
    expect(repeatOf("failed")).toBeUndefined();
  });

  it("says a page that reads nothing certain at the shop the person paid at is the page that paid", async () => {
    const made = await paid();
    made.payments.taskEnded(RUN);
    made.starts.set(secondRun, 10);
    expect(made.payments.repeatAt(secondRun, "example.com")).toMatchObject({ of: "paid", merchant: "example.com", amount: READ.amount });
    // at another shop it is not: the page it reads is not the one that paid, and an unreadable page names no shop
    expect(made.payments.repeatAt(secondRun, "another-shop.example")).toBeUndefined();
    expect(made.payments.repeatAt(secondRun, undefined)).toBeUndefined();
    // a page with no certain total is not a purchase the task can ask for another of: nothing lifts it, whatever the person has written since
    made.starts.set(secondRun, 11);
    expect(made.payments.repeatAt(secondRun, "example.com", undefined, true)).toMatchObject({ of: "paid", again: false });
  });
});

// owner-pay-5, defect 2 and the re-pair: the person removed the Chrome's device and paired another while a task of that Chrome waited on a payment card. The card
// ended with the Chrome's session and nothing told the task, which stayed on "Needs you: Take control" with the card gone, and was offered every new ask as the
// job that waits on a tap.
describe("a task whose browser went for good while it waited on a payment card is told", () => {
  it("reads that the request closed and nothing was paid, when its browser went and it goes on", async () => {
    const made = world();
    const asked = await made.ask();
    expect(typeof asked).toBe("object");
    made.payments.taskEnded(RUN, true);
    await settled();
    expect(statesOf(made).at(-1)).toBe("ended");
    expect(made.outcomes).toEqual([BROWSER_GONE]);
    expect(made.payments.asking(RUN)).toBe(false);
    expect(made.payments.syncFrames(false, 54).map((frame) => frame.type)).toEqual(["pay_stop"]);
  });

  it("tells an approved request that had not reached the box the same, and leaves one already paying to its end", async () => {
    const approvedOne = world();
    approvedOne.readGate = new Promise(() => undefined);
    const asked = await approvedOne.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    void approvedOne.payments.approve(ws(approvedOne.phoneA), { type: "pay_approve", requestId: asked.requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    expect(statesOf(approvedOne).at(-1)).toBe("approved");
    approvedOne.payments.taskEnded(RUN, true);
    await settled();
    expect(approvedOne.outcomes).toEqual([BROWSER_GONE]);
    const paying = world();
    await approved(paying);
    expect(statesOf(paying).at(-1)).toBe("paying");
    paying.payments.taskEnded(RUN, true);
    await settled();
    expect(statesOf(paying).at(-1)).toBe("paying");
    expect(paying.outcomes).toEqual([]);
  });

  it("tells a follow-up's task that its card had already gone, not that nothing was paid", async () => {
    const made = world({ token: true });
    const second = JSON.stringify({
      method: "POST",
      url: TOKEN.url,
      headers: [["content-type", "application/json"]],
      body: encodeBase64url(new TextEncoder().encode(TOKEN.body)),
    });
    made.box = (op) => {
      if (op === "pay_again") {
        made.held = second;
        return done({ pay: PAY, size: new TextEncoder().encode(second).length, parts: 1 });
      }
      return undefined;
    };
    const first = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId: first, ...sessionAnswer });
    await settled();
    made.payments.taskEnded(RUN, true);
    await settled();
    expect(made.outcomes).toEqual([BROWSER_GONE_AFTER_CARD]);
    expect(BROWSER_GONE_AFTER_CARD).not.toContain("nothing was paid");
  });

  it("tells nothing when the task itself ended, or when a new ask of the run replaced the open one", async () => {
    const ended = world();
    await ended.ask();
    ended.payments.taskEnded(RUN);
    await settled();
    expect(statesOf(ended).at(-1)).toBe("ended");
    expect(ended.outcomes).toEqual([]);
    const replaced = world();
    await replaced.ask();
    await replaced.ask();
    await settled();
    expect(replaced.outcomes).toEqual([]);
  });

  it("keeps the memo of a purchase that went through when the browser goes: the task that paid is still not asked to pay again", async () => {
    const made = world();
    const requestId = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") });
    await settled();
    made.payments.taskEnded(RUN, true);
    expect(await made.ask()).toMatchObject({ held: { of: "paid" } });
  });
});

// pay-diag-7, defect 1 (k2): the task offers again at the checkout it already has a request for, and no device heard anything, so a request the person had
// put away (or never saw) stayed silent. The request is the edge's one record, and "asked again" is a change of it every device hears and a sync replays.
describe("the task asks again at the same checkout", () => {
  it("tells every device the same request is being asked again, counted, and the first frame says nothing of a count", async () => {
    const made = world();
    const first = await made.ask();
    if (typeof first !== "object" || !("requestId" in first)) {
      throw new Error("no request");
    }
    expect(made.broadcasts[0]?.frame).not.toHaveProperty("asked");
    const again = await made.ask();
    expect(again).toEqual(first);
    const third = await made.ask();
    expect(third).toEqual(first);
    expect(made.broadcasts.map((each) => [each.frame.requestId, each.frame.state, (each.frame as { asked?: number }).asked])).toEqual([
      [first.requestId, "open", undefined],
      [first.requestId, "open", 2],
      [first.requestId, "open", 3],
    ]);
    // a companion hears it as well, and a device that connects later is told the count
    expect(made.companions).toHaveLength(3);
    expect(made.payments.syncFrames(false, 160).at(-1)).toMatchObject({ type: "pay", requestId: first.requestId, asked: 3 });
  });

  it("counts an approved request's asks too", async () => {
    const made = world();
    made.readGate = new Promise(() => undefined);
    const first = await made.ask();
    if (typeof first !== "object" || !("requestId" in first)) {
      throw new Error("no request");
    }
    void made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: first.requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    await made.ask();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "approved", asked: 2 });
  });

  it("keeps the count across a restart, and goes on from it, never back to a number a device already deferred at", async () => {
    const made = world();
    const first = await made.ask();
    if (typeof first !== "object" || !("requestId" in first)) {
      throw new Error("no request");
    }
    await made.ask();
    const restarted = made.build();
    restarted.restore();
    expect(restarted.syncFrames(false, 160).at(-1)).toMatchObject({ requestId: first.requestId, asked: 2 });
    made.payments = restarted;
    await made.ask();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: first.requestId, asked: 3 });
  });

  it("does not count another checkout, which is a new request, and never touches another run's request", async () => {
    const made = world({ token: true });
    const first = await made.ask();
    if (typeof first !== "object" || !("requestId" in first)) {
      throw new Error("no request");
    }
    const other = await made.payments.ask(RUN, CONTROL, { ...READ, amount: 3000 }, () => undefined);
    expect(other).not.toEqual(first);
    expect(made.broadcasts.at(-1)?.frame).not.toHaveProperty("asked");
    const elsewhere = await made.payments.ask("run-other", CONTROL, READ, () => undefined);
    expect(elsewhere).not.toEqual(other);
    expect(made.broadcasts.filter((each) => each.frame.requestId === (other as { requestId: string }).requestId && each.frame.state === "open")).toHaveLength(
      1,
    );
  });
});

// pay-diag-7, defect 3: Chrome killed mid-pay held the card for the 10-minute session. The link is a precondition of a pending decision: when it drops, the request
// says so at once and ends within `PAY_LINK_GRACE_MS`, and the task reads `BROWSER_GONE`.
describe("the Chrome link dropping while a request waits on the person", () => {
  const graceTimer = (made: World) => made.timers.find((each) => each.ms === PAY_LINK_GRACE_MS);

  it("tells the devices the link is away at once, and ends the request `ended` once the grace passes, the task reading it closed", async () => {
    const made = world();
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    expect(PAY_LINK_GRACE_MS).toBeGreaterThanOrEqual(15_000);
    expect(PAY_LINK_GRACE_MS).toBeLessThanOrEqual(30_000);
    made.payments.linkAway(RUN);
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: asked.requestId, state: "open", link: "away" });
    expect(made.payments.syncFrames(false, 160).at(-1)).toMatchObject({ link: "away" });
    expect(made.outcomes).toEqual([]);
    graceTimer(made)?.run();
    await settled();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "ended" });
    expect(made.outcomes).toEqual([BROWSER_GONE]);
    expect(made.payments.asking(RUN)).toBe(false);
  });

  it("does the same for an approved request that had not reached the box, and a second drop does not start a second clock", async () => {
    const made = world();
    made.readGate = new Promise(() => undefined);
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    void made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: asked.requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    made.payments.linkAway(RUN);
    made.payments.linkAway(RUN);
    expect(made.timers.filter((each) => each.ms === PAY_LINK_GRACE_MS)).toHaveLength(1);
    graceTimer(made)?.run();
    await settled();
    expect(made.outcomes).toEqual([BROWSER_GONE]);
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ state: "ended" });
  });

  it("leaves a request already paying to its own end: it may have sent the card, so no clock ends it", async () => {
    const made = world();
    await approved(made);
    expect(statesOf(made).at(-1)).toBe("paying");
    made.payments.linkAway(RUN);
    expect(graceTimer(made)).toBeUndefined();
    await settled();
    expect(statesOf(made).at(-1)).toBe("paying");
    expect(made.outcomes).toEqual([]);
  });

  it("keeps the request open and payable when the link is back within the grace, and says so", async () => {
    const made = world();
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    made.payments.linkAway(RUN);
    made.payments.linkBack(RUN);
    expect(graceTimer(made)).toBeUndefined();
    expect(made.broadcasts.at(-1)?.frame).toMatchObject({ requestId: asked.requestId, state: "open" });
    expect(made.broadcasts.at(-1)?.frame).not.toHaveProperty("link");
    await made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: asked.requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    expect(statesOf(made).at(-1)).toBe("paying");
    // a link back that was never away says nothing
    const quiet = world();
    await quiet.ask();
    quiet.payments.linkBack(RUN);
    expect(quiet.broadcasts).toHaveLength(1);
  });

  it("ends nothing that has settled: a request that paid while the link was away is not ended by the clock", async () => {
    const made = world();
    const requestId = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") });
    await settled();
    made.payments.linkAway(RUN);
    expect(graceTimer(made)).toBeUndefined();
    expect(statesOf(made).at(-1)).toBe("paid");
    // the other way round: the clock runs, then the request settles first; the late clock ends nothing
    const racing = world();
    const asked = await racing.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    racing.payments.linkAway(RUN);
    const clock = graceTimer(racing);
    racing.payments.decline(ws(racing.phoneA), { type: "pay_decline", requestId: asked.requestId });
    await settled();
    const before = racing.broadcasts.length;
    clock?.run();
    await settled();
    expect(racing.broadcasts).toHaveLength(before);
    expect(racing.outcomes).toEqual([expect.stringContaining("declined")]);
  });

  it("touches only the run whose Chrome went", async () => {
    const made = world({ token: true });
    const mine = await made.ask();
    // another purchase: a request for the same one, from another task, is held (a purchase belongs to the person)
    const theirs = await made.payments.ask("run-other", CONTROL, { ...READ, amount: 1999 }, () => undefined);
    if (typeof mine !== "object" || !("requestId" in mine) || typeof theirs !== "object" || !("requestId" in theirs)) {
      throw new Error("no request");
    }
    made.payments.linkAway("run-other");
    const away = made.broadcasts.filter((each) => (each.frame as { link?: string }).link === "away");
    expect(away.map((each) => each.frame.requestId)).toEqual([theirs.requestId]);
  });

  it("an approval taken while the link is away is still taken, and the clock ends it if the link never comes back", async () => {
    const made = world();
    made.readGate = new Promise(() => undefined);
    const asked = await made.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    made.payments.linkAway(RUN);
    void made.payments.approve(ws(made.phoneA), { type: "pay_approve", requestId: asked.requestId, action: "AAAA", approval: "BBBB" });
    await settled();
    graceTimer(made)?.run();
    await settled();
    expect(made.outcomes).toEqual([BROWSER_GONE]);
  });
});

// pay-diag-7, defect 3: the task's outcome reached only a live run, and `payments.ts:952` ignored the `false`: a request that ended after its task did
// told nobody. The conversation's model writes the one line then, from the same words, with no page in them (an ended task's page is outside words).
describe("a payment's outcome for a task that has ended goes to the conversation", () => {
  it("hands every way a request ends to the conversation, in the words the task would have read but for the page, and wakes it", async () => {
    const made = world();
    made.live = false;
    const requestId = await approved(made);
    await made.payments.answer(ws(made.phoneA), { type: "pay_answer", requestId, ...stripeAnswer("succeeded") });
    await settled();
    expect(made.outcomes).toEqual([]);
    const pending = await made.payments.outcomes.pending();
    expect(pending).toHaveLength(1);
    expect(pending[0]?.text).toContain("The payment went through.");
    expect(pending[0]?.text).not.toContain(PAID_UNSEEN);
    expect(pending[0]?.text).not.toContain("Thank you");
    expect(made.turned).toBeGreaterThan(0);
    await made.payments.outcomes.consume(pending.map((each) => each.id));
    expect(await made.payments.outcomes.pending()).toEqual([]);
    // a turn that failed before it told the person gives the line back, once, and ids only rise from the clock's seconds
    const ids = pending.map((each) => each.id);
    expect(ids[0]).toBeGreaterThan(1_000_000);
    expect(await made.payments.outcomes.restore?.(ids)).toEqual(ids);
    expect((await made.payments.outcomes.pending()).map((each) => each.id)).toEqual(ids);
    expect(await made.payments.outcomes.restore?.(ids)).toEqual([]);
  });

  it("hands the browser-gone line over when the run is no longer live, and a live run still reads it itself", async () => {
    const gone = world();
    gone.live = false;
    await gone.ask();
    gone.payments.taskEnded(RUN, true);
    await settled();
    expect((await gone.payments.outcomes.pending()).map((each) => each.text)).toEqual([expect.stringContaining(BROWSER_GONE)]);
    const live = world();
    await live.ask();
    live.payments.taskEnded(RUN, true);
    await settled();
    expect(live.outcomes).toEqual([BROWSER_GONE]);
    expect(await live.payments.outcomes.pending()).toEqual([]);
  });

  it("hands over nothing for the endings the person knows or the task never reads (its own end, their Not now, stopped payments)", async () => {
    const made = world();
    made.live = false;
    await made.ask();
    made.payments.taskEnded(RUN);
    await settled();
    expect(await made.payments.outcomes.pending()).toEqual([]);
    const declined = world();
    declined.live = false;
    const asked = await declined.ask();
    if (typeof asked !== "object" || !("requestId" in asked)) {
      throw new Error("no request");
    }
    declined.payments.decline(ws(declined.phoneA), { type: "pay_decline", requestId: asked.requestId });
    await settled();
    expect(await declined.payments.outcomes.pending()).toEqual([]);
  });

  it("is bounded, and never holds a card number, the held request or the page", async () => {
    const made = world();
    made.live = false;
    for (let at = 0; at < 20; at += 1) {
      const quick = world();
      quick.live = false;
      await quick.ask();
      quick.payments.taskEnded(RUN, true);
    }
    for (let at = 0; at < 20; at += 1) {
      await made.ask();
      made.payments.taskEnded(RUN, true);
      await settled();
    }
    expect((await made.payments.outcomes.pending()).length).toBeLessThanOrEqual(8);
    const text = JSON.stringify(await made.payments.outcomes.pending());
    for (const secret of CANARY) {
      expect(holds(text, secret)).toBe(false);
    }
  });
});
