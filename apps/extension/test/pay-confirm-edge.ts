// What pay-confirm.ts stands in for a person's Sylo and phone, and no more: the edge is the REAL `Payments` of apps/edge/src/box/payments.ts, wired to the link
// through the Harness (`own` is a host call to the extension) and to a stand-in phone that makes the approvals and relays the held request to Stripe's own
// test mode as the core does. What the edge keeps in its object's storage (`kept`, `seal`) lives in the world, so a restart is a NEW `Payments` over the same
// stores with the old one's timers and in-flight work gone, the way an evicted Durable Object instance goes.
import type { BrowserAnswer, HostArg } from "@sylo/cli/context";
import type { PaymentRequest } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { recogniserById } from "@sylo/protocol/box/recognisers";
import type { PayFrame, PayRequestFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { Payments, type PaymentsParts } from "../../edge/src/box/payments.ts";
import type { Harness } from "./pay-harness.ts";
import { approval as makeApproval, type Phone } from "./pay-phone.ts";

/** Stripe's own test card 4242 (a Visa that needs no authentication), standing for the person's. */
export const PERSONS_CARD = { number: "4242424242424242", month: "11", year: "33", code: "314" };
const PHONE_DEVICE = encodeBase64url(Uint8Array.from({ length: 16 }, (_, at) => at + 1));
const TERMINAL = new Set(["paid", "submitted", "refused", "declined", "expired", "handed", "failed", "stopped", "taken", "ended"]);
/** How long the phone's approval stands (`approval()` in pay-phone.ts signs five minutes). */
export const APPROVAL_MS = 5 * 60_000;

export interface Call {
  readonly op: string;
  readonly outcome: string;
  readonly code?: string;
  readonly ms: number;
}

/** A phone socket as `Payments` sees one: it only asks which device it belongs to. */
const phoneSocket = { device: PHONE_DEVICE } as unknown as WebSocket;

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((byte, at) => byte === b[at]);

/** What the edge's object storage keeps, and what survives an instance: the world of the person's Sylo. */
export class World {
  readonly kept = new Map<string, unknown>();
  /** The sealed copies `Payments` keeps of its requests (they hold the approval, which is not for storage in plain). */
  readonly sealedStore = new Map<string, Uint8Array>();
  readonly used = new Set<string>();
  readonly calls: Call[] = [];
  readonly logs: string[] = [];
  readonly frames: PayFrame[] = [];
  readonly states = new Map<string, string>();
  readonly outcomes: string[] = [];
  readonly handOvers: string[] = [];
  readonly refusals: string[] = [];
  /** What the phone made for each request, to be checked against what is sent in its name. */
  readonly made = new Map<string, { action: Uint8Array; approval: Uint8Array; at: number }>();
  readonly confirms: { pi: string; status: number; intentStatus: string }[] = [];
  readonly waiters = new Map<string, (state: string) => void>();
  /** The pay id the extension gave the latest offer, so a purchase that stalled can be ended there. */
  lastPay = "";
  readonly harness: Harness;
  readonly me: Phone;
  readonly run: string;
  readonly say: (line: string) => void;
  edge: Edge;

  // Explicit fields, not parameter properties: Node runs these scripts by stripping the types alone.
  constructor(harness: Harness, me: Phone, run: string, say: (line: string) => void) {
    this.harness = harness;
    this.me = me;
    this.run = run;
    this.say = say;
    this.edge = new Edge(this);
  }

  /** A restart: the instance goes with its timers and work in flight; the next one is built over the same stores and told to restore. */
  async restart(): Promise<void> {
    this.edge.kill();
    this.edge = new Edge(this);
    const restoring = this.edge.payments as unknown as { restore?: () => unknown };
    await restoring.restore?.();
    this.say(`restart: new Payments instance${restoring.restore === undefined ? " (this build has no restore())" : " restored"}`);
  }

  /** The state a request reached, or "none" after `ms`. */
  waitFor(requestId: string, ms: number): Promise<string> {
    const now = this.states.get(requestId);
    if (now !== undefined && TERMINAL.has(now)) {
      return Promise.resolve(now);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiters.delete(requestId);
        resolve("none");
      }, ms);
      this.waiters.set(requestId, (state) => {
        clearTimeout(timer);
        this.waiters.delete(requestId);
        resolve(state);
      });
    });
  }

  /** The request the phone is shown, as the core takes it (the crypto objects spec, rule 155). */
  requestOf(requestId: string): PaymentRequest | undefined {
    const frame = [...this.frames].reverse().find((each) => each.requestId === requestId);
    if (frame === undefined) {
      return undefined;
    }
    return {
      id: frame.requestId,
      run: frame.runId,
      merchant: frame.merchant,
      amount: frame.amount,
      currency: frame.currency,
      top: frame.top,
      recogniser: frame.recogniser,
      host: frame.host,
      expires: frame.expires,
    };
  }

  /** The person's fingerprint on the confirm: the phone signs the approval now and sends it to whichever instance is alive. */
  async approve(requestId: string): Promise<"sent" | "refused" | "unknown"> {
    const request = this.requestOf(requestId);
    if (request === undefined) {
      return "unknown";
    }
    const at = Date.now();
    const signed = await makeApproval(this.me, request, "biometric", at);
    this.made.set(requestId, { ...signed, at });
    const before = this.refusals.length;
    await this.edge.payments.approve(phoneSocket, {
      type: "pay_approve",
      requestId,
      action: encodeBase64url(signed.action),
      approval: encodeBase64url(signed.approval),
    });
    return this.refusals.length > before ? "refused" : "sent";
  }

  /** "Not now". */
  decline(requestId: string): void {
    this.edge.payments.decline(phoneSocket, { type: "pay_decline", requestId });
  }

  /** The held request, looked up as the core does, sent with Stripe's test card in the stand-in's place, and the answer rewritten and given back. */
  async relay(frame: PayRequestFrame): Promise<void> {
    const stripe = recogniserById("stripe");
    const text = frame.body === undefined ? "" : new TextDecoder().decode(decodeBase64url(frame.body) ?? new Uint8Array());
    const body = new URLSearchParams(text);
    const intent = new URL(frame.url).pathname.split("/")[3] ?? "";
    body.set("payment_method_data[card][number]", PERSONS_CARD.number);
    body.set("payment_method_data[card][exp_month]", PERSONS_CARD.month);
    body.set("payment_method_data[card][exp_year]", PERSONS_CARD.year);
    body.set("payment_method_data[card][cvc]", PERSONS_CARD.code);
    const headers = new Headers(frame.headers.filter(([name]) => name !== "origin"));
    const sent = await fetch(frame.url, { method: frame.method, headers, body: body.toString(), redirect: "manual" });
    const answered = (await sent.json()) as Record<string, unknown>;
    this.confirms.push({ pi: intent, status: sent.status, intentStatus: String(answered.status ?? "") });
    this.say(
      `phone: confirm to Stripe for ...${intent.slice(-6)} answered ${sent.status} ${String(answered.status ?? (answered.error as { code?: string } | undefined)?.code ?? "")}`,
    );
    for (const { at, to } of stripe?.answer.rewrite ?? []) {
      rewrite(answered, at.slice(1).split("/"), to);
    }
    const answer = encodeBase64url(new TextEncoder().encode(JSON.stringify(answered)));
    await this.edge.payments.answer(phoneSocket, {
      type: "pay_answer",
      requestId: frame.requestId,
      status: sent.status,
      headers: [
        ["content-type", "application/json"],
        ["access-control-allow-origin", "https://js.stripe.com"],
      ],
      body: answer,
    });
  }

  note(frame: PayFrame): void {
    this.frames.push(frame);
    this.states.set(frame.requestId, frame.state);
    if (TERMINAL.has(frame.state)) {
      this.waiters.get(frame.requestId)?.(frame.state);
    }
  }
}

