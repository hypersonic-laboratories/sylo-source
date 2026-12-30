// A person and a backend for the tests, in workerd. The person is a dev device of the crypto core that makes an account and signs session
// intents for a Sylo's activation, sealing the keys to it as a device's `session` frame carries them, and routine intents with their deposits.
// The backend serves the routes your Sylo calls (backend API spec), checking each request as the real one does through the core: the service
// signature, the intent, the activation request with a routine's receipt and each envelope's header, and it keeps what a dump of its database
// would show. It also serves the key-release Worker's routes, `get_bundle`, `get_deposit` and `post_release` (rules 104 and 110), to that Worker's key alone.

import { type BundleChain, type DevDevice, SyloCrypto, type TapeMap } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { matchRoute, postNotifyBodySchema } from "@sylo/protocol/api/routes";
import { checkIntentNow, receiptEntryKey } from "@sylo/protocol/api/rules";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { MEMORY_KINDS } from "@sylo/protocol/client/drive";
import type { SessionFrame } from "@sylo/protocol/client/frames";
import { drawId } from "./ids.ts";

/** The backend the tests' Sylos reach, as the test bindings name it. */
export const TEST_BACKEND_URL = "https://backend.example.invalid";
/** The edge's service key in the test bindings: a 32-byte seed of sevens, by this name. */
export const TEST_SERVICE_KEY_NAME = "edge-test";
const TEST_SERVICE_SEED_BYTE = 7;
/** The key-release Worker's service key in the test bindings: a seed of nines, by this name. */
const WORKER_KEY_NAME = "keyrelease-test";
const WORKER_SEED_BYTE = 9;
/** The key-release Worker's generation 1 secret in the test bindings: 32 fives, whose public keys the test key set lists. */
const WORKER_SECRET_BYTE = 5;
const HOUR = 3_600_000;

/** The key-release Worker's public keys, as the tests' builds carry them: deposits are sealed to `recipient`, receipts checked with `sign`. */
export function testWorkerKeys(crypto: SyloCrypto): { readonly sign: Uint8Array; readonly recipient: Uint8Array } {
  const worker = crypto.importKeyRelease(new Uint8Array(32).fill(WORKER_SECRET_BYTE));
  return { sign: worker.signPk, recipient: worker.recipientPk };
}

function ok<T extends { readonly ok: boolean }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) {
    throw new Error(`refused: ${JSON.stringify(result)}`);
  }
  return result as Extract<T, { ok: true }>;
}

export interface SessionOptions {
  readonly kind?: "session" | "sub";
  readonly scopes?: readonly { readonly scope: string; readonly epoch: number }[];
  readonly nbf?: number;
  readonly exp?: number;
  readonly reads?: number;
  /** Another device of the person's to sign it, such as one that joined the account with the recovery words; the first one unless given. */
  readonly device?: DevDevice;
}

/** What a routine intent signs (crypto objects spec, rule 67), each as the card gave it unless an option says otherwise. */
export interface RoutineOptions {
  readonly routine?: string;
  readonly role?: "background" | "passcode";
  readonly schedule?: TapeMap;
  readonly scopes?: readonly { readonly scope: string; readonly epoch: number }[];
  readonly nbf?: number;
  readonly exp?: number;
  /** Its release budget, in place of the one the key release spec's rule 16 gives. */
  readonly releases?: number;
  /**
   * The allowances object's id its `ext` names (crypto objects spec, rule 217): by default the card's, when it carries one; `none` for a device
   * that doesn't carry them, or other bytes for one that names another.
   */
  readonly allow?: "none" | Uint8Array;
  /**
   * The skills its `ext` names (crypto objects spec, rule 227), each the SHA-256 of a body: by default the card's, when it carries any; `none` for a device
   * that signs without them, or other hashes for one that names others.
   */
  readonly skills?: "none" | readonly Uint8Array[];
  /** A look routine's intent (crypto objects spec, rules 32 and 67): `!look` in its `ext`, and the background key signs it unless `role` says otherwise. */
  readonly look?: true;
  /** The older look mark, `!check-in`, which a verifier still accepts until the last such root lapses (crypto objects spec, rule 67). */
  readonly checkIn?: true;
}

/** A routine intent or renewal a person signed: its bytes in base64url, as `routine_intent` carries them, its id, and its routine. */
export interface SignedRoutine {
  readonly intent: string;
  readonly bytes: Uint8Array;
  readonly id: Uint8Array;
  readonly routine: string;
}

const DAY = 86_400_000;

export interface ApprovalOptions {
  readonly role?: "background" | "passcode";
  /** Another action object's id, in place of the card's. */
  readonly action?: Uint8Array;
  readonly nbf?: number;
  readonly exp?: number;
}

/** A person's dev device and account. */
/** The skills an intent signs: the card's, the ones a test gives, or none. */
/** The extensions a routine intent carries: the allowances object, the skills, and the look mark. */
function routineExt(allow: Uint8Array | undefined, skills: readonly Uint8Array[] | undefined, look: boolean, checkIn = false): TapeMap {
  return {
    ...(allow === undefined ? {} : { allow }),
    ...(skills === undefined ? {} : { skills: [...skills] }),
    ...(look ? { "!look": true } : {}),
    ...(checkIn ? { "!check-in": true } : {}),
  };
}

function skillsSigned(
  shown: readonly { readonly hash: string }[] | undefined,
  given: readonly Uint8Array[] | "none" | undefined,
): readonly Uint8Array[] | undefined {
  if (given === "none") {
    return undefined;
  }
  return given ?? shown?.map((skill) => Uint8Array.from(skill.hash.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16)));
}

export class TestPerson {
  readonly crypto: SyloCrypto;
  readonly device: DevDevice;
  readonly account: Uint8Array;
  readonly heads: Uint8Array[];
  readonly chain: BundleChain;

  constructor(scopes: readonly string[] = ["connectors", "conversation", "core"]) {
    this.crypto = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
    this.device = this.crypto.createDevDevice();
    const at = Date.now() - 60_000;
    const { head } = ok(this.device.genesis({ at, epochs: scopes.map((scope) => ({ scope, epoch: 1, from: at })) }));
    const opened = ok(this.crypto.openChain({ heads: [head], pinned: null }));
    this.account = opened.account;
    this.heads = [head];
    this.chain = opened.chain;
  }

  /** The name of this person's Sylo: their account, then the slot. */
  get name(): string {
    return `${encodeBase64url(this.account)}.main`;
  }

  /**
   * `scope` at its current epoch by this person's chain, as a device names it in an intent (crypto objects spec, rule 24): 1 until a head turns
   * it, as a take-in does (rule 290).
   */
  current(scope: string): { readonly scope: string; readonly epoch: number } {
    const current = this.chain.currentEpoch(scope, Date.now());
    return { scope, epoch: current.ok ? current.epoch : 1 };
  }

  /** A session (or sub-) intent for the activation `activationKey` names, and its keys sealed to it, as a `session` frame. */
  session(activationKey: string, options: SessionOptions = {}): SessionFrame & { readonly id: Uint8Array } {
    const keyObject = decodeBase64url(activationKey);
    if (keyObject === undefined) {
      throw new Error("not an activation key");
    }
    const now = Date.now();
    const members: TapeMap = {
      kind: options.kind ?? "session",
      account: this.account,
      bundle: this.chain.last().head,
      scopes: [...(options.scopes ?? [this.current("conversation"), this.current("core")])],
      nbf: options.nbf ?? now - 1000,
      // A session lives an hour at most (crypto objects spec, rule 69).
      exp: options.exp ?? now + HOUR - 1000,
      reads: options.reads ?? 1000,
      aud: ok(this.crypto.decodeObject("activation-key", keyObject)).id,
      ...(options.kind === "sub" ? { parent: new Uint8Array(32).fill(1) } : {}),
    };
    const device = options.device ?? this.device;
    const intent = ok(device.sign("intent", members, "background")).signed;
    const sealed = ok(device.sealIntentKeys({ activationKey: keyObject, intent })).sealed;
    const id = ok(this.crypto.decodeObject("intent", intent)).id;
    return { type: "session", intent: encodeBase64url(intent), sealedKeys: encodeBase64url(sealed), id };
  }

  /**
   * A new device joining the account with the recovery words the first device shows (backend API spec, rule 98): the account root key from the
   * wrap, its own keys, and the next head adding it to the devices, which the backend then serves.
   */
  join(): DevDevice {
    const { words, wrap } = this.device.recovery(this.chain);
    const joining = ok(this.crypto.recoverDevDevice({ chain: this.chain, words, wrap })).device;
    const last = this.chain.last();
    const listed = ok(this.crypto.decodeObject("bundle", this.heads.at(-1) ?? new Uint8Array())).object;
    const devices = [...(listed.devices as TapeMap[]), joining.deviceEntry()];
    devices.sort((a, b) => compareBytes(a.id as Uint8Array, b.id as Uint8Array));
    const members: TapeMap = { seq: last.seq + 1, account: this.account, prev: last.head, at: Date.now(), devices, scopes: listed.scopes as TapeMap[] };
    const { head } = ok(joining.signHead(members));
    ok(this.chain.extend(head));
    this.heads.push(head);
    return joining;
  }

