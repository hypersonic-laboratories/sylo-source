// For tests only: the crypto core's card calls stood in for, and a chat over the clients' real session for payments. A card sealed here is
// opaque random bytes that a table shared by the account's devices maps back to what was sealed; the stand-in core keeps every code it
// was handed behind a handle, and sends a card the way rule 161 says (the host checked byte for byte, once), scripted. So the tests check
// what the app asks of the core and what it does with what comes back, and that the card's number and code stay inside the stand-in.
import type { Recogniser } from "@sylo/protocol/box/recognisers";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { type ChatEvent, ChatSession, SESSION_MINOR, type Step } from "@sylo/protocol/client/session";
import type { PayEvent } from "../chat/store.ts";
import { randomBytes } from "../platform/random.ts";
import type { CardContents, CardKeys, CardPaid, CardRecord, HeldCode, PausedRequest, PaymentRequest, PurchaseSigned } from "./card-keys.ts";
import type { Answer, BiometricCheck, PresenceClass } from "./keys.ts";
import type { PayChat } from "./pay-core.ts";

/** What an account's devices share of their cards: what each envelope seals, by its bytes. */
export interface FakeCards {
  readonly sealed: Map<string, { readonly record: CardRecord; readonly contents: CardContents; readonly at: number }>;
}

