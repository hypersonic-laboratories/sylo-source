// A person and a backend for the key-release Worker's tests, in workerd. The person is a dev device of the crypto core: an account, the
// routine and task intents it signs with their deposits, session intents and cancel statements. The backend serves the two routes the
// Worker calls (backend API spec, rule 104), checking each request's service signature through the core, as the real one does, against the
// Worker's service key alone: `get_bundle`, `get_deposit` and `post_release`, for the account the request names.
import { type BundleChain, type DevDevice, SyloCrypto, type TapeMap } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { vi } from "vitest";

/** The backend the tests' objects reach, as the test bindings name it. */
export const TEST_BACKEND_URL = "https://backend.example.invalid";
/** The Worker's service key in the test bindings: a seed of nines, by this name. */
const SERVICE_KEY_NAME = "keyrelease-test";
export const SERVICE_SEED_BYTE = 9;
/** The Worker's generation 1 master secret in the test bindings: 32 fives. */
export const MASTER_BYTE = 5;
export const MINUTE = 60_000;
export const HOUR = 3_600_000;

export function ok<T extends { readonly ok: boolean }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) {
    throw new Error(`refused: ${JSON.stringify(result)}`);
  }
  return result as Extract<T, { ok: true }>;
}

/** Catches every console line from here to the test's end, by any method, as Workers Logs keep them all: what was written so far, as text. */
export function watchConsole(): () => string[] {
  const methods = ["log", "error", "warn", "info", "debug", "trace"] as const;
  const spies = methods.map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
  return () => spies.flatMap((spy) => spy.mock.calls).map((parts) => parts.map(textOfPart).join(" "));
}

/** A console argument as text. An Error, at any depth, is its own fields and its name, message, stack and cause, which JSON leaves out of it. */
function textOfPart(part: unknown): string {
  if (typeof part === "string") {
    return part;
  }
  const seen = new Set<unknown>();
  const text = JSON.stringify(part, (_key, value: unknown) => {
    if (!(value instanceof Error)) {
      return value;
    }
    if (seen.has(value)) {
      return "(an error above)";
    }
    seen.add(value);
    const { name, message, stack, cause } = value;
    return { ...value, name, message, stack, cause };
  });
  return text ?? String(part);
}