  /**
   * An approval of the action object an approval card carries (`action`, in base64url), as the app signs one (crypto objects spec, rule 77):
   * with the presence key unless `role` says otherwise, for one use, from now until an hour from now unless the options say otherwise.
   */
  approval(action: string, options: ApprovalOptions = {}): string {
    const bytes = decodeBase64url(action);
    if (bytes === undefined) {
      throw new Error("not an action object");
    }
    const now = Date.now();
    const members: TapeMap = {
      account: this.account,
      bundle: this.chain.last().head,
      action: options.action ?? ok(this.crypto.decodeObject("action", bytes)).id,
      count: 1,
      nbf: options.nbf ?? now,
      exp: options.exp ?? now + HOUR,
    };
    return encodeBase64url(ok(this.device.sign("approval", members, options.role ?? "passcode")).signed);
  }

  /**
   * A Transcendence envelope the device signs with its presence key at the person's yes (crypto objects spec, rules 166 and 167), as
   * `envelope_set` carries it: each cap not given at its default, in force from now for 30 days unless the options say otherwise.
   */
  envelope(
    call: { readonly perDay?: number; readonly minutes?: number; readonly own?: boolean; readonly share?: boolean } = {},
    options: { readonly nbf?: number; readonly exp?: number } = {},
  ): string {
    const now = Date.now();
    const nbf = options.nbf ?? now;
    const { members } = ok(
      this.crypto.envelopeMembers({ account: this.account, bundle: this.chain.last().head, nbf, exp: options.exp ?? nbf + 30 * DAY, call }),
    );
    return encodeBase64url(ok(this.device.sign("transcendence", members, "passcode")).signed);
  }

  /** A cancel statement the device signs, naming an intent, a routine or a task (crypto objects spec, rule 97). */
  cancel(target: TapeMap): Uint8Array {
    return ok(this.device.sign("cancel", { account: this.account, bundle: this.chain.last().head, at: Date.now(), ...target }, "background")).signed;
  }

  /**
   * A routine intent answering a routine card, as the app signs one (client protocol, rule 113): a new routine's id unless the card names one,
   * the card's schedule and each of its scopes at its current epoch, for 400 days, its budgets as the key release spec's rule 16 says, with the presence
   * key unless `role` says otherwise.
   */
  routineIntent(
    card: {
      readonly schedule: TapeMap;
      readonly scopes: readonly string[];
      readonly routine?: string;
      readonly allow?: string;
      readonly skills?: readonly { readonly hash: string }[];
    },
    options: RoutineOptions = {},
  ): SignedRoutine {
    const now = Date.now();
    const nbf = options.nbf ?? now - 1000;
    const exp = options.exp ?? nbf + 400 * DAY;
    const schedule = options.schedule ?? card.schedule;
    const times = Array.isArray(schedule.at) ? schedule.at.length : 1;
    const releases = options.releases ?? Math.min(100_000, times * Math.ceil((exp - nbf) / DAY) + 1);
    // Never one starting with `-`, which a test's `sylo schedule run --id` would read as a flag.
    const routine = options.routine ?? card.routine ?? drawId();
    const members: TapeMap = {
      kind: "routine",
      account: this.account,
      bundle: this.chain.last().head,
      scopes: [...(options.scopes ?? card.scopes.map((scope) => this.current(scope)))],
      nbf,
      exp,
      reads: Math.min(1_000_000, 200 * releases),
      releases,
      routine,
      schedule,
    };
    const shown = card.allow === undefined ? undefined : ok(this.crypto.decodeObject("allowances", decodeBase64url(card.allow) ?? new Uint8Array())).id;
    const allow = options.allow === "none" ? undefined : (options.allow ?? shown);
    const skills = skillsSigned(card.skills, options.skills);
    const asLook = options.look === true || options.checkIn === true;
    const ext = routineExt(allow, skills, options.look === true, options.checkIn === true);
    return this.#signed(Object.keys(ext).length === 0 ? members : { ...members, ext }, options.role ?? (asLook ? "background" : "passcode"), routine);
  }

  /**
   * A task intent answering an open `task_key` (client protocol, rule 1023), as the app signs one: the request's scopes each at its current epoch, for 31 days, the
   * budgets the key release spec's rule 69 names, with the presence key unless `role` says otherwise.
   */
  taskIntent(
    request: { readonly task?: string; readonly scopes?: readonly string[] },
    options: {
      readonly scopes?: readonly string[];
      readonly task?: string;
      readonly exp?: number;
      readonly nbf?: number;
      readonly releases?: number;
      readonly reads?: number;
      readonly role?: "background" | "passcode";
      readonly kind?: string;
      /** The device that signs it: the first one unless given. */
      readonly device?: DevDevice;
    } = {},
  ): SignedRoutine {
    const now = Date.now();
    const nbf = options.nbf ?? now - 1000;
    const task = options.task ?? request.task ?? drawId();
    const names = options.scopes ?? request.scopes ?? ["conversation", "core"];
    const releases = options.releases ?? 1000;
    const members: TapeMap = {
      kind: options.kind ?? "task",
      account: this.account,
      bundle: this.chain.last().head,
      scopes: [...names].sort().map((scope) => this.current(scope)),
      nbf,
      exp: options.exp ?? nbf + 31 * DAY,
      reads: options.reads ?? Math.min(1_000_000, 200 * releases),
      releases,
      task,
    };
    return this.#signed(members, options.role ?? "passcode", task, options.device);
  }

  /** A renewal of `root` at `scopes`, as a device signs one silently when epochs turn (key release spec, rule 40). */
  renewal(root: SignedRoutine, scopes: readonly { readonly scope: string; readonly epoch: number }[], options: { readonly nbf?: number } = {}): SignedRoutine {
    const decoded = ok(this.crypto.decodeObject("intent", root.bytes)).object;
    const members: TapeMap = {
      kind: "renewal",
      account: this.account,
      bundle: this.chain.last().head,
      scopes: [...scopes],
      nbf: options.nbf ?? Date.now() - 500,
      exp: Number(decoded.exp),
      parent: root.id,
    };
    return this.#signed(members, "background", root.routine);
  }

  /**
   * A browser's grant (crypto objects spec, rule 116): a web intent naming its session key `browser`, signed with the presence key of `device`
   * (the first one unless given), for 12 hours unless `exp` says otherwise, naming the scopes the apps name at their current epochs (`scopes` says which, connectors, conversation and core by default); `view` writes `ext.view`, as an approver of crypto objects 1.40 does.
   */
  grant(
    browser: Uint8Array,
    options: {
      readonly device?: DevDevice;
      readonly exp?: number;
      readonly releases?: number;
      readonly view?: boolean;
      readonly scopes?: readonly string[];
    } = {},
  ): SignedRoutine {
    const now = Date.now();
    const members: TapeMap = {
      kind: "web",
      account: this.account,
      bundle: this.chain.last().head,
      scopes: (options.scopes ?? ["connectors", "conversation", "core"]).map((scope) => this.current(scope)),
      nbf: now - 1000,
      exp: options.exp ?? now + 12 * HOUR,
      reads: 1_000_000,
      releases: options.releases ?? 100_000,
      browser,
      ...(options.view === true ? { ext: { view: true } } : {}),
    };
    const bytes = ok((options.device ?? this.device).sign("intent", members, "passcode")).signed;
    return { intent: encodeBase64url(bytes), bytes, id: ok(this.crypto.decodeObject("intent", bytes)).id, routine: "" };
  }

  /** The next head of the chain, without `device`, signed by the first device, which the backend then serves: a device removed (rule 140). */
  remove(device: DevDevice): Uint8Array {
    const last = this.chain.last();
    const listed = ok(this.crypto.decodeObject("bundle", this.heads.at(-1) ?? new Uint8Array())).object;
    const gone = device.deviceEntry().id as Uint8Array;
    const devices = (listed.devices as TapeMap[]).filter((entry) => compareBytes(entry.id as Uint8Array, gone) !== 0);
    const members: TapeMap = { seq: last.seq + 1, account: this.account, prev: last.head, at: Date.now(), devices, scopes: listed.scopes as TapeMap[] };
    const { head } = ok(this.device.signHead(members));
    ok(this.chain.extend(head));
    this.heads.push(head);
    return head;
  }

