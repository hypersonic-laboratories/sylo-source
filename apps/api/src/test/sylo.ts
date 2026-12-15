// A person and their Sylo against a test backend, with the real crypto core: a dev device that enrolls and signs heads, intents, request proofs,
// cancel statements and log entries, and a Durable Object's activation that registers intents and signs every request it makes under one, as the
// edge does. Each side holds an instance of the core of its own, as a device and a Durable Object do.
import type { Activation, BundleChain, DevDevice, SyloCrypto, TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { bearer, devSignIn, type RawAnswer, type RawRequest, type SignedIn, type TestBackend } from "./backend.ts";
import { instance, serviceSigner } from "./core.ts";
import { freshNonce, type Signer, serviceRequest, sha256Of } from "./fake-requests.ts";

export const HOUR = 3_600_000;

export function ok<T extends { readonly ok: boolean }>(result: T): Extract<T, { ok: true }> {
  if (!result.ok) {
    throw new Error(`refused: ${JSON.stringify(result)}`);
  }
  return result as Extract<T, { ok: true }>;
}

/** An epoch of a scope from a time, as a head lists it. */
export interface Epoch {
  readonly scope: string;
  readonly epoch: number;
  readonly from: number;
}

export interface Person {
  readonly backend: TestBackend;
  readonly crypto: SyloCrypto;
  readonly device: DevDevice;
  readonly user: SignedIn;
  readonly account: Uint8Array;
  /** Every head the device signed and the backend stored, from the genesis. */
  readonly heads: Uint8Array[];
  /** The device's own view of the chain, extended with each head. */
  readonly chain: BundleChain;
  epochs: Epoch[];
}

/** The scopes a person's genesis lists unless a test says otherwise, each at epoch 1 from `at`. */
export const SCOPES = ["connectors", "conversation", "core", "files", "vault"];

/** A dev user signed in naming a new dev device's identity, whose genesis the backend then stores. */
export async function enrollPerson(backend: TestBackend, name: string, epochs?: readonly Epoch[]): Promise<Person> {
  const crypto = await instance(backend.environment);
  const device = crypto.createDevDevice();
  const user = await devSignIn(backend, name, { identity: device.info().identity });
  const listed = [...(epochs ?? SCOPES.map((scope) => ({ scope, epoch: 1, from: backend.clock.now })))];
  const { head } = ok(device.genesis({ at: backend.clock.now, epochs: listed }));
  const posted = await postHead(backend, user, head);
  if (posted.status !== 200) {
    throw new Error(`the genesis answered ${posted.status} ${JSON.stringify(posted.json)}`);
  }
  const opened = ok(crypto.openChain({ heads: [head], pinned: null }));
  return { backend, crypto, device, user, account: opened.account, heads: [head], chain: opened.chain, epochs: listed };
}

function postHead(backend: TestBackend, user: SignedIn, head: Uint8Array): Promise<RawAnswer> {
  return backend.send({ method: "POST", target: "/v1/bundle", headers: [bearer(user.token)], body: JSON.stringify({ head: encodeBase64url(head) }) });
}

/** The device signs and stores the next head, listing itself and `epochs`, in scope order (crypto objects spec, rule 44). */
export async function nextHead(person: Person, given: readonly Epoch[]): Promise<Uint8Array> {
  const epochs = [...given].sort((a, b) => Buffer.compare(Buffer.from(a.scope), Buffer.from(b.scope)) || a.epoch - b.epoch);
  const last = person.chain.last();
  const members: TapeMap = {
    seq: last.seq + 1,
    account: person.account,
    prev: last.head,
    at: person.backend.clock.now,
    devices: [person.device.deviceEntry()],
    scopes: epochs.map((epoch) => person.device.epochEntry(epoch)),
  };
  const { head } = ok(person.device.signHead(members));
  const posted = await postHead(person.backend, person.user, head);
  if (posted.status !== 200) {
    throw new Error(`the head answered ${posted.status} ${JSON.stringify(posted.json)}`);
  }
  ok(person.chain.extend(head));
  person.heads.push(head);
  person.epochs = [...epochs];
  return head;
}

/** An app write with a request proof the person's device signs for exactly this request. */
export function proven(person: Person, sent: RawRequest): RawRequest {
  const body = typeof sent.body === "string" ? new TextEncoder().encode(sent.body) : (sent.body ?? new Uint8Array());
  const digest = person.crypto.requestDigest({ method: sent.method, target: sent.target, bodyDigest: sha256Of(body) });
  const members = { account: person.account, bundle: person.chain.last().head, request: digest, at: person.backend.clock.now };
  const proof = ok(person.device.sign("request-proof", members, "background")).signed;
  return { ...sent, headers: [...(sent.headers ?? []), bearer(person.user.token), ["sylo-proof", encodeBase64url(proof)]] };
}

/** An app read: the person's backend token alone. */
export function asApp(person: Person, sent: RawRequest): RawRequest {
  return { ...sent, headers: [...(sent.headers ?? []), bearer(person.user.token)] };
}

/** A person's Sylo: a Durable Object's own core instance, its activation, its view of the chain, and the edge's service key. */
export interface Sylo {
  readonly person: Person;
  readonly crypto: SyloCrypto;
  readonly activation: Activation;
  /** The edge's service key, signing in a core instance of its own as the edge's signer does. */
  readonly sign: Signer;
}

export async function syloOf(person: Person): Promise<Sylo> {
  const crypto = await instance(person.backend.environment);
  const sign = await serviceSigner(person.backend.serviceKey.seed, person.backend.environment);
  return { person, crypto, activation: crypto.createActivation(), sign };
}

/** The Sylo's view of the person's chain, as it would have pinned it: every head the device stored. */
export function syloChain(sylo: Sylo): BundleChain {
  return ok(sylo.crypto.openChain({ heads: sylo.person.heads, pinned: null })).chain;
}

export interface IntentOptions {
  readonly scopes?: readonly { readonly scope: string; readonly epoch: number }[];
  readonly reads?: number;
  readonly nbf?: number;
  readonly exp?: number;
  /** The activation it is for: the Sylo's own unless given. */
  readonly aud?: Uint8Array;
}

/** A session intent the person's device signs for the Sylo's activation, and its id. */
export function sessionIntent(sylo: Sylo, options: IntentOptions = {}): { readonly intent: Uint8Array; readonly id: Uint8Array } {
  const { person } = sylo;
  const now = person.backend.clock.now;
  const members: TapeMap = {
    kind: "session",
    account: person.account,
    bundle: person.chain.last().head,
    scopes: [
      ...(options.scopes ?? [
        { scope: "conversation", epoch: 1 },
        { scope: "core", epoch: 1 },
      ]),
    ],
    nbf: options.nbf ?? now,
    exp: options.exp ?? now + HOUR,
    reads: options.reads ?? 100,
    aud: options.aud ?? sylo.activation.id,
  };
  const intent = ok(person.device.sign("intent", members, "background")).signed;
  return { intent, id: ok(person.crypto.decodeObject("intent", intent)).id };
}

/** Opens the intent's keys in the Sylo's activation, as the device's session frame would hand them over. */
export function openKeys(sylo: Sylo, intent: Uint8Array): void {
  const sealed = ok(sylo.person.device.sealIntentKeys({ activationKey: sylo.activation.keyObject, intent })).sealed;
  ok(sylo.activation.openIntentKeys({ chain: syloChain(sylo), intent, now: sylo.person.backend.clock.now, sealed }));
}

export interface ServiceOptions {
  /** The intent the request is made under, by its id; none for a route that takes none. */
  readonly intent?: Uint8Array;
  /** The activation that signs its activation request: the Sylo's own unless given. */
  readonly activation?: Activation;
  /** The account it names: the person's unless given. */
  readonly account?: Uint8Array;
  readonly receipt?: Uint8Array;
}

/** A service request as the edge sends one for the Sylo: signed with the edge's key, and under an intent with its activation's request. */
export function service(sylo: Sylo, sent: RawRequest, options: ServiceOptions = {}): RawRequest {
  const { person } = sylo;
  const body = typeof sent.body === "string" ? new TextEncoder().encode(sent.body) : sent.body;
  const time = person.backend.clock.now;
  const nonce = freshNonce();
  const account = options.account ?? person.account;
  const extra: [string, string][] = [];
  if (options.intent !== undefined) {
    const activation = options.activation ?? sylo.activation;
    const digest = sylo.crypto.requestDigest({ method: sent.method, target: sent.target, bodyDigest: sha256Of(body ?? new Uint8Array()) });
    const signed = activation.signRequest({ account, intent: options.intent, request: digest, at: time, nonce });
    extra.push(["sylo-activation", encodeBase64url(activation.keyObject)], ["sylo-activation-request", encodeBase64url(signed)]);
    if (options.receipt !== undefined) {
      extra.push(["sylo-receipt", encodeBase64url(options.receipt)]);
    }
  }
  return serviceRequest(
    person.backend,
    {
      method: sent.method,
      target: sent.target,
      account,
      time,
      nonce,
      ...(body === undefined ? {} : { body }),
      ...(options.intent === undefined ? {} : { intent: options.intent }),
      extra,
    },
    sylo.sign,
  );
}

/** Registers an intent for the Sylo (`post_intent`). */
export function register(sylo: Sylo, intent: Uint8Array): Promise<RawAnswer> {
  return sylo.person.backend.send(service(sylo, { method: "POST", target: "/v1/intents", body: JSON.stringify({ intent: encodeBase64url(intent) }) }));
}

/** A record's context (rule 32). */
export function recordContext(scope: string, kind: string, id: string, version: number) {
  return { use: "record", scope, kind, id, version };
}

/** A new changeset's body: a fresh idempotency key and its changes, envelopes and headers in base64url. */
export function changeset(changes: readonly Record<string, unknown>[], id: Uint8Array = freshNonce()): string {
  const encoded = changes.map((change) =>
    Object.fromEntries(Object.entries(change).map(([name, value]) => [name, value instanceof Uint8Array ? encodeBase64url(value) : value])),
  );
  return JSON.stringify({ id: encodeBase64url(id), changes: encoded });
}

/** A request with a body, as JSON text or bytes. */
export function request(method: string, target: string, body?: string | Uint8Array): RawRequest {
  return { method, target, ...(body === undefined ? {} : { body }) };
}

/** An envelope's header: its first `headerLength` bytes, which the core reads. */
export function headerOf(crypto: SyloCrypto, envelope: Uint8Array): Uint8Array {
  return envelope.subarray(0, ok(crypto.decodeObject("envelope", envelope)).headerLength);
}