export function fakeCards(): FakeCards {
  return { sealed: new Map() };
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A code the stand-in core holds: what it was given, and whether it was dropped or used. */
export interface FakeCode extends HeldCode {
  readonly code: string;
  dropped: boolean;
  used: boolean;
}

/** One card send the stand-in core was asked for: everything it was handed, the code's handle among them. */
export interface FakeSend {
  readonly record: CardRecord;
  readonly request: PausedRequest;
  readonly recogniser: Recogniser;
  readonly code: FakeCode;
  readonly action: Uint8Array;
  readonly approval: Uint8Array;
}

/** One device's card keys: the prompts its checks showed, the records opened whole, the actions made, the codes held, the sends. */
export interface FakeCardKeys extends CardKeys {
  readonly prompts: string[];
  readonly openedWhole: CardRecord[];
  readonly actions: { readonly request: PaymentRequest; readonly card: string; readonly exp: number }[];
  readonly codes: FakeCode[];
  readonly sends: FakeSend[];
  /** How many times the core was asked to send, its checks passing or not. */
  payCalls: number;
  presenceIs: PresenceClass;
  /** What the next sends give back once their checks pass, in turn: an answer by default. */
  readonly outcomes: CardPaid[];
  /** The next approvals' outcomes, in turn: signed by default. */
  readonly approvals: PurchaseSigned[];
  /** Runs while the biometric check is up, before it answers. */
  duringCheck?: () => void;
  /** What a send waits on before it settles, as the core's waits on the processor: settled at once by default. */
  processor: Promise<void>;
}

export const ANSWER_BODY = new TextEncoder().encode('{"status":"succeeded","card":{"last4":"4242"}}');

export function fakeCardKeys(
  cards: FakeCards,
  options: { readonly presence?: PresenceClass; readonly checks?: BiometricCheck[]; readonly sends?: boolean; readonly family?: "platform" | "dev" } = {},
): FakeCardKeys {
  const checks = options.checks ?? [];
  const opened = (record: CardRecord, seen: number | undefined, envelope: Uint8Array) => {
    const found = cards.sealed.get(hex(envelope));
    if (found === undefined) {
      return { ok: false as const, code: "open_failed" };
    }
    if (found.record.id !== record.id || found.record.version !== record.version) {
      return { ok: false as const, code: "wrong_context" };
    }
    if (seen !== undefined && record.version < seen) {
      return { ok: false as const, code: "stale_item" };
    }
    return { ok: true as const, found };
  };
  const keys: FakeCardKeys = {
    prompts: [],
    openedWhole: [],
    actions: [],
    codes: [],
    sends: [],
    payCalls: 0,
    processor: Promise.resolve(),
    outcomes: [],
    approvals: [],
    presenceIs: options.presence ?? "biometric",
    sealCard: ({ id, version, contents, now }) => {
      const record: CardRecord = { id: id ?? hex(randomBytes(16)), version };
      const envelope = randomBytes(96);
      cards.sealed.set(hex(envelope), { record, contents: { ...contents }, at: now });
      return { ok: true, envelope, id: record.id };
    },
    openCardLabels: (record, seen, envelope) => {
      const read = opened(record, seen, envelope);
      if (!read.ok) {
        return read;
      }
      const { contents, at } = read.found;
      return {
        ok: true,
        labels: {
          item: record.id,
          version: record.version,
          at,
          brand: contents.number.startsWith("4") ? "visa" : "mastercard",
          last4: contents.number.slice(-4),
          month: contents.month,
          year: contents.year,
          name: contents.name,
          title: contents.title ?? null,
        },
      };
    },
    openCard: (record, seen, envelope) => {
      keys.openedWhole.push(record);
      const read = opened(record, seen, envelope);
      if (!read.ok) {
        return read;
      }
      const { contents, at } = read.found;
      return {
        ok: true,
        item: {
          item: record.id,
          version: record.version,
          at,
          number: contents.number,
          month: contents.month,
          year: contents.year,
          name: contents.name,
          address: contents.address ?? null,
          title: contents.title ?? null,
          ext: null,
        },
      };
    },
    cardAction: (input) => {
      keys.actions.push(input);
      const id = randomBytes(32);
      return { ok: true, action: new TextEncoder().encode(`action:${input.request.id}:${input.request.amount}`), id };
    },
    approvePurchase: async ({ prompt }) => {
      // any presence key signs a purchase's approval (rule 154)
      if (keys.presenceIs === "none") {
        return { ok: false, reason: "unavailable" };
      }
      keys.prompts.push(prompt);
      keys.duringCheck?.();
      const check = checks.shift() ?? "passed";
      if (check !== "passed") {
        return { ok: false, reason: check === "cancelled" ? "cancelled" : "unavailable" };
      }
      return keys.approvals.shift() ?? { ok: true, approval: new TextEncoder().encode("approval") };
    },
    holdCode: (code) => {
      if (options.sends === false) {
        throw new Error("this device sends no card");
      }
      const held: FakeCode = {
        code,
        dropped: false,
        used: false,
        drop: () => {
          held.dropped = true;
        },
      };
      keys.codes.push(held);
      return held;
    },
    payWithCard: ({ record, seen, envelope, request, recogniser, code, action, approval }) => {
      const held = code as FakeCode;
      keys.payCalls += 1;
      // The core takes the code and checks the request as the call is made; only the exchange with the processor comes later.
      const checked = ((): Answer<CardPaid> => {
        try {
          if (held.dropped || held.used) {
            return { ok: false, code: "invalid_object" };
          }
          // Rule 158's host check, as the core makes it before anything is opened or sent.
          if (!request.url.startsWith(`https://${recogniser.host}/`)) {
            return { ok: false, code: "wrong_host" };
          }
          const read = opened(record, seen, envelope);
          if (!read.ok) {
            return read;
          }
          keys.sends.push({ record, request, recogniser, code: held, action, approval });
          const outcome = keys.outcomes.shift() ?? { sent: true, answer: { status: 200, headers: [["content-type", "application/json"]], body: ANSWER_BODY } };
          return { ok: true, ...outcome };
        } finally {
          held.used = true;
        }
      })();
      return keys.processor.then(() => checked);
    },
    sendsCards: () => options.sends ?? true,
    requestProof: () => new TextEncoder().encode("proof"),
    account: () => new Uint8Array(32).fill(0x52),
    family: () => options.family ?? "platform",
    presence: () => keys.presenceIs,
    checkBiometric: async (prompt) => {
      if (keys.presenceIs !== "biometric") {
        return "unavailable";
      }
      keys.prompts.push(prompt);
      return checks.shift() ?? "passed";
    },
  };
  return keys;
}

/** A recogniser for the tests' processor at `api.pay.example`, as the build's list holds one (crypto objects spec, rule 156). */
export const TEST_RECOGNISER: Recogniser = {
  v: 1,
  type: "card-recogniser",
  id: "pay-example",
  frames: ["https://js.pay.example"],
  host: "api.pay.example",
  method: "POST",
  path: "/v1/intents/*/confirm",
  body: "form",
  test: { number: "4242424242424242", month: 12, year: 2034, code: "123" },
  fields: [
    { at: "card[number]", is: "number" },
    { at: "card[exp_month]", is: "month", form: "m" },
    { at: "card[exp_year]", is: "year", form: "yyyy" },
    { at: "card[cvc]", is: "code" },
  ],
  amount: { from: "request", amount: "amount", currency: "currency", form: "minor" },
  headers: ["content-type"],
  answer: { headers: ["content-type"], rewrite: [{ at: "/card/last4", to: "4242" }] },
};

/** A chat over the clients' real session, for payments: every frame this device sends, and the payment events it hears. */
export function payChat(clock: { now: number }) {
  let next = 0;
  const session = new ChatSession({
    afterSeq: 0,
    now: () => clock.now,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
  });
  const sent: ClientFrame[] = [];
  const listeners = new Set<(event: PayEvent) => void>();
  const pays = new Set(["pay", "pay_gone", "pay_request", "pay_refused", "pay_stop", "pay_sent"]);
  const tell = (event: ChatEvent) => {
    if (pays.has(event.kind)) {
      for (const listener of listeners) {
        listener(event as PayEvent);
      }
    }
  };
  const apply = (step: Step) => {
    for (const wire of step.frames) {
      const decoded = decodeClientFrame(wire);
      if (!decoded.ok) {
        throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
      }
      sent.push(decoded.frame);
    }
    step.events.forEach(tell);
  };
  const feed = (...frames: ServerFrame[]) => {
    for (const frame of frames) {
      apply(session.received(encodeServerFrame(frame)));
    }
  };
  /** Connects again, the sync holding `synced`, as your Sylo's names each request open, approved or paying (rule 655). */
  const connect = (...synced: ServerFrame[]) => {
    apply(session.connected());
    feed(
      { type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR },
      { type: "presence", state: "idle", since: clock.now },
      ...synced,
      { type: "pong" },
    );
  };
  connect();
  const chat: PayChat = {
    get pays() {
      return session.pays;
    },
    get payRequests() {
      return session.payRequests;
    },
    get payStop() {
      return session.payStop;
    },
    approvePay: (requestId, action, approval) => apply(session.approvePay(requestId, action, approval)),
    declinePay: (requestId) => apply(session.declinePay(requestId)),
    answerPay: (requestId, answer) => apply(session.answerPay(requestId, answer)),
    failPay: (requestId, code, sentFlag) => apply(session.failPay(requestId, code, sentFlag)),
    setPayStop: (on) => apply(session.setPayStop(on)),
    onPays: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { chat, sent, feed, disconnect: () => apply(session.disconnected()), connect };
}