  /**
   * The next head of the chain, listing the first device under the same id with the keys of another device: its keys replaced and it not removed, as a
   * head the account's identity key signs on its own may do (crypto objects spec, rule 115). What the first device signed no longer verifies.
   */
  replaceKeys(): Uint8Array {
    const last = this.chain.last();
    const listed = ok(this.crypto.decodeObject("bundle", this.heads.at(-1) ?? new Uint8Array())).object;
    const own = this.device.deviceEntry().id as Uint8Array;
    const replacement = this.crypto.createDevDevice().deviceEntry();
    const devices = (listed.devices as TapeMap[]).map((entry) =>
      compareBytes(entry.id as Uint8Array, own) === 0 ? { ...entry, keys: replacement.keys } : entry,
    );
    const members: TapeMap = { seq: last.seq + 1, account: this.account, prev: last.head, at: Date.now(), devices, scopes: listed.scopes as TapeMap[] };
    const { head } = ok(this.device.signHead(members));
    ok(this.chain.extend(head));
    this.heads.push(head);
    return head;
  }

  /**
   * The next head of the chain, adding epoch `epoch` of `scope`, which the backend then serves (rule 61). `from` is a minute ago unless given: within one
   * scope it must be later than the epoch before's, which two turns in the same millisecond of a test's clock aren't.
   */
  addEpoch(scope: string, epoch: number, from: number = Date.now() - 60_000): Uint8Array {
    const last = this.chain.last();
    const listed = ok(this.crypto.decodeObject("bundle", this.heads.at(-1) ?? new Uint8Array())).object;
    const entry = this.device.epochEntry({ scope, epoch, from });
    const scopes = [...(listed.scopes as TapeMap[]), entry].sort(scopeOrder);
    const members: TapeMap = { seq: last.seq + 1, account: this.account, prev: last.head, at: Date.now(), devices: listed.devices as TapeMap[], scopes };
    const { head } = ok(this.device.signHead(members));
    ok(this.chain.extend(head));
    this.heads.push(head);
    return head;
  }

  #signed(members: TapeMap, role: "background" | "passcode", routine: string, device: DevDevice = this.device): SignedRoutine {
    const bytes = ok(device.sign("intent", members, role)).signed;
    return { intent: encodeBase64url(bytes), bytes, id: ok(this.crypto.decodeObject("intent", bytes)).id, routine };
  }

  /** Seals a record's payload as the person's device writes one, for a test that puts a record your Sylo didn't write. */
  seal(scope: string, ctx: TapeMap, plaintext: string): Uint8Array {
    const context = ctx as Readonly<Record<string, string | number>>;
    return ok(this.device.seal({ chain: this.chain, scope, ctx: context, plaintext: new TextEncoder().encode(plaintext), now: Date.now() })).envelope;
  }

  /** Opens a record the person's Sylo sealed, as a device reads one. */
  open(scope: string, ctx: TapeMap, envelope: Uint8Array): string {
    const opened = ok(this.device.open({ chain: this.chain, scope, ctx: ctx as Readonly<Record<string, string | number>>, envelope, authenticated: true }));
    return new TextDecoder().decode(opened.plaintext);
  }

  /** The deposit a device makes for a routine intent or renewal (key release spec, rule 38): its keys sealed to the Worker's recipient. */
  deposit(intent: SignedRoutine): Uint8Array {
    return ok(this.device.deposit({ keyreleasePk: testWorkerKeys(this.crypto).recipient, intent: intent.bytes })).deposit;
  }

  /** An Unlock Log entry your Sylo or the backend wrote, opened and decoded as a device reads one (backend API spec, rules 67 and 75). */
  logEntry(envelope: Uint8Array): TapeMap {
    const opened = ok(
      this.device.open({ chain: this.chain, scope: "core", ctx: { use: "unlock-log", account: this.account }, envelope, authenticated: false }),
    );
    return ok(this.crypto.decodeObject("unlock-log-entry", opened.plaintext)).object;
  }
}

/** A browser the person logged in: a session key of WebCrypto's, not extractable, which signs a companion proof for each connection it opens. */
export class TestBrowser {
  readonly publicKey: Uint8Array;
  readonly #privateKey: CryptoKey;
  readonly #crypto = SyloCrypto.instantiate(cryptoModule, { environment: "local" });

  private constructor(publicKey: Uint8Array, privateKey: CryptoKey) {
    this.publicKey = publicKey;
    this.#privateKey = privateKey;
  }

  static async create(): Promise<TestBrowser> {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])) as CryptoKeyPair;
    return new TestBrowser(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer), pair.privateKey);
  }

  /** The companion proof for a connection whose `welcome` carried `activationKey` and `challenge` (crypto objects spec, rule 117). */
  async proof(input: {
    readonly account: Uint8Array;
    readonly grant: Uint8Array;
    readonly activationKey: string;
    readonly challenge: string;
  }): Promise<string> {
    const aud = ok(this.#crypto.decodeObject("activation-key", decodeBase64url(input.activationKey) ?? new Uint8Array())).id;
    const challenge = decodeBase64url(input.challenge) ?? new Uint8Array();
    const prepared = ok(this.#crypto.prepareCompanion({ account: input.account, grant: input.grant, browser: this.publicKey, aud, challenge }));
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.#privateKey, prepared.message.slice());
    return encodeBase64url(ok(this.#crypto.finishCompanion({ body: prepared.body, browser: this.publicKey, signature: new Uint8Array(signature) })).proof);
  }
}

/** The kind a notify body names, or "" for a body that names none. */
function notifyKind(body: Uint8Array): string {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    return typeof parsed === "object" && parsed !== null && "kind" in parsed && typeof parsed.kind === "string" ? parsed.kind : "";
  } catch {
    return "";
  }
}

/** The receipt a read was made under, in base64url, for the read's log entry. */
function receiptOf(granted: Granted): { readonly receipt?: string } {
  return granted.receipt === undefined ? {} : { receipt: encodeBase64url(granted.receipt) };
}

/** Scope order (crypto objects spec, rule 44): by the scope's bytes, a prefix first, then by epoch. */
function scopeOrder(a: TapeMap, b: TapeMap): number {
  const encoder = new TextEncoder();
  const byScope = compareBytes(encoder.encode(String(a.scope)), encoder.encode(String(b.scope)));
  return byScope === 0 ? Number(a.epoch) - Number(b.epoch) : byScope;
}

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return a.length - b.length;
}

/** A record as the backend keeps it. */
export interface KeptRecord {
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  /** Empty for a deletion. */
  readonly envelope: Uint8Array;
  readonly at: number;
  /** The newest version is a deletion (rule 31). */
  readonly deleted?: true;
  /** For a deletion, the bytes of the envelope it replaced: the backend keeps the deletion for good and counts the smaller of 256 and these (rule 79). */
  readonly was?: number;
}

/** The bytes a tombstone counts at most (backend API, rule 79): a deleted record's and a deleted blob's. */
const TOMBSTONE_BYTES = 256;

/** What a record counts in the usage (rule 79): its newest envelope's bytes, or, for a deletion, the smaller of 256 and the bytes it replaced. */
function recordCounted(record: KeptRecord): number {
  return record.deleted === true ? Math.min(TOMBSTONE_BYTES, record.was ?? 0) : record.envelope.length;
}

/** A request the backend answered: what was asked, and the status and code of its answer. */
export interface Answered {
  readonly method: string;
  readonly target: string;
  readonly status: number;
  readonly code?: string;
}

class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  readonly conflicts: readonly { readonly index: number; readonly version: number }[];

  constructor(status: number, code: string, conflicts: readonly { readonly index: number; readonly version: number }[] = []) {
    super(code);
    this.status = status;
    this.code = code;
    this.conflicts = conflicts;
  }
}

/** What a service request's signature check found. */
interface Service {
  readonly key: string;
  readonly account: string;
  readonly intent: string | null;
  readonly time: number;
  readonly nonce: Uint8Array;
}

/** An Unlock Log entry as the backend keeps it (rules 65 and 68): who sent it, under which intent, with which receipt, and its envelope. */
export interface KeptLogEntry {
  readonly seq: number;
  readonly writer: "service";
  readonly id: string;
  /** The intent the request was made under, in base64url. */
  readonly intent: string;
  readonly envelope: Uint8Array;
}

/** The intent a request was made under, verified, with the receipt it carried under a routine intent. */
interface Granted {
  readonly scopes: readonly string[];
  readonly receipt: Uint8Array | undefined;
  /** Whether the intent had ended since the release this request records (`checkIntentNow`): its entry is kept under the receipt's key. */
  readonly late: boolean;
}

/** A request as the backend reads it. */
interface Received {
  readonly method: string;
  readonly target: string;
  readonly url: URL;
  readonly headers: Headers;
  readonly body: Uint8Array;
}

/**
 * How the backend is down: the network fails (fetch rejects), it can't serve at all (503 `unavailable`, rule 8), or a proxy in front of it
 * answers with a page of its own (502, not JSON).
 */
export type Outage = "network" | "unavailable" | "proxy";