/** The texts a value would be read by in a line: its first 12 bytes in each spelling, so that a line which cut it short is found too. */
export function textsOf(value: Uint8Array): string[] {
  const start = value.subarray(0, 12);
  const hex = Array.from(start, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [encodeBase64url(start), btoa(String.fromCharCode(...start)), hex, hex.toUpperCase(), start.join(",")];
}

/** The names of the values a line, or several, holds. */
export function foundIn(text: string, values: Readonly<Record<string, Uint8Array>>): string[] {
  return Object.entries(values)
    .filter(([, value]) => textsOf(value).some((each) => text.includes(each)))
    .map(([name]) => name);
}

/** The Worker's public keys, as a build's key set carries them: from the test bindings' master secret. */
export function workerKeys(crypto: SyloCrypto): { readonly signPk: Uint8Array; readonly recipientPk: Uint8Array; readonly lockPk: Uint8Array } {
  const worker = crypto.importKeyRelease(new Uint8Array(32).fill(MASTER_BYTE));
  return { signPk: worker.signPk, recipientPk: worker.recipientPk, lockPk: worker.lockPk };
}

/** A person's dev device and account. */
export class TestPerson {
  readonly crypto: SyloCrypto;
  readonly device: DevDevice;
  readonly account: Uint8Array;
  readonly heads: Uint8Array[];
  readonly chain: BundleChain;
  /** The epochs the genesis lists, which every later head lists the same. */
  readonly epochs: readonly { readonly scope: string; readonly epoch: number; readonly from: number }[];
  readonly #exp = Date.now() + 24 * HOUR;

  constructor() {
    this.crypto = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
    this.device = this.crypto.createDevDevice();
    const at = Date.now() - HOUR;
    this.epochs = ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: at }));
    const { head } = ok(this.device.genesis({ at, epochs: [...this.epochs] }));
    const opened = ok(this.crypto.openChain({ heads: [head], pinned: null }));
    this.account = opened.account;
    this.heads = [head];
    this.chain = opened.chain;
  }

  get accountText(): string {
    return encodeBase64url(this.account);
  }

  #sign(members: TapeMap, role: "background" | "passcode"): { readonly intent: Uint8Array; readonly id: Uint8Array } {
    const now = Date.now();
    // One `exp` for every intent of the person's, so a renewal never ends after the intent it renews.
    const base = { account: this.account, bundle: this.chain.last().head, scopes: [{ scope: "core", epoch: 1 }], nbf: now - MINUTE, exp: this.#exp };
    const intent = ok(this.device.sign("intent", { ...base, ...members }, role)).signed;
    return { intent, id: ok(this.crypto.decodeObject("intent", intent)).id };
  }

  /** A routine intent whose schedule names one time of day, UTC, `at` minutes after midnight. */
  routine(at: number, members: TapeMap = {}): { readonly intent: Uint8Array; readonly id: Uint8Array; readonly routine: string } {
    const routine = encodeBase64url(crypto.getRandomValues(new Uint8Array(16)));
    const signed = this.#sign({ kind: "routine", reads: 10, routine, schedule: { tz: "UTC", at: [at] }, releases: 5, ...members }, "passcode");
    return { ...signed, routine };
  }

  task(members: TapeMap = {}): { readonly intent: Uint8Array; readonly id: Uint8Array } {
    return this.#sign({ kind: "task", reads: 10, task: encodeBase64url(crypto.getRandomValues(new Uint8Array(16))), releases: 2, ...members }, "passcode");
  }

  renewal(parent: Uint8Array): { readonly intent: Uint8Array; readonly id: Uint8Array } {
    return this.#sign({ kind: "renewal", parent }, "background");
  }

  /** A web intent, the grant a device signs with a presence key for a browser's session key `browser` (crypto objects spec, rule 116). */
  grant(browser: Uint8Array, members: TapeMap = {}): { readonly intent: Uint8Array; readonly id: Uint8Array } {
    const scopes = [
      { scope: "conversation", epoch: 1 },
      { scope: "core", epoch: 1 },
    ];
    return this.#sign({ kind: "web", scopes, reads: 1000, releases: 5, browser, ...members }, "passcode");
  }

  /** A hands intent, which an extension holds and which opens no data: no scope and no budget (crypto objects spec, rule 200). */
  hands(browser: Uint8Array): { readonly intent: Uint8Array; readonly id: Uint8Array } {
    return this.#sign({ kind: "hands", scopes: [], browser, ext: { label: "Work laptop" } }, "passcode");
  }

  /** A session intent, as a device signs one while the person uses the app, for an activation of `aud`. */
  session(aud: Uint8Array, nbf: number = Date.now()): Uint8Array {
    const members = { kind: "session", scopes: [{ scope: "core", epoch: 1 }], reads: 10, aud, nbf, exp: nbf + HOUR };
    return this.#sign(members, "background").intent;
  }

  /** The deposit for an intent, sealed to the Worker's recipient. */
  deposit(intent: Uint8Array, recipientPk: Uint8Array): Uint8Array {
    return ok(this.device.deposit({ keyreleasePk: recipientPk, intent })).deposit;
  }

  cancel(target: TapeMap): Uint8Array {
    return ok(this.device.sign("cancel", { account: this.account, bundle: this.chain.last().head, at: Date.now(), ...target }, "background")).signed;
  }

  /** The next head, listing the device and the genesis's epochs, which the backend then serves. */
  nextHead(epochs = this.epochs): Uint8Array {
    const last = this.chain.last();
    const members: TapeMap = {
      seq: last.seq + 1,
      account: this.account,
      prev: last.head,
      at: Date.now(),
      devices: [this.device.deviceEntry()],
      scopes: epochs.map((epoch) => this.device.epochEntry(epoch)),
    };
    const { head } = ok(this.device.signHead(members));
    ok(this.chain.extend(head));
    this.heads.push(head);
    return head;
  }

  /** The next head, which takes the person's Sylo in to this device (crypto objects spec, rules 265 to 267), its presence key signing. */
  homeHead(): Uint8Array {
    const last = this.chain.last();
    const members: TapeMap = { account: this.account, prev: last.head, seq: last.seq + 1, to: this.device.info().id, at: Date.now() - MINUTE };
    const statement = ok(this.device.sign("home", members, "passcode")).signed;
    const { head } = ok(this.device.signHomeHead({ chain: this.chain, statement, home: this.device.info().id, at: Date.now() }));
    ok(this.chain.extend(head));
    this.heads.push(head);
    return head;
  }
}

