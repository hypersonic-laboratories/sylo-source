// A phone for the tests of the extension's approval check: an account with one device whose keys are WebCrypto's, the card it keeps, and the
// action and approval its biometric key signs for a payment request, as the core makes and checks them. The core's staging environment takes such
// a device, which the production verifier takes only from a real phone.

import {
  type BundleChain,
  type CardContents,
  type CompiledModule,
  type Environment,
  type KeyRole,
  type PaymentRequest,
  type PlatformDevice,
  type Result,
  SyloCrypto,
} from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { writeHeads } from "@sylo/protocol/box/pay-heads";
import type { HeadSource } from "../src/head-refresh.ts";
import type { LinkStore } from "../src/link.ts";

const MINUTE = 60_000;

/** The extension's storage in memory. */
export class Memory implements LinkStore {
  readonly kept = new Map<string, unknown>();
  async get(keys: string[]): Promise<Record<string, unknown>> {
    return Object.fromEntries(keys.flatMap((key) => (this.kept.has(key) ? [[key, this.kept.get(key)]] : [])));
  }
  async set(items: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(items)) {
      this.kept.set(key, value);
    }
  }
  async remove(keys: string[]): Promise<void> {
    for (const key of keys) {
      this.kept.delete(key);
    }
  }
}

/** A route that is never read: a call's heads come with it. */
export const noSource: HeadSource = { page: async () => undefined };

const subtle = globalThis.crypto.subtle;

type KeyPair = { readonly privateKey: CryptoKey; readonly publicKey: CryptoKey };

export function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

function derInteger(value: Uint8Array): Uint8Array {
  let start = 0;
  while (start < value.length - 1 && value[start] === 0) {
    start += 1;
  }
  const digits = value.subarray(start);
  const padded = (digits[0] ?? 0) & 0x80 ? Uint8Array.of(0, ...digits) : digits;
  return Uint8Array.of(0x02, padded.length, ...padded);
}

class Keys {
  readonly #pairs = new Map<KeyRole, KeyPair>();

  static async make(): Promise<Keys> {
    const keys = new Keys();
    for (const role of ["background", "biometric", "passcode"] as const) {
      keys.#pairs.set(role, (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as KeyPair);
    }
    return keys;
  }

  async public(): Promise<{ role: KeyRole; pk: Uint8Array }[]> {
    const out: { role: KeyRole; pk: Uint8Array }[] = [];
    for (const [role, pair] of this.#pairs) {
      out.push({ role, pk: new Uint8Array(await subtle.exportKey("raw", pair.publicKey)) });
    }
    return out;
  }

  async sign(role: KeyRole, message: Uint8Array): Promise<Uint8Array> {
    const pair = this.#pairs.get(role);
    if (pair === undefined) {
      throw new Error(`no ${role} key`);
    }
    const raw = new Uint8Array(await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, message.slice()));
    const body = Uint8Array.of(...derInteger(raw.slice(0, 32)), ...derInteger(raw.slice(32)));
    return Uint8Array.of(0x30, body.length, ...body);
  }
}

const CARD: CardContents = {
  number: "5555555555554444",
  month: 8,
  year: 2031,
  name: "Test Person",
  address: { line1: "1 Main St", city: "Springfield", country: "US" },
  title: "Everyday",
};

export interface Phone {
  readonly crypto: SyloCrypto;
  readonly device: PlatformDevice;
  readonly keys: Keys;
  readonly chain: BundleChain;
  /** The account's heads from its genesis, and the account's id. */
  readonly heads: Uint8Array[];
  readonly account: Uint8Array;
  readonly card: string;
  readonly at: number;
}

/** An account with one phone that keeps one card, its genesis signed at `at`. */
export async function phone(at: number, module: CompiledModule, environment: Environment = "staging"): Promise<Phone> {
  const crypto = SyloCrypto.instantiate(module, { environment });
  const keys = await Keys.make();
  const device = ok(crypto.createDevice({ keys: await keys.public() })).device;
  const epochs = ["connectors", "conversation", "core", "profile", "vault"].map((scope) => ({ scope, epoch: 1, from: at }));
  const head = ok(device.genesis({ at, epochs })).head;
  const opened = ok(crypto.openChain({ heads: [head], pinned: null }));
  const sealed = ok(device.sealCard({ chain: opened.chain, id: null, version: 1, contents: CARD, now: at }));
  return { crypto, device, keys, chain: opened.chain, heads: [head], account: opened.account, card: sealed.id, at };
}

/** A later head of the phone's account (a device change, say), signed at `at` and added to the chain: the account's heads are then one longer. */
export function extend(on: Phone, at: number): Uint8Array {
  const epochs = ["connectors", "conversation", "core", "profile"].map((scope) => on.device.epochEntry({ scope, epoch: 1, from: on.at }));
  const members = { seq: on.heads.length, account: on.account, prev: on.chain.last().head, at, devices: [on.device.deviceEntry()], scopes: epochs };
  const head = ok(on.device.signHead(members)).head;
  ok(on.chain.extend(head));
  on.heads.push(head);
  return head;
}

/** The action the phone makes for a payment request, and the approval its key of `role` signs for it at `at`, good for five minutes. */
export async function approval(
  on: Phone,
  request: PaymentRequest,
  role: KeyRole = "biometric",
  at: number = on.at,
): Promise<{ action: Uint8Array; approval: Uint8Array }> {
  const made = ok(on.device.cardAction({ chain: on.chain, request, card: on.card, exp: at + 5 * MINUTE }));
  const last = on.chain.last();
  const members = { account: last.account, bundle: last.head, action: made.id, count: 1, nbf: at, exp: at + 5 * MINUTE };
  const prepared = ok(on.device.prepare("approval", members, role));
  const signature = await on.keys.sign(role, prepared.message);
  return { action: made.action, approval: ok(on.device.finish({ type: "approval", role, body: prepared.body, signature })).signed };
}

/** What a payment's start carries for the extension to check (the browser-box spec, rule 156), the approval signed now. */
export async function startArgs(on: Phone, request: PaymentRequest): Promise<Record<string, string | number>> {
  const signed = await approval(on, request, "biometric", Date.now());
  return {
    approval: encodeBase64url(signed.approval),
    action: encodeBase64url(signed.action),
    heads: encodeBase64url(writeHeads(on.heads)),
    request: request.id,
    merchant: request.merchant,
    amount: request.amount,
    currency: request.currency,
    expires: request.expires,
  };
}