/** The backend of one or more people. Tests hand it the Worker's requests for its address. */
export class TestBackend {
  readonly #crypto: SyloCrypto;
  readonly #serviceKeys: Readonly<Record<string, Uint8Array>>;
  /** The key-release Worker's signing key, from the build's key set: what receipts are checked with (rule 84). */
  readonly #workerSign: Uint8Array;
  readonly #people = new Map<string, TestPerson>();
  readonly #intents = new Map<string, Uint8Array>();
  /** Each applied changeset's body, by account and idempotency key (rule 39, step 1). */
  readonly #changesets = new Map<string, string>();
  readonly #deposits = new Map<string, Uint8Array>();
  /** Every record by account, then scope, kind and id. */
  readonly records = new Map<string, KeptRecord>();
  /** How many put-back requests of records came (rule 172). */
  backRequests = 0;
  /** Every blob stored (rule 47), by account and id: its scope and envelope, as a dump of the bucket would show it. */
  readonly blobs = new Map<string, { readonly scope: string; readonly envelope: Uint8Array }>();
  /**
   * What a deleted blob leaves, kept for good (rule 52): its scope and the bytes it counts, the smaller of 256 and the envelope it was first uploaded as (rule 79).
   * They are no blob any more (`blobs` leaves them out, as `list_blobs` does), but they are counted in the usage, so a test sees what a Drive of many deletions
   * counts that nothing the Drive holds explains.
   */
  readonly tombstones = new Map<string, { readonly scope: string; readonly bytes: number }>();
  /** The most bytes of blobs one account may hold, past which a put is refused `quota_exceeded`; none when undefined. */
  blobQuota: number | undefined;
  /** The limit `GET /v1/usage` reports, when a test wants the account near it. */
  usageLimit: number | undefined;
  /** What `PUT /v1/usage/room` kept for each account (rule 176): the bytes past the plan the balance carries, and a test limit (staging only). */
  readonly rooms = new Map<string, { extra: number; testLimit: number | null; docs: boolean }>();
  /** Every body `PUT /v1/usage/room` took, in order, for the test that wants to see what the edge told and how often. */
  readonly roomCalls: { readonly extra: number; readonly testLimit?: number | null; readonly docs?: "blobs" | "object" }[] = [];
  /** Fails the next `PUT /v1/usage/room` this many times with a 503, for the test of a tell that did not get through. */
  roomFailures = 0;
  /** The plan `GET /v1/plan` answers for every account (rule 174). */
  plan: "free" | "plus" | "pro" | "max" = "free";
  /** Requests for the plan, kept apart so the edge's other requests stay as they were: any Sylo may read it at any time. */
  readonly planAnswered: Answered[] = [];
  /** Each read's Unlock Log entry: the intent's id, the records served, and the receipt of the release the read was made under. */
  readonly reads: { readonly intent: string; readonly items: readonly string[]; readonly receipt?: string }[] = [];
  /** The entries your Sylo appended to each person's Unlock Log, by account, in order. */
  readonly unlockLog = new Map<string, KeptLogEntry[]>();
  /** Requests from your Sylo's edge, and what each was answered. */
  readonly answered: Answered[] = [];
  /** Requests from the key-release Worker, kept apart so the edge's stay as they were. */
  readonly workerAnswered: Answered[] = [];
  /**
   * What `get_people_self` answers for an account (rule 207), by its id in base64url: its blocks, its standing, its card, the accounts its test pairs name, its
   * contacts and its line's first statement and newest one (rule 239). One not set answers no block, a good standing, no contact, and none of the others.
   */
  readonly peopleSelf = new Map<
    string,
    {
      blocks?: readonly string[];
      restricted?: boolean;
      termsOk?: boolean;
      card?: Uint8Array;
      testPeers?: readonly string[];
      contacts?: readonly string[];
      first?: Uint8Array;
      tip?: { readonly n: number; readonly id: Uint8Array };
    }
  >();
  /** The person records `get_person` serves (rule 204), by account id in base64url: the line from its statement 0, and the newest card. */
  readonly personRecords = new Map<string, { line: readonly Uint8Array[]; card?: Uint8Array }>();
  /**
   * The contact rows of the people spec's rule 53, as `owner contact` in base64url, each one direction of a link. From 1.6 a person record is served to the
   * other account of a row either way (rule 34), as to a test pair's.
   */
  readonly contactRows = new Set<string>();
  /** Each `get_person` asked, in order: who asked, for whom, and from which statement. */
  readonly personAsked: { readonly asker: string; readonly account: string; readonly n: number }[] = [];
  /** How many times `get_people_self` was asked, by account. */
  readonly selfAsked = new Map<string, number>();
  /** Set, `get_people_self` is refused `unavailable`. */
  selfOutage: boolean = false;
  /** The id of every intent registered (rule 27), in order. */
  readonly registered: string[] = [];
  /** What each cancel statement posted named, as `post_cancel` records it: by account, then what it names. */
  readonly cancels: string[] = [];
  /** The id of every changeset posted, those an outage kept from the backend included. */
  readonly changesetIds: string[] = [];
  /** Each notification your Sylo asked for (rule 108): the account it named, and the body as it came, which names only a kind. */
  readonly notified: { readonly account: string; readonly body: unknown }[] = [];
  /** While true, the backend is one from before sealed notices: a notify body with a notice in it is refused as unknown (rule 108). */
  refuseNotices: boolean = false;
  /** While set, the backend is down this way: every request fails, and the backend keeps nothing. */
  outage: Outage | undefined;
  /** While set, `post_unlock_log` fails this way and appends nothing: a backend that can't log a release. */
  logOutage: Outage | undefined;
  /** While set, `post_release` fails this way and appends nothing: the key-release Worker can't have its receipt logged, and answers nothing (key release spec, rule 31). */
  releaseOutage: Outage | undefined;
  /** While false, `post_release` answers and keeps nothing: the entries of a Worker from before it logged its receipts itself, which its object logs. */
  workerLogs: boolean = true;
  /** What the next entries of the Unlock Log are refused with, in order, each in place of being taken: a backend that answers and will not log. */
  readonly logRefusals: { readonly status: number; readonly code: string }[] = [];
  /** What the next changesets are refused with, in order, each in place of being checked: a backend that can't take one, and applies none of it. */
  readonly changesetRefusals: { readonly status: number; readonly code: string }[] = [];

  constructor(...people: TestPerson[]) {
    this.#crypto = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
    const publicKey = this.#crypto.importServiceKey(new Uint8Array(32).fill(TEST_SERVICE_SEED_BYTE)).publicKey();
    const workerKey = this.#crypto.importServiceKey(new Uint8Array(32).fill(WORKER_SEED_BYTE)).publicKey();
    this.#serviceKeys = { [TEST_SERVICE_KEY_NAME]: publicKey, [WORKER_KEY_NAME]: workerKey };
    this.#workerSign = testWorkerKeys(this.#crypto).sign;
    for (const person of people) {
      this.#people.set(encodeBase64url(person.account), person);
    }
  }

  /** The account is purged: every request for it is refused `unknown_account` from here on. */
  purged(person: TestPerson): void {
    this.#people.delete(encodeBase64url(person.account));
  }

  /** A device's deposit for an intent (rule 99's `put_deposit`), kept for the key-release Worker to fetch. */
  putDeposit(person: TestPerson, intent: SignedRoutine, deposit: Uint8Array = person.deposit(intent)): void {
    this.#deposits.set(`${encodeBase64url(person.account)}/${encodeBase64url(intent.id)}`, deposit);
  }

  deleteDeposit(person: TestPerson, intent: SignedRoutine): void {
    this.#deposits.delete(`${encodeBase64url(person.account)}/${encodeBase64url(intent.id)}`);
  }

  /** The `release` entries in a person's Unlock Log, decoded as a device reads them: each one's receipt. */
  releasesLogged(person: TestPerson): Uint8Array[] {
    return (this.unlockLog.get(encodeBase64url(person.account)) ?? []).flatMap((entry) => {
      const body = person.logEntry(entry.envelope);
      return body.event === "release" && body.receipt instanceof Uint8Array ? [body.receipt] : [];
    });
  }

  /** Keeps a record for a person as if a changeset had put it. */
  putRecord(person: TestPerson, record: Omit<KeptRecord, "at">): void {
    this.records.set(`${encodeBase64url(person.account)}/${record.scope}/${record.kind}/${record.id}`, { ...record, at: Date.now() });
  }