/** A browser the person logged in: a session key of WebCrypto's, not extractable, which signs a companion proof for each connection. */
export class TestBrowser {
  readonly publicKey: Uint8Array;
  readonly #privateKey: CryptoKey;

  private constructor(publicKey: Uint8Array, privateKey: CryptoKey) {
    this.publicKey = publicKey;
    this.#privateKey = privateKey;
  }

  static async create(): Promise<TestBrowser> {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as CryptoKeyPair;
    return new TestBrowser(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer), pair.privateKey);
  }

  /** A companion proof for the activation whose key object's id is `aud`, over `challenge` (crypto objects spec, rule 117). */
  async proof(
    core: SyloCrypto,
    input: { readonly account: Uint8Array; readonly grant: Uint8Array; readonly aud: Uint8Array; readonly challenge?: Uint8Array },
  ): Promise<Uint8Array> {
    const challenge = input.challenge ?? new Uint8Array(32).fill(1);
    const prepared = ok(core.prepareCompanion({ account: input.account, grant: input.grant, browser: this.publicKey, aud: input.aud, challenge }));
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.#privateKey, prepared.message.slice());
    return ok(core.finishCompanion({ body: prepared.body, browser: this.publicKey, signature: new Uint8Array(signature) })).proof;
  }
}

/** The backend, holding people's chains and their deposits. Tests hand it the Worker's requests for its address. */
export class TestBackend {
  readonly #crypto: SyloCrypto;
  readonly #keys: Readonly<Record<string, Uint8Array>>;
  readonly #people = new Map<string, TestPerson>();
  readonly #deposits = new Map<string, Uint8Array>();
  /** Every request answered: its route and status. */
  readonly answered: { readonly target: string; readonly status: number }[] = [];
  #failing: () => boolean = () => false;
  /** Heads the backend leaves out of what it serves, from this `seq` on: a backend that lags. */
  servesUpTo: number | undefined;
  /** The receipts the Unlock Log holds a `release` entry for, by account, in the order they were taken (backend API spec, rule 175). */
  readonly logged = new Map<string, Uint8Array[]>();
  /** While set, `post_release` answers this status in place of taking the receipt: a backend that can't log (a failure, a full log, a refusal). */
  releaseStatus: number | undefined;
  /** With `releaseStatus`, the `error` and `detail` the refusal names (a full log by default); a failure (5xx) names `unavailable`. */
  releaseRefusal: { readonly error: string; readonly detail?: string } | undefined;

  constructor(...people: TestPerson[]) {
    this.#crypto = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
    this.#keys = { [SERVICE_KEY_NAME]: this.#crypto.importServiceKey(new Uint8Array(32).fill(SERVICE_SEED_BYTE)).publicKey() };
    for (const person of people) {
      this.#people.set(person.accountText, person);
    }
  }

  /** Takes the backend down, every request failing as a network failure does, or brings it back up. */
  setDown(down: boolean): void {
    this.#failing = () => down;
  }