/** One instance of the edge's payments: the real `Payments`, with parts that are the world's. */
export class Edge {
  alive = true;
  readonly payments: Payments;
  readonly #timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(world: World) {
    const { harness, me } = world;
    const dead = <T>(): Promise<T> => new Promise<T>(() => undefined);
    const parts = {
      own: async (op: string, args: Readonly<Record<string, HostArg>>, _run: string, until?: AbortSignal): Promise<BrowserAnswer> => {
        if (!this.alive) {
          return dead();
        }
        if (until?.aborted === true) {
          return { outcome: "refused", code: "approval_expired" };
        }
        const started = Date.now();
        const result = await harness.call(op, args as Record<string, unknown>);
        if (!this.alive) {
          return dead();
        }
        world.calls.push({ op, outcome: result.outcome, ...(result.code === undefined ? {} : { code: result.code }), ms: Date.now() - started });
        world.say(`call ${op} -> ${result.outcome}${result.code === undefined ? "" : ` ${result.code}`} ${Date.now() - started}ms`);
        if (op === "pay_offer" && result.outcome === "done") {
          const offered = /"pay"\s*:\s*"([^"]+)"/.exec(String(result.text));
          world.lastPay = offered?.[1] ?? world.lastPay;
        }
        if (result.outcome === "done") {
          return { outcome: "done", text: String(result.text) };
        }
        if (result.outcome === "refused" || result.outcome === "failed") {
          return { outcome: result.outcome, code: result.code ?? "unknown", ...(result.detail === undefined ? {} : { detail: result.detail }) };
        }
        return { outcome: "lost" };
      },
      approvalEnds: (approval: Uint8Array): number | undefined => {
        const made = [...world.made.values()].find((each) => same(each.approval, approval));
        return made === undefined ? undefined : made.at + APPROVAL_MS;
      },
      pageNow: async () => {
        const result = await harness.call("observe");
        return result.outcome === "done" ? String(result.text) : undefined;
      },
      outcome: async (_run: string, text: string) => {
        if (this.alive) {
          world.outcomes.push(text);
        }
        return true;
      },
      broadcast: (frame: PayFrame) => {
        if (this.alive) {
          world.note(frame);
        }
      },
      toCompanions: () => undefined,
      toDevice: (_device: string, frame: PayRequestFrame) => {
        if (!this.alive) {
          return 0;
        }
        void world.relay(frame).catch((error: unknown) => world.say(`phone: relay failed ${String(error)}`));
        return 1;
      },
      announceStop: () => undefined,
      send: (_socket: WebSocket, frame: ServerFrame) => {
        if (this.alive && frame.type === "pay") {
          world.note(frame);
        }
      },
      refuse: () => {
        world.refusals.push("invalid_frame");
        world.say("edge: refused a frame (no such request)");
      },
      deviceOf: (socket: WebSocket) => (socket as unknown as { device?: string }).device,
      verify: async ({ approval, action, request }: { approval: Uint8Array; action: Uint8Array; request: PaymentRequest }) => {
        const made = world.made.get(request.id);
        if (made === undefined || !same(made.approval, approval) || !same(made.action, action)) {
          return { ok: false as const, code: "bad_approval" };
        }
        return { ok: true as const, id: approval.slice(0, 16), device: decodeBase64url(PHONE_DEVICE) ?? new Uint8Array(), role: "biometric", count: 1 };
      },
      use: async (id: Uint8Array) => {
        world.used.add(encodeBase64url(id));
      },
      heads: async () => me.heads,
      record: () => undefined,
      unrecognised: () => undefined,
      kept: {
        get: (key: string) => world.kept.get(key),
        put: (key: string, value: unknown) => void world.kept.set(key, structuredClone(value)),
        delete: (key: string) => void world.kept.delete(key),
      },
      // Sealing is the object's own (its key is not the rig's concern): a reversible mask stands for it, so a request is stored but not readable in plain.
      seal: {
        sealed: (plain: Uint8Array) => Uint8Array.from([0xa5, ...plain.map((byte) => byte ^ 0x5a)]),
        open: (sealed: Uint8Array) => (sealed[0] === 0xa5 ? sealed.slice(1).map((byte) => byte ^ 0x5a) : undefined),
      },
      handOverFor: (runId: string) => () => void world.handOvers.push(runId),
      lapsed: (runId: string) => void world.say(`edge: hand-over lapsed for ${runId}`),
      wake: (at: number) => {
        const timer = setTimeout(
          () => {
            this.#timers.delete(timer);
            if (this.alive) {
              (this.payments as unknown as { alarm?: (now: number) => unknown }).alarm?.(Date.now());
            }
          },
          Math.max(0, at - Date.now()),
        );
        this.#timers.add(timer);
      },
      log: (event: string, fields: object) => void world.logs.push(`${event} ${JSON.stringify(fields)}`),
      failed: (error: unknown) => world.say(`edge: failed(${String(error)})`),
      later: (ms: number, run: () => void) => {
        const timer = setTimeout(() => {
          this.#timers.delete(timer);
          if (this.alive) {
            run();
          }
        }, ms);
        this.#timers.add(timer);
        return () => clearTimeout(timer);
      },
    };
    // A variable, not a literal, so the rig also builds against a `Payments` that does not know `seal`, `wake` or the rest yet.
    this.payments = new Payments(parts as unknown as PaymentsParts);
  }

  /** The instance is gone: its timers never fire, and what it was waiting on never answers. */
  kill(): void {
    this.alive = false;
    for (const timer of this.#timers) {
      clearTimeout(timer);
    }
    this.#timers.clear();
  }
}

/** The answer rewritten as the recogniser says (the crypto objects spec, rule 160), so the page sees the test card's traces. */
function rewrite(at: unknown, path: readonly string[], to: unknown): void {
  if (typeof at !== "object" || at === null || path.length === 0) {
    return;
  }
  const [head = "", ...rest] = path;
  const record = at as Record<string, unknown>;
  const present = Object.hasOwn(record, head) ? [head] : [];
  for (const key of head === "*" ? Object.keys(record) : present) {
    if (rest.length === 0) {
      record[key] = to;
    } else {
      rewrite(record[key], rest, to);
    }
  }
}