  /** The records of one person, as the backend's database holds them. */
  recordsOf(person: TestPerson): KeptRecord[] {
    const prefix = `${encodeBase64url(person.account)}/`;
    return [...this.records].filter(([key]) => key.startsWith(prefix)).map(([, record]) => record);
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const received: Received = {
      method: request.method,
      target: `${url.pathname}${url.search}`,
      url,
      headers: request.headers,
      body: new Uint8Array(await request.arrayBuffer()),
    };
    if (received.method === "POST" && url.pathname === "/v1/changesets") {
      this.changesetIds.push(String(JSON.parse(new TextDecoder().decode(received.body)).id));
    }
    const fromWorker = received.headers.get("sylo-key") === WORKER_KEY_NAME;
    const edge = url.pathname === "/v1/plan" ? this.planAnswered : this.answered;
    const answered = fromWorker ? this.workerAnswered : edge;
    const outage = this.#outageOf(received);
    if (outage !== undefined) {
      return this.#down(received, outage, answered);
    }
    try {
      const answer = await this.#route(received);
      answered.push({ method: received.method, target: received.target, status: 200 });
      // A blob's bytes are answered as they are (rule 50); every other route answers JSON.
      return answer instanceof Uint8Array ? new Response(answer, { headers: { "content-type": "application/octet-stream" } }) : Response.json(answer);
    } catch (error) {
      if (!(error instanceof Refusal)) {
        throw error;
      }
      answered.push({ method: received.method, target: received.target, status: error.status, code: error.code });
      const conflicts = error.code === "version_conflict" ? { conflicts: error.conflicts } : {};
      return Response.json({ error: error.code, ...conflicts }, { status: error.status });
    }
  }