  putDeposit(person: TestPerson, intent: Uint8Array, deposit: Uint8Array): void {
    const id = ok(this.#crypto.decodeObject("intent", intent)).id;
    this.#deposits.set(`${person.accountText}/${encodeBase64url(id)}`, deposit);
  }

  deleteDeposit(person: TestPerson, intent: Uint8Array): void {
    const id = ok(this.#crypto.decodeObject("intent", intent)).id;
    this.#deposits.delete(`${person.accountText}/${encodeBase64url(id)}`);
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const target = `${url.pathname}${url.search}`;
    if (this.#failing()) {
      throw new TypeError("Network connection lost.");
    }
    const body = new Uint8Array(await request.arrayBuffer());
    // The Worker names the digest it signed, which the backend checks its signature over before it reads the body (backend API spec, rule 11).
    const digest = encodeBase64url(new Uint8Array(await crypto.subtle.digest("SHA-256", body)));
    const named = request.headers.get("sylo-body-digest") === digest;
    const answer = named ? this.#route(request, url, target, body) : Response.json({ error: "bad_signature" }, { status: 401 });
    this.answered.push({ target, status: answer.status });
    return answer;
  }

  #route(request: Request, url: URL, target: string, body: Uint8Array): Response {
    const headers: Record<string, string[]> = {};
    for (const [name, value] of request.headers) {
      headers[name] = [value];
    }
    const verified = this.#crypto.verifyRequest({
      keys: this.#keys,
      now: Date.now(),
      method: request.method,
      target,
      headers,
      body,
      seen: [],
    });
    if (!verified.ok) {
      return Response.json({ error: verified.code }, { status: 401 });
    }
    if (verified.intent !== null) {
      return Response.json({ error: "invalid_request" }, { status: 400 });
    }
    const person = this.#people.get(verified.account);
    if (person === undefined) {
      return Response.json({ error: "unknown_account" }, { status: 404 });
    }
    if (request.method === "GET" && url.pathname === "/v1/bundle") {
      const from = Number(url.searchParams.get("from") ?? "0");
      const heads = person.heads.slice(0, this.servesUpTo ?? person.heads.length).slice(from);
      return Response.json({ heads: heads.map(encodeBase64url) });
    }
    if (request.method === "POST" && url.pathname === "/v1/releases") {
      return this.#log(person, body);
    }
    const [, , route, intent] = url.pathname.split("/");
    if (request.method === "GET" && route === "deposits" && intent !== undefined && decodeBase64url(intent)?.length === 32) {
      const deposit = this.#deposits.get(`${verified.account}/${intent}`);
      return deposit === undefined
        ? Response.json({ error: "deposit_not_found" }, { status: 404 })
        : Response.json({ deposit: encodeBase64url(deposit), at: Date.now() });
    }
    return Response.json({ error: "caller_not_allowed" }, { status: 403 });
  }

  /** The receipts taken for a person, each once. */
  releasesLogged(person: TestPerson): Uint8Array[] {
    return this.logged.get(person.accountText) ?? [];
  }

  /** Rule 175: the receipt checked as the backend checks it (the account, the Worker's key, its signature), and kept once. */
  #log(person: TestPerson, body: Uint8Array): Response {
    if (this.releaseStatus !== undefined) {
      const refusal = this.releaseRefusal ?? { error: this.releaseStatus < 500 ? "quota_exceeded" : "unavailable" };
      return Response.json(refusal, { status: this.releaseStatus });
    }
    const sent = (JSON.parse(new TextDecoder().decode(body)) as { receipt?: string }).receipt;
    const receipt = sent === undefined ? undefined : decodeBase64url(sent);
    if (receipt === undefined) {
      return Response.json({ error: "malformed" }, { status: 400 });
    }
    const decoded = ok(this.#crypto.decodeObject("receipt", receipt));
    const seq = Number(decoded.object.seq);
    const previous = seq > 1 && decoded.object.prev instanceof Uint8Array ? { id: decoded.object.prev, seq: seq - 1 } : undefined;
    const chain = ok(this.#crypto.openChain({ heads: person.heads, pinned: null })).chain;
    const verified = chain.verifyReceipt({ keyreleasePk: workerKeys(this.#crypto).signPk, receipt, ...(previous === undefined ? {} : { previous }) });
    if (!verified.ok) {
      return Response.json({ error: "receipt_refused", detail: verified.code }, { status: 403 });
    }
    const kept = this.logged.get(person.accountText) ?? [];
    if (!kept.some((each) => each.length === receipt.length && each.every((byte, index) => byte === receipt[index]))) {
      this.logged.set(person.accountText, [...kept, receipt]);
    }
    return Response.json({ seq: kept.length + 1, at: Date.now(), hash: encodeBase64url(new Uint8Array(32)) });
  }
}