  /** The outage that fails this request: the whole backend's, or the one of the route it is for. */
  #outageOf(received: Received): Outage | undefined {
    if (received.method !== "POST") {
      return this.outage;
    }
    return this.outage ?? { "/v1/unlock-log": this.logOutage, "/v1/releases": this.releaseOutage }[received.url.pathname];
  }

  #down(received: Received, outage: Outage, answered: Answered[]): Response {
    answered.push({ method: received.method, target: received.target, status: { network: 0, unavailable: 503, proxy: 502 }[outage], code: "outage" });
    if (outage === "network") {
      throw new TypeError("Network connection lost.");
    }
    return outage === "unavailable"
      ? Response.json({ error: "unavailable" }, { status: 503 })
      : new Response("<p>Bad gateway</p>", { status: 502, headers: { "content-type": "text/html" } });
  }

  #route(received: Received): unknown {
    const service = this.#verifyService(received);
    const person = this.#people.get(service.account);
    if (person === undefined) {
      throw new Refusal(404, "unknown_account");
    }
    if (service.key === WORKER_KEY_NAME) {
      return this.#forWorker(received, person, service);
    }
    if (received.url.pathname === "/v1/plan") {
      return { plan: this.plan };
    }
    if (received.method === "PUT" && received.url.pathname === "/v1/usage/room") {
      return this.#putRoom(service.account, received.body);
    }
    const chain = ok(this.#crypto.openChain({ heads: person.heads, pinned: null })).chain;
    this.#refuseHome(received, chain);
    const unscoped = this.#unscoped(received, person, chain, service.account);
    if (unscoped !== undefined) {
      return unscoped;
    }
    const granted = this.#verifyIntent(chain, service, received);
    // Rule 145: what the account's records and blobs use, under an intent of any scope.
    if (received.method === "GET" && received.url.pathname === "/v1/usage") {
      return {
        used: this.#blobBytes(service.account) + this.#recordBytes(person),
        ...this.#roomOf(service.account),
        ...this.#usageSplit(service.account, person),
      };
    }
    return this.#scoped(received, person, service, granted);
  }

  /**
   * Rule 161, step 1: what the backend refuses the edge's key for an account whose Sylo lives on a computer, all but the alert of another person's item and, from
   * the change `chat-alert-from-a-relay`, a chat's alert.
   */
  #refuseHome(received: Received, chain: BundleChain): void {
    const matched = matchRoute(received.method, received.target);
    if (!matched.ok || chain.home() === null) {
      return;
    }
    const { route } = matched.matched;
    const alert = route.name === "post_notify" && ["people", "chat"].includes(notifyKind(received.body));
    if (route.intent === "needed" || route.name === "post_intent" || (route.name === "post_notify" && !alert)) {
      throw new Refusal(409, "home_account");
    }
  }

  /** The limit, reserve and extra `GET /v1/usage` answers an account: a test limit replaces the plan's and the reserve (staging only, rule 176). */
  #roomOf(account: string): { readonly limit: number; readonly reserve: number; readonly extra: number } {
    const room = this.rooms.get(account);
    const testLimit = room?.testLimit ?? null;
    return {
      limit: testLimit ?? this.usageLimit ?? 5_000_000_000,
      // Rule 79: 756 MiB, or 500 MiB once the account's documents are held as blobs (rule 176's `docs`); a test limit has none.
      reserve: testLimit === null ? this.#reserveOf(room?.docs === true) : 0,
      extra: room?.extra ?? 0,
    };
  }

  /** Rule 79: 756 MiB, or 500 MiB once the account's documents are held as blobs. */
  #reserveOf(docs: boolean): number {
    return docs ? 524_288_000 : 792_723_456;
  }

  /** Rule 176: keeps the room the balance carries, and a test limit where the body names one. */
  #putRoom(account: string, body: Uint8Array): unknown {
    if (this.roomFailures > 0) {
      this.roomFailures -= 1;
      throw new Refusal(503, "unavailable");
    }
    const given = JSON.parse(new TextDecoder().decode(body)) as { extra: number; test_limit?: number | null; docs?: "blobs" | "object" };
    const kept = this.rooms.get(account) ?? { extra: 0, testLimit: null, docs: false };
    kept.extra = given.extra;
    if (given.test_limit !== undefined) {
      kept.testLimit = given.test_limit;
    }
    if (given.docs !== undefined) {
      kept.docs = given.docs === "blobs";
    }
    this.rooms.set(account, kept);
    this.roomCalls.push({
      extra: given.extra,
      ...(given.test_limit === undefined ? {} : { testLimit: given.test_limit }),
      ...(given.docs === undefined ? {} : { docs: given.docs }),
    });
    const room = this.#roomOf(account);
    return { extra: room.extra, limit: room.limit, reserve: room.reserve };
  }

  /** The routes that take an intent: records, changesets, the Unlock Log and blobs. */
  #scoped(received: Received, person: TestPerson, service: Service, granted: Granted): unknown {
    const { method, url } = received;
    const [, , section, scope, kind, id] = url.pathname.split("/");
    const intent = service.intent ?? "";
    if (section === "blobs" && scope !== undefined) {
      return this.#blob(service.account, intent, granted, method, scope, received.body);
    }
    const back = this.#back(received, service.account, granted);
    if (back !== undefined) {
      return back;
    }
    if (method === "GET" && url.pathname.startsWith("/v1/records/") && scope !== undefined && kind !== undefined && id !== undefined) {
      return this.#get(person, intent, granted, { scope, kind, id });
    }
    if (method === "GET" && url.pathname.startsWith("/v1/records/") && scope !== undefined && kind !== undefined) {
      return this.#list(person, intent, granted, { scope, kind, after: url.searchParams.get("after") ?? "" });
    }
    if (method === "POST" && url.pathname === "/v1/changesets") {
      const refusal = this.changesetRefusals.shift();
      if (refusal !== undefined) {
        throw new Refusal(refusal.status, refusal.code);
      }
      return this.#changeset(service.account, granted.scopes, received.body);
    }
    if (method === "POST" && url.pathname === "/v1/unlock-log") {
      return this.#appendLog(service.account, intent, received.body, granted);
    }
    throw new Refusal(404, "not_found");
  }

  /** Rules 49, 50 and 52: a blob stored once, under an intent naming its scope; served as its bytes, its read logged; deleted. */
  #blob(account: string, intent: string, granted: Granted, method: string, id: string, body: Uint8Array): unknown {
    const key = `${account}/${id}`;
    const kept = this.blobs.get(key);
    if (method === "GET") {
      if (kept === undefined) {
        throw new Refusal(404, "blob_not_found");
      }
      if (!granted.scopes.includes(kept.scope)) {
        throw new Refusal(403, "not_in_intent");
      }
      this.reads.push({ intent, items: [`blob:${id}`] });
      return kept.envelope;
    }
    if (method === "DELETE") {
      this.#entomb(key);
      return {};
    }
    if (/^pk[gfb]-/.test(id)) {
      return this.#packageBlob(key, id, granted, body);
    }
    const header = this.#crypto.decodeObject("envelope", body);
    const ctx = header.ok ? (header.object.ctx as Record<string, unknown>) : {};
    if (!header.ok || ctx.use !== "blob" || ctx.id !== id || typeof ctx.scope !== "string") {
      throw new Refusal(400, "wrong_context");
    }
    if (!granted.scopes.includes(ctx.scope)) {
      throw new Refusal(403, "not_in_intent");
    }
    this.#refuseSecond(key, body);
    const quota = this.#blobQuotaOf(account);
    if (quota !== undefined && kept === undefined && this.#blobBytes(account) + body.length > quota) {
      throw new Refusal(403, "quota_exceeded");
    }
    this.blobs.set(key, { scope: ctx.scope, envelope: body });
    return { id, scope: ctx.scope, size: body.length, at: Date.now() };
  }

  /**
   * The most bytes of blobs an account may hold, past which a put is refused: with a test limit or a `usageLimit` set, rule 79's own wall, `limit - reserve + extra` (the
   * reserve is 0 under a test limit); else `blobQuota` and what its balance carries past it (rule 176); none when undefined.
   */
  #blobQuotaOf(account: string): number | undefined {
    const room = this.rooms.get(account);
    if (room?.testLimit != null || this.usageLimit !== undefined) {
      const { limit, reserve, extra } = this.#roomOf(account);
      return limit - reserve + extra;
    }
    return this.blobQuota === undefined ? undefined : this.blobQuota + (room?.extra ?? 0);
  }

  /** Rule 49: the id of a deleted blob is never written again through this API, and another envelope under the id of a stored one is refused. */
  #refuseSecond(key: string, body: Uint8Array): void {
    const kept = this.blobs.get(key);
    if (this.tombstones.has(key) || (kept !== undefined && encodeBase64url(kept.envelope) !== encodeBase64url(body))) {
      throw new Refusal(409, "blob_exists");
    }
  }

  /** Rule 52: a stored blob is deleted and leaves its tombstone, kept for good and counted (rule 79); one not stored leaves nothing. */
  #entomb(key: string): void {
    const kept = this.blobs.get(key);
    if (kept !== undefined) {
      this.tombstones.set(key, { scope: kept.scope, bytes: Math.min(TOMBSTONE_BYTES, kept.envelope.length) });
      this.blobs.delete(key);
    }
  }

  /** A package's part or manifest (rule 162): no envelope, written under an intent naming `core`, its reader checking it against the manifest. */
  #packageBlob(key: string, id: string, granted: Granted, body: Uint8Array): unknown {
    if (!granted.scopes.includes("core")) {
      throw new Refusal(403, "not_in_intent");
    }
    this.blobs.set(key, { scope: "core", envelope: body });
    return { id, scope: "core", size: body.length, at: Date.now() };
  }

  /** Rules 171 and 172: a Sylo back in the cloud lists its packages, and puts records and blobs back as the computer kept them. */
  #back(received: Received, account: string, granted: Granted): unknown {
    const { method, url } = received;
    const [, , section, scope, id] = url.pathname.split("/");
    if (method === "GET" && url.pathname === "/v1/packages") {
      return this.#packages(account, granted);
    }
    if (method === "POST" && url.pathname === "/v1/back/records") {
      return this.#backRecords(account, granted, received.body);
    }
    if (method === "PUT" && section === "back" && scope === "blobs" && id !== undefined) {
      return this.#backBlob(account, granted, id, received.body);
    }
    return undefined;
  }

  /** Rule 171: the package blobs stored now, by id, under an intent naming `core`. */
  #packages(account: string, granted: Granted): unknown {
    if (!granted.scopes.includes("core")) {
      throw new Refusal(403, "not_in_intent");
    }
    const stored = [...this.blobs]
      .filter(([key]) => key.startsWith(`${account}/`))
      .map(([key, blob]) => ({ id: key.slice(account.length + 1), size: blob.envelope.length, at: 1 }))
      .filter((blob) => /^pk[gfb]-/.test(blob.id))
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    return { stored };
  }

  /** Rule 172, as far as a fake goes: each record at the version its envelope names, refused `not_moved` over a live one. */
  #backRecords(account: string, granted: Granted, body: Uint8Array): unknown {
    const { records } = JSON.parse(new TextDecoder().decode(body)) as { records: { scope: string; kind: string; id: string; envelope: string }[] };
    this.backRequests += 1;
    const refused: { index: number; code: string }[] = [];
    let taken = 0;
    for (const [index, record] of records.entries()) {
      if (!granted.scopes.includes(record.scope)) {
        throw new Refusal(403, "not_in_intent");
      }
      const envelope = decodeBase64url(record.envelope) ?? new Uint8Array();
      const header = this.#crypto.decodeObject("envelope", envelope);
      const version = header.ok ? Number((header.object.ctx as Record<string, unknown>).version) : 0;
      const key = `${account}/${record.scope}/${record.kind}/${record.id}`;
      const stored = this.records.get(key);
      if (stored !== undefined && stored.deleted !== true) {
        refused.push({ index, code: "not_moved" });
        continue;
      }
      this.records.set(key, { scope: record.scope, kind: record.kind, id: record.id, version, envelope, at: Date.now() });
      taken += 1;
    }
    return { taken, refused };
  }

  /** Rule 172 for a blob: stored under its own id unless another content holds it. */
  #backBlob(account: string, granted: Granted, id: string, body: Uint8Array): unknown {
    const header = this.#crypto.decodeObject("envelope", body);
    const ctx = header.ok ? (header.object.ctx as Record<string, unknown>) : {};
    if (!header.ok || ctx.use !== "blob" || ctx.id !== id || typeof ctx.scope !== "string") {
      throw new Refusal(400, "wrong_context");
    }
    if (!granted.scopes.includes(ctx.scope)) {
      throw new Refusal(403, "not_in_intent");
    }
    const kept = this.blobs.get(`${account}/${id}`);
    if (kept !== undefined && encodeBase64url(kept.envelope) !== encodeBase64url(body)) {
      throw new Refusal(409, "blob_exists");
    }
    // A restore replaces the tombstone (rule 41).
    this.tombstones.delete(`${account}/${id}`);
    this.blobs.set(`${account}/${id}`, { scope: ctx.scope, envelope: body });
    return { id, scope: ctx.scope, size: body.length, at: Date.now() };
  }

  #blobBytes(account: string): number {
    const live = [...this.blobs].filter(([key]) => key.startsWith(`${account}/`)).reduce((sum, [, blob]) => sum + blob.envelope.length, 0);
    return live + [...this.tombstones].filter(([key]) => key.startsWith(`${account}/`)).reduce((sum, [, tombstone]) => sum + tombstone.bytes, 0);
  }

  /** The usage's two shares as the backend answers them (rule 145): the bytes of the memory kinds under `core`, and of the scope `files`, its records and blobs. */
  #usageSplit(account: string, person: TestPerson): { memory: number; files: number } {
    let memory = 0;
    let files = 0;
    for (const record of this.recordsOf(person)) {
      if (record.scope === "core" && (MEMORY_KINDS as readonly string[]).includes(record.kind)) {
        memory += recordCounted(record);
      }
      if (record.scope === "files") {
        files += recordCounted(record);
      }
    }
    for (const [key, blob] of this.blobs) {
      if (key.startsWith(`${account}/`) && blob.scope === "files") {
        files += blob.envelope.length;
      }
    }
    for (const [key, tombstone] of this.tombstones) {
      if (key.startsWith(`${account}/`) && tombstone.scope === "files") {
        files += tombstone.bytes;
      }
    }
    return { memory, files };
  }

  #recordBytes(person: TestPerson): number {
    return this.recordsOf(person).reduce((sum, record) => sum + recordCounted(record), 0);
  }

  /** The key-release Worker's routes (rule 104): the account's chain and its deposits, and nothing else; it names no intent. */
  #forWorker(received: Received, person: TestPerson, service: Service): unknown | Promise<unknown> {
    const { method, url } = received;
    if (service.intent !== null) {
      throw new Refusal(400, "invalid_request");
    }
    if (method === "GET" && url.pathname === "/v1/bundle") {
      return { heads: person.heads.slice(Number(url.searchParams.get("from") ?? "0")).map(encodeBase64url) };
    }
    if (method === "POST" && url.pathname === "/v1/releases") {
      return this.#logRelease(person, service.account, received.body);
    }
    const [, , route, intent] = url.pathname.split("/");
    if (method === "GET" && route === "deposits" && intent !== undefined) {
      const deposit = this.#deposits.get(`${service.account}/${intent}`);
      if (deposit === undefined) {
        throw new Refusal(404, "deposit_not_found");
      }
      return { deposit: encodeBase64url(deposit), at: Date.now() };
    }
    throw new Refusal(403, "caller_not_allowed");
  }

  /**
   * Rule 175: the receipt of a release the Worker is about to answer, checked as the backend checks it (the account and the Worker's signature), and kept as a
   * `release` entry the backend seals, once for each receipt (`receiptEntryKey`).
   */
  async #logRelease(person: TestPerson, account: string, body: Uint8Array): Promise<unknown> {
    const { receipt: sent } = JSON.parse(new TextDecoder().decode(body)) as { receipt: string };
    const receipt = decodeBase64url(sent) ?? new Uint8Array();
    const chain = ok(this.#crypto.openChain({ heads: person.heads, pinned: null })).chain;
    const decoded = ok(this.#crypto.decodeObject("receipt", receipt));
    const seq = Number(decoded.object.seq);
    const previous = seq > 1 && decoded.object.prev instanceof Uint8Array ? { id: decoded.object.prev, seq: seq - 1 } : undefined;
    const verified = chain.verifyReceipt({ keyreleasePk: this.#workerSign, receipt, ...(previous === undefined ? {} : { previous }) });
    if (!verified.ok) {
      throw new Refusal(403, "receipt_refused");
    }
    const at = Date.now();
    if (!this.workerLogs) {
      return { seq: 1, at, hash: encodeBase64url(new Uint8Array(32)) };
    }
    const key = encodeBase64url(await receiptEntryKey(receipt, async (message) => new Uint8Array(await crypto.subtle.digest("SHA-256", message))));
    const entries = this.unlockLog.get(account) ?? [];
    const before = entries.find((kept) => kept.id === key);
    if (before !== undefined) {
      return { seq: before.seq, at, hash: encodeBase64url(new Uint8Array(32)) };
    }
    const sealed = ok(chain.sealLogEntry({ entry: { event: "release", receipt }, at, now: at }));
    const entry: KeptLogEntry = { seq: entries.length + 1, writer: "service", id: key, intent: "", envelope: sealed.envelope };
    this.unlockLog.set(account, [...entries, entry]);
    return { seq: entry.seq, at, hash: encodeBase64url(new Uint8Array(32)) };
  }

  /**
   * Rule 68: an entry appended once per `id`, the same envelope answered as before and another refused. An entry for a release made under an intent that ended
   * since is kept under the key its receipt gives (`receiptEntryKey`), as the backend keeps it: one for each receipt, whatever `id` it carried.
   */
  async #appendLog(account: string, intent: string, body: Uint8Array, granted: Granted): Promise<unknown> {
    const refused = this.logRefusals.shift();
    if (refused !== undefined) {
      throw new Refusal(refused.status, refused.code);
    }
    const { id, envelope } = JSON.parse(new TextDecoder().decode(body)) as { id: string; envelope: string };
    const entries = this.unlockLog.get(account) ?? [];
    const bytes = decodeBase64url(envelope) ?? new Uint8Array();
    const header = this.#crypto.decodeObject("envelope", bytes);
    if (!header.ok || (header.object.ctx as Record<string, unknown>).use !== "unlock-log") {
      throw new Refusal(400, "invalid_envelope");
    }
    const key =
      granted.late && granted.receipt !== undefined
        ? encodeBase64url(await receiptEntryKey(granted.receipt, async (message) => new Uint8Array(await crypto.subtle.digest("SHA-256", message))))
        : id;
    const before = entries.find((kept) => kept.id === id) ?? entries.find((kept) => kept.id === key);
    if (before !== undefined) {
      if (encodeBase64url(before.envelope) !== envelope) {
        throw new Refusal(409, "id_reused");
      }
      return { seq: before.seq, at: Date.now(), hash: encodeBase64url(new Uint8Array(32)) };
    }
    const entry: KeptLogEntry = { seq: entries.length + 1, writer: "service", id: key, intent, envelope: bytes };
    this.unlockLog.set(account, [...entries, entry]);
    return { seq: entry.seq, at: Date.now(), hash: encodeBase64url(new Uint8Array(32)) };
  }

  #notify(received: Received, account: string): unknown {
    if (received.headers.has("sylo-intent")) {
      throw new Refusal(400, "invalid_request");
    }
    const body: unknown = JSON.parse(new TextDecoder().decode(received.body));
    // The body is what the real backend takes: a kind, and a sealed notice beside it when one was made, nothing else (rule 108); or a chat's alert (rule 238).
    if (!postNotifyBodySchema.safeParse(body).success || (this.refuseNotices && JSON.stringify(body).includes('"notice"'))) {
      throw new Refusal(400, "invalid_request");
    }
    this.notified.push({ account, body });
    return { tokens: 1, sent: 1 };
  }

  // The routes that take no intent: the chain, registering an intent, passing on a cancel statement and asking for a notification.
  #unscoped(received: Received, person: TestPerson, chain: BundleChain, account: string): unknown {
    const { method, url } = received;
    if (method === "GET" && url.pathname === "/v1/bundle") {
      return { heads: person.heads.slice(Number(url.searchParams.get("from") ?? "0")).map(encodeBase64url) };
    }
    if (method === "POST" && url.pathname === "/v1/intents") {
      return this.#register(chain, account, received.body);
    }
    if (method === "POST" && url.pathname === "/v1/notify") {
      return this.#notify(received, account);
    }
    return method === "POST" && url.pathname === "/v1/cancels" ? this.#cancel(chain, account, received.body) : this.#peopleRoutes(received, account);
  }

  // Rules 204 and 207: what a Sylo reads of its own account, and of an account related to it.
  #peopleRoutes(received: Received, account: string): unknown {
    const { method, url } = received;
    if (method !== "GET" || !url.pathname.startsWith("/v1/people/")) {
      return undefined;
    }
    const named = url.pathname.slice("/v1/people/".length);
    return named === "self" ? this.#peopleSelf(account) : this.#person(account, named, Number(url.searchParams.get("n") ?? "1"));
  }

  // Rule 207: one request that names no other account.
  #peopleSelf(account: string): unknown {
    this.selfAsked.set(account, (this.selfAsked.get(account) ?? 0) + 1);
    if (this.selfOutage) {
      throw new Refusal(503, "unavailable");
    }
    const kept = this.peopleSelf.get(account) ?? {};
    return {
      blocks: [...(kept.blocks ?? [])].sort(),
      restricted: kept.restricted ?? false,
      terms_ok: kept.termsOk ?? true,
      ...(kept.card === undefined ? {} : { card: encodeBase64url(kept.card) }),
      ...(kept.testPeers === undefined || kept.testPeers.length === 0 ? {} : { test_peers: [...kept.testPeers].sort() }),
      contacts: [...(kept.contacts ?? [])].sort(),
      ...(kept.first === undefined ? {} : { first: encodeBase64url(kept.first) }),
      ...(kept.tip === undefined ? {} : { tip: { n: kept.tip.n, id: encodeBase64url(kept.tip.id) } }),
    };
  }

  // Rule 204: the line from the statement asked for and the newest card, to an account the deployment's test pairs relate to it, to the other account of a
  // contact row either way (the people spec's rule 34, from 1.6), or itself.
  #person(asker: string, account: string, n: number): unknown {
    this.personAsked.push({ asker, account, n });
    const linked = this.contactRows.has(`${asker} ${account}`) || this.contactRows.has(`${account} ${asker}`);
    const related = asker === account || linked || this.peopleSelf.get(asker)?.testPeers?.includes(account) === true;
    if (!related) {
      throw new Refusal(404, "person_unknown");
    }
    const record = this.personRecords.get(account);
    const first = record?.line.at(0);
    return {
      account,
      ...(first === undefined ? {} : { first: encodeBase64url(first), line: (record?.line ?? []).slice(n).map(encodeBase64url) }),
      ...(record?.card === undefined ? {} : { card: encodeBase64url(record.card), at: 1 }),
    };
  }

  #cancel(chain: BundleChain, account: string, body: Uint8Array): unknown {
    const cancel = decodeBase64url(String(JSON.parse(new TextDecoder().decode(body)).cancel)) ?? new Uint8Array();
    const verified = chain.verifyCancel(cancel);
    if (!verified.ok) {
      throw new Refusal(400, "cancel_refused");
    }
    const target = verified.target instanceof Uint8Array ? encodeBase64url(verified.target) : verified.target;
    this.cancels.push(`${account}/${verified.names}/${target}`);
    return { [verified.names]: target, recorded: true };
  }

  #verifyService(received: Received): Service {
    const headers: Record<string, string[]> = {};
    for (const [name, value] of received.headers) {
      headers[name] = [value];
    }
    const { method, target, body } = received;
    const verified = this.#crypto.verifyRequest({ keys: this.#serviceKeys, now: Date.now(), method, target, headers, body, seen: [] });
    if (!verified.ok) {
      throw new Refusal(401, verified.code);
    }
    return verified;
  }

  /** Rule 27: a renewal after the root it names, which must be registered first, then verified in the reader role. */
  #register(chain: BundleChain, account: string, body: Uint8Array): unknown {
    const intent = decodeBase64url(String(JSON.parse(new TextDecoder().decode(body)).intent)) ?? new Uint8Array();
    const decoded = this.#crypto.decodeObject("intent", intent);
    const parentId = decoded.ok && decoded.object.kind === "renewal" && decoded.object.parent instanceof Uint8Array ? decoded.object.parent : undefined;
    const parent = parentId === undefined ? undefined : this.#intents.get(`${account}/${encodeBase64url(parentId)}`);
    if (parentId !== undefined && parent === undefined) {
      throw new Refusal(404, "unknown_intent");
    }
    const verified = chain.verifyIntent({ intent, now: Date.now(), as: "reader", cancelled: [], ...(parent === undefined ? {} : { parent }) });
    if (!verified.ok) {
      throw new Refusal(403, "intent_refused");
    }
    this.#intents.set(`${account}/${encodeBase64url(verified.id)}`, intent);
    this.registered.push(encodeBase64url(verified.id));
    return { id: encodeBase64url(verified.id), kind: verified.kind, scopes: verified.scopes, nbf: verified.nbf, exp: verified.exp, reads: 1000, used: 0 };
  }

  /**
   * Rules 26 and 83: the intent registered and valid now (a renewal with the root it renews), and the request made by the activation it was
   * given to: a session or sub-intent's `aud`, or for a routine intent or renewal, the activation the receipt of its release names, the
   * receipt checked with the Worker's key from the build. The scopes it names, and that receipt.
   */
  #verifyIntent(chain: BundleChain, service: Service, received: Received): Granted {
    if (service.intent === null) {
      throw new Refusal(403, "intent_required");
    }
    const intent = this.#intents.get(`${service.account}/${service.intent}`);
    if (intent === undefined) {
      throw new Refusal(403, "unknown_intent");
    }
    const decoded = ok(this.#crypto.decodeObject("intent", intent)).object;
    const parentId = decoded.kind === "renewal" && decoded.parent instanceof Uint8Array ? encodeBase64url(decoded.parent) : undefined;
    const parent = parentId === undefined ? undefined : this.#intents.get(`${service.account}/${parentId}`);
    // Rule 26, step 3 as apps/api takes it: against the cancel records posted so far, and `checkIntentNow` (shared with the backend) decides what an intent
    // that ended since may still do, so this double cannot take an entry the backend refuses, nor refuse one it takes.
    const verified = chain.verifyIntent({
      intent,
      now: Date.now(),
      as: "reader",
      cancelled: this.#cancelRecords(service.account),
      ...(parent === undefined ? {} : { parent }),
    });
    const route = matchRoute(received.method, received.target);
    const admitted = checkIntentNow(verified, { route: route.ok ? route.matched.route.name : "", kind: decoded.kind as string });
    if (!admitted.ok) {
      throw new Refusal(403, "intent_refused");
    }
    const receipt = this.#checkActivation(chain, service, received, { intent, kind: decoded.kind as string });
    return {
      scopes: (verified.ok ? verified.scopes : ((decoded.scopes as { scope: string }[] | undefined) ?? [])).map((granted) => granted.scope),
      receipt,
      late: admitted.late,
    };
  }

  /** The cancel statements posted for `account`, as the core takes them (backend API spec, rule 88). */
  #cancelRecords(account: string): ({ intent: Uint8Array } | { routine: string } | { task: string })[] {
    return this.cancels.flatMap((kept): ({ intent: Uint8Array } | { routine: string } | { task: string })[] => {
      const [owner, names, target] = kept.split("/");
      if (owner !== account || target === undefined) {
        return [];
      }
      if (names === "intent") {
        return [{ intent: decodeBase64url(target) ?? new Uint8Array() }];
      }
      return names === "routine" ? [{ routine: target }] : [{ task: target }];
    });
  }

  /** Rule 83: the activation request, and under a routine intent or renewal the receipt that binds it; the receipt, when there is one. */
  #checkActivation(
    chain: BundleChain,
    service: Service,
    received: Received,
    { intent, kind }: { readonly intent: Uint8Array; readonly kind: string },
  ): Uint8Array | undefined {
    const activation = decodeBase64url(received.headers.get("sylo-activation") ?? "");
    const proof = decodeBase64url(received.headers.get("sylo-activation-request") ?? "");
    if (activation === undefined || proof === undefined) {
      throw new Refusal(403, "activation_required");
    }
    const sent = received.headers.get("sylo-receipt");
    const receipt = sent === null ? undefined : decodeBase64url(sent);
    if (receipt !== undefined && kind !== "routine" && kind !== "renewal" && kind !== "task" && kind !== "web") {
      throw new Refusal(400, "invalid_request");
    }
    const request = this.#crypto.requestDigest({ method: received.method, target: received.target, body: received.body });
    const checked = chain.verifyActivationRequest({
      intent,
      activation,
      proof,
      request,
      ...(receipt === undefined ? {} : { receipt: { receipt, keyreleasePk: this.#workerSign } }),
    });
    if (!checked.ok || checked.at !== service.time || encodeBase64url(checked.nonce) !== encodeBase64url(service.nonce)) {
      throw new Refusal(403, "activation_refused");
    }
    return receipt;
  }

  /** Rules 44 and 57 for one record: its newest version, a deletion served without an envelope and not logged. */
  #get(person: TestPerson, intent: string, granted: Granted, address: { readonly scope: string; readonly kind: string; readonly id: string }): unknown {
    if (!granted.scopes.includes(address.scope)) {
      throw new Refusal(403, "not_in_intent");
    }
    const record = this.records.get(`${encodeBase64url(person.account)}/${address.scope}/${address.kind}/${address.id}`);
    if (record === undefined) {
      throw new Refusal(404, "record_not_found");
    }
    const { envelope, deleted, ...rest } = record;
    if (deleted === true) {
      return { record: { ...rest, deleted: true }, used: 0 };
    }
    this.reads.push({ intent, items: [record.id], ...receiptOf(granted) });
    return { record: { ...rest, envelope: encodeBase64url(envelope) }, used: 1 };
  }

  /** Rule 57 for the records the intent's scopes allow, each page logged before it is served. */
  #list(person: TestPerson, intent: string, granted: Granted, page: { readonly scope: string; readonly kind: string; readonly after: string }): unknown {
    if (!granted.scopes.includes(page.scope)) {
      throw new Refusal(403, "not_in_intent");
    }
    const served = this.recordsOf(person)
      .filter((record) => record.deleted !== true && record.scope === page.scope && record.kind === page.kind && record.id > page.after)
      .sort((a, b) => (a.id < b.id ? -1 : 1));
    this.reads.push({ intent, items: served.map((record) => record.id), ...receiptOf(granted) });
    return { records: served.map((record) => ({ ...record, envelope: encodeBase64url(record.envelope) })), used: served.length };
  }

  /** Rule 39: every change checked, the versions together (rule 40), and all applied at once or none. */
  #changeset(account: string, granted: readonly string[], body: Uint8Array): unknown {
    const changeset = JSON.parse(new TextDecoder().decode(body)) as { id: string; changes: Record<string, unknown>[] };
    const applied = this.#changesets.get(`${account}/${changeset.id}`);
    // Rule 39, step 1: the body applied under this key answers as it did; another body under it is refused, whatever it holds.
    if (applied !== undefined && applied !== encodeBase64url(body)) {
      throw new Refusal(409, "id_reused");
    }
    if (applied === undefined) {
      const changes = changeset.changes.map((change) => (change.op === "delete" ? this.#delete(granted, change) : this.#put(granted, change)));
      const conflicts = changes.flatMap((change, index) => {
        const stored = this.records.get(`${account}/${change.scope}/${change.kind}/${change.id}`);
        // Rule 38: the version after the newest, and a delete only of an envelope.
        const follows = change.version === (stored?.version ?? 0) + 1 && (change.deleted !== true || (stored !== undefined && stored.deleted !== true));
        return follows ? [] : [{ index, version: stored?.version ?? 0 }];
      });
      if (conflicts.length > 0) {
        throw new Refusal(409, "version_conflict", conflicts);
      }
      for (const change of changes) {
        const key = `${account}/${change.scope}/${change.kind}/${change.id}`;
        this.records.set(key, change.deleted === true ? { ...change, was: this.records.get(key)?.envelope.length ?? 0 } : change);
      }
      this.#changesets.set(`${account}/${changeset.id}`, encodeBase64url(body));
    }
    return { cursor: this.#changesets.size, at: Date.now() };
  }

  /** Rule 62 for one delete: in a scope the intent names. */
  #delete(granted: readonly string[], change: Record<string, unknown>): KeptRecord {
    const [scope, kind, id] = [String(change.scope), String(change.kind), String(change.id)];
    if (!granted.includes(scope)) {
      throw new Refusal(403, "not_in_intent");
    }
    return { scope, kind, id, version: Number(change.version), envelope: new Uint8Array(), at: Date.now(), deleted: true };
  }

  /** Rules 35 and 62 for one put: an authenticated envelope under its record's context. */
  #put(granted: readonly string[], change: Record<string, unknown>): KeptRecord {
    const [scope, kind, id] = [String(change.scope), String(change.kind), String(change.id)];
    const version = Number(change.version);
    const envelope = decodeBase64url(String(change.envelope)) ?? new Uint8Array();
    const header = this.#crypto.decodeObject("envelope", envelope);
    if (change.op !== "put" || !header.ok) {
      throw new Refusal(400, "invalid_envelope");
    }
    const ctx = header.object.ctx as Record<string, unknown>;
    if (ctx.use !== "record" || ctx.scope !== scope || ctx.kind !== kind || ctx.id !== id || ctx.version !== version) {
      throw new Refusal(400, "wrong_context");
    }
    if (header.object.auth !== true) {
      throw new Refusal(400, "not_authenticated");
    }
    if (!granted.includes(scope)) {
      throw new Refusal(403, "not_in_intent");
    }
    return { scope, kind, id, version, envelope, at: Date.now() };
  }
}
