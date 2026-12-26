// For tests only: the backend's side of an account's chain, line, cards, talk card and vault records, each checked by the crypto core as the backend
// checks it (backend API spec, rules 22, 24, 37 to 45, 86, 203 to 209 and 236 to 237); phones on that account, their keys the platform's; and a
// life that ends at any one step, for what a stop leaves behind.
import type { BundleChain, SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { AppDevice } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import type { PlatformKeys } from "../device/key-store.ts";
import { keyAlias } from "../device/keyholder.ts";
import { vaultName } from "../device/rotation-keep.ts";
import { phoneCore } from "../device/test-core.ts";
import { type FakeKeys, fakeKeys } from "../device/test-keys.ts";
import { devicesRoutes } from "../devices/backend.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { rotationRoutes } from "../rotation/backend.ts";
import type { LockOutInput } from "../rotation/lock-out.ts";
import { vaultRecords } from "../vault/records.ts";
import { type PublishInput, publishRecord, takeLine } from "./own-line.ts";
import { lookAtTalk, type TalkDevice, type TalkInput, type TalkLook } from "./talk-keys.ts";
import { talkRoutes } from "./talk-routes.ts";

const ORIGIN = "https://api.example.com";
/** How far a proof's time may be from the backend's (backend API spec, rule 86). */
const PROOF_SKEW_MS = 60_000;
/** The talk cards an account may store a day (backend API spec, rule 236). */
const CARDS_PER_DAY = 20;

interface StoredTalk {
  readonly rotations: number;
  readonly n: number;
  readonly card: Uint8Array;
}

interface StoredRecord {
  version: number;
  envelope: Uint8Array | undefined;
}

const bytesOf = (value: unknown): Uint8Array => decodeBase64url(typeof value === "string" ? value : "") ?? new Uint8Array();
const equal = (left: Uint8Array, right: Uint8Array): boolean => encodeBase64url(left) === encodeBase64url(right);

/** One account as the backend holds it. `answer` stands in for any request a test refuses, by its method and path. */
export class TalkBackend {
  readonly heads: Uint8Array[];
  line: Uint8Array[] = [];
  card: Uint8Array | undefined;
  /** Every talk card stored, oldest first; the newest under the count of rotations the chain has now is the one served. */
  readonly talk: StoredTalk[] = [];
  readonly records = new Map<string, StoredRecord>();
  /** The core version each device registered. */
  readonly registered = new Map<string, number>();
  readonly log: string[] = [];
  /** How far the backend's own clock is from this machine's, which a phone's request proofs are made with. */
  skew = 0;
  answer: ((what: string) => Response | undefined) | undefined;
  readonly #core: SyloCrypto;

  constructor(core: SyloCrypto, genesis: Uint8Array) {
    this.#core = core;
    this.heads = [genesis];
  }

  get now(): number {
    return Date.now() + this.skew;
  }

  chain(heads: readonly Uint8Array[] = this.heads): BundleChain {
    const opened = this.#core.openChain({ heads: [...heads], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    return opened.chain;
  }

  /** The talk card served now (rule 237). */
  get served(): StoredTalk | undefined {
    const { rotations } = this.chain().lineState();
    return this.talk.filter((each) => each.rotations === rotations).at(-1);
  }

  /** The talk records that are live, by id. */
  get live(): string[] {
    return [...this.records].filter(([, record]) => record.envelope !== undefined).map(([id]) => id);
  }

  /** How many epochs of `scope` the last head lists. */
  epochs(scope: string): number {
    return this.chain()
      .last()
      .scopes.filter((entry) => entry.scope === scope).length;
  }

  readonly fetch: FetchFn = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const method = init.method ?? "GET";
    const what = `${method} ${pathname}`;
    this.log.push(what);
    const said = this.answer?.(what);
    if (said !== undefined) {
      return said;
    }
    const body = typeof init.body === "string" ? init.body : "";
    const isProven = method === "PUT" || pathname === "/v1/changesets";
    const refused = isProven ? this.#proof(method, pathname, body, new Headers(init.headers)) : undefined;
    return refused ?? this.#route(what, body, Number(searchParams.get("n") ?? 0));
  };

  #proof(method: string, target: string, body: string, headers: Headers): Response | undefined {
    const request = this.#core.requestDigest({ method, target, body: new TextEncoder().encode(body) });
    const proof = bytesOf(headers.get("sylo-proof"));
    const verified = this.chain().verifyRequestProof({ proof, request, presence: false });
    if (!verified.ok) {
      return Response.json({ error: "proof_refused", detail: verified.code }, { status: 401 });
    }
    return Math.abs(verified.at - this.now) > PROOF_SKEW_MS ? Response.json({ error: "stale_request" }, { status: 401 }) : undefined;
  }

  #route(what: string, body: string, from: number): Response {
    const sent = body === "" ? {} : (JSON.parse(body) as Record<string, unknown>);
    switch (what) {
      case "GET /v1/bundle":
        return Response.json({ heads: this.heads.map(encodeBase64url) });
      case "POST /v1/bundle":
        return this.#head(sent);
      case "GET /v1/devices":
        return Response.json({ devices: this.#devices(), logins: [] });
      case "PUT /v1/people/line":
        return this.#putLine(bytesOf(sent.statement));
      case "PUT /v1/people/card":
        return this.#putCard(bytesOf(sent.card));
      case "PUT /v1/people/talk-card":
        return this.#putTalk(bytesOf(sent.card));
      case "GET /v1/records/vault/talk":
        return Response.json({ records: this.live.sort().map((id) => this.#record(id)) });
      case "POST /v1/changesets":
        return this.#changes(sent.changes as { op: string; id: string; version: number; envelope?: string }[]);
      default:
        break;
    }
    if (what.startsWith("PUT /v1/devices/")) {
      const device = what.split("/").at(-1) ?? "";
      this.registered.set(device, Number(sent.core ?? 0));
      return Response.json({ device, platform: "ios", at: this.now });
    }
    if (what.startsWith("GET /v1/people/")) {
      const talk = this.served;
      return Response.json({
        account: what.split("/").at(-1),
        line: this.line.slice(from).map(encodeBase64url),
        ...(this.card === undefined ? {} : { card: encodeBase64url(this.card), at: this.now }),
        ...(talk === undefined ? {} : { talk: encodeBase64url(talk.card), talk_at: this.now }),
      });
    }
    return Response.json({ error: "not_found" }, { status: 404 });
  }

  #record(id: string): object {
    const record = this.records.get(id);
    return { scope: "vault", kind: "talk", id, version: record?.version, at: this.now, envelope: encodeBase64url(record?.envelope ?? new Uint8Array()) };
  }

  #devices(): object[] {
    return [...this.registered].map(([device, core]) => ({ device, platform: "ios", at: this.now, listed: true, ...(core === 0 ? {} : { core }) }));
  }

  #head(sent: Record<string, unknown>): Response {
    const head = bytesOf(sent.head);
    const decoded = this.#core.decodeObject("bundle", head);
    if (!decoded.ok) {
      return Response.json({ error: "bundle_refused", detail: decoded.code }, { status: 400 });
    }
    const [seq, id] = [Number(decoded.object.seq), encodeBase64url(decoded.id)];
    if (seq < this.heads.length) {
      const isHeld = this.heads.some((each) => equal(each, head));
      return isHeld ? Response.json({ seq, id }) : Response.json({ error: "head_conflict" }, { status: 409 });
    }
    const opened = this.#core.openChain({ heads: [...this.heads, head], pinned: null });
    if (!opened.ok) {
      return Response.json({ error: "bundle_refused", detail: opened.code }, { status: 400 });
    }
    const { chain } = opened;
    const unlined = chain.lineState().seq === seq && this.line.length > 0 ? this.#headLine(chain, sent.line) : undefined;
    if (unlined !== undefined) {
      return Response.json({ error: "bundle_refused", detail: unlined }, { status: 400 });
    }
    this.heads.push(head);
    if (chain.state().kinds.at(-1) === "rotation") {
      this.card = undefined;
    }
    return Response.json({ seq, id, ...(sent.card === undefined ? {} : { card: this.#putCard(bytesOf(sent.card)).ok ? "stored" : "card_refused" }) });
  }

  // The statement a head that moves the line comes with (rule 22), kept; or the code of why not.
  #headLine(chain: BundleChain, line: unknown): string | undefined {
    if (line === undefined) {
      return "line_missing";
    }
    const verified = chain.verifyOwnLine({ held: this.line, statements: [bytesOf(line)], now: this.now });
    if (!verified.ok) {
      return verified.code;
    }
    this.line = [...this.line, bytesOf(line)];
    return undefined;
  }

  #putLine(statement: Uint8Array): Response {
    if (this.line[0] !== undefined && equal(this.line[0], statement)) {
      return Response.json({ n: this.line.length - 1, line: encodeBase64url(new Uint8Array(32)) });
    }
    const verified = this.chain().verifyOwnLine({ held: this.line, statements: [statement], now: this.now });
    if (!verified.ok) {
      return Response.json({ error: "line_refused", detail: verified.code }, { status: 400 });
    }
    this.line = [statement];
    this.card = undefined;
    return Response.json({ n: verified.n, line: encodeBase64url(verified.line) });
  }

  #putCard(card: Uint8Array): Response {
    const verified = this.chain().verifyOwnCard(card);
    if (this.line.length === 0 || !verified.ok) {
      return Response.json({ error: "card_refused", detail: verified.ok ? "no_line" : verified.code }, { status: 400 });
    }
    this.card = card;
    return Response.json({ epoch: verified.epoch, at: this.now });
  }

  // Rule 236, in its order.
  #putTalk(card: Uint8Array): Response {
    const refused = (detail: string): Response => Response.json({ error: "card_refused", detail }, { status: 400 });
    const { rotations } = this.chain().lineState();
    if (this.talk.filter((each) => each.rotations === rotations).length >= CARDS_PER_DAY) {
      return Response.json({ error: "rate_limited" }, { status: 429 });
    }
    if (this.line.length === 0) {
      return refused("no_line");
    }
    const verified = this.chain().verifyOwnTalkCard(card);
    if (!verified.ok) {
      return refused(verified.code);
    }
    const newest = this.served;
    if (newest?.n === verified.n) {
      return equal(newest.card, card) ? Response.json({ rotations, n: verified.n, at: this.now }) : refused("card_taken");
    }
    if (verified.n !== (newest?.n ?? 0) + 1) {
      return refused(verified.n < (newest?.n ?? 0) ? "stale_card" : "not_next");
    }
    this.talk.push({ rotations, n: verified.n, card });
    return Response.json({ rotations, n: verified.n, at: this.now });
  }

  #changes(changes: readonly { op: string; id: string; version: number; envelope?: string }[]): Response {
    const conflicts = changes.flatMap((change, index) => {
      const stored = this.records.get(change.id);
      const follows = change.version === (stored?.version ?? 0) + 1 && (change.op === "put" || stored?.envelope !== undefined);
      return follows ? [] : [{ index, version: stored?.version ?? 0 }];
    });
    if (conflicts.length > 0) {
      return Response.json({ error: "version_conflict", conflicts }, { status: 409 });
    }
    for (const change of changes) {
      this.records.set(change.id, { version: change.version, envelope: change.op === "put" ? bytesOf(change.envelope) : undefined });
    }
    return Response.json({ cursor: 1, at: this.now });
  }
}

/** What a run ends at: before the step happens, after it happened with its answer lost, or part way through a write of the key store's. */
export type Ending = "before" | "after" | "torn" | "cut";

/** A run of the app that ends at its `last` effect outside itself: a request, a write of the device's store, or one of the key store's. */
export class Life {
  steps = 0;
  ended: boolean = false;
  readonly #last: number;
  readonly #ending: Ending;

  constructor(last: number = Number.POSITIVE_INFINITY, ending: Ending = "before") {
    this.#last = last;
    this.#ending = ending;
  }

  /** Whether this step is the last: every one after it never happens. */
  #ends(): boolean {
    if (this.ended) {
      throw new Error("this run of the app has ended");
    }
    this.steps += 1;
    this.ended = this.steps === this.#last;
    return this.ended;
  }

  async does<T>(effect: () => Promise<T>): Promise<T> {
    if (!this.#ends()) {
      return effect();
    }
    if (this.#ending !== "before") {
      await effect();
    }
    throw new Error("this run of the app ended here");
  }

  /** A write of the key store, which isn't atomic: `torn` leaves nothing under its name, `cut` part of what was written. */
  writes(effect: () => void, torn: () => void, cut: () => void): void {
    if (!this.#ends()) {
      effect();
      return;
    }
    const how = { before: () => undefined, after: effect, torn, cut };
    how[this.#ending]();
    throw new Error("this run of the app ended here");
  }
}

function livedStore(store: DeviceStore, life: Life): DeviceStore {
  return {
    get: (key) => store.get(key),
    set: (key, value) => life.does(() => store.set(key, value)),
    delete: (key) => life.does(() => store.delete(key)),
  };
}

/** The key store within a life: a torn write leaves nothing under its name, as an iPhone's does between its two calls, and a cut one half, as Android's may. */
function livedKeys(keys: FakeKeys, life: Life): PlatformKeys {
  return {
    ...keys,
    store: (name, bytes) =>
      life.writes(
        () => keys.store(name, bytes),
        () => keys.erase(name),
        () => keys.store(name, bytes.subarray(0, bytes.length / 2)),
      ),
    erase: (name) => {
      const erase = (): void => keys.erase(name);
      life.writes(erase, erase, erase);
    },
  };
}

/** A phone on an account: what it keeps, and the app running on it now. */
export interface Phone {
  readonly backend: TalkBackend;
  readonly store: DeviceStore;
  readonly keys: FakeKeys;
  /** How far the phone's clock for what it signs is from this machine's. */
  readonly clock: { skew: number };
  device: AppDevice;
  target: BackendTarget;
  life: Life;
}

/** The app started again on `phone`, for a run that ends as `life` says; `core` is this build's own core, a phone's unless a test gives another. */
export async function start(phone: Omit<Phone, "device" | "target" | "life">, life: Life = new Life(), core?: SyloCrypto): Promise<Phone> {
  const crypto = core ?? (await phoneCore());
  const options = { now: () => Date.now() + phone.clock.skew, crypto: async () => crypto, keys: livedKeys(phone.keys, life) };
  const device = await AppDevice.reopen(livedStore(phone.store, life), "staging", options);
  if (device === undefined) {
    throw new Error("the phone didn't open again");
  }
  return { ...phone, device, life, target: targetOf(phone.backend, life) };
}

function targetOf(backend: TalkBackend, life: Life): BackendTarget {
  return { origin: ORIGIN, backendToken: async () => "token", fetch: (url, init) => life.does(() => backend.fetch(url, init)) };
}

/** A lock-out on `phone` as the Devices screen runs one; the phone is the device opened again once it took its new root key. */
export function lockOutInput(phone: Phone): LockOutInput {
  const store = livedStore(phone.store, phone.life);
  return {
    device: phone.device.devices(),
    routes: devicesRoutes({ ...phone.target, edgeOrigin: "https://edge.example.com" }),
    rotation: rotationRoutes(phone.target),
    store,
    reopen: async () => {
      phone.device = (await start(phone, phone.life)).device;
      return phone.device.devices();
    },
    now: Date.now,
    line: (lockOut) => takeLine({ device: phone.device, store, target: phone.target, here: true, talk: true, ...(lockOut === true ? { lockOut } : {}) }),
  };
}

/** The look at the line and the peer card, as a phone's start runs it (core/device/this-device.ts), with the check passed when it is shown. */
export function publishInput(phone: Phone): PublishInput {
  const routes = talkRoutes(phone.target, phone.device, "ios");
  return {
    device: phone.device,
    store: phone.store,
    target: phone.target,
    prompt: "prompt",
    routes: {
      chain: routes.chain,
      postHead: async (head) => {
        const posted = await routes.postHead(head);
        return typeof posted === "string" ? posted : "failed";
      },
      registrations: async () => [...phone.backend.registered].map(([device, core]) => ({ device: bytesOf(device), core })),
    },
  };
}

/** The kept phone's account begun as one was before the vault: a genesis a day old, with the other scopes and no vault. */
async function beginBeforeVault(core: SyloCrypto, store: DeviceStore, keys: FakeKeys): Promise<void> {
  const kept = JSON.parse((await store.get("sylo.device")) ?? "{}") as { platform: string };
  const vault = keys.load(vaultName(kept.platform)) ?? new Uint8Array();
  const asked = core.requestVault(vault);
  if (!asked.ok) {
    throw new Error(asked.code);
  }
  const shared = await keys.agree(keyAlias(kept.platform, "vault"), asked.point);
  const opened = core.openVault({ request: asked.request, vault, shared });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  const at = Date.now() - 86_400_000;
  const epochs = ["connectors", "conversation", "core", "files", "profile", "workspace"].map((scope) => ({ scope, epoch: 1, from: at }));
  const made = opened.device.genesis({ at, epochs });
  if (!made.ok) {
    throw new Error(made.code);
  }
  await store.set("sylo.device", JSON.stringify({ ...kept, heads: [encodeBase64url(made.head)] }));
}

/** A phone that opened its own account, registered, with a line and a peer card, as the look before this one leaves it. */
export async function newPhone(options: { readonly line?: false; readonly beforeVault?: true } = {}): Promise<Phone> {
  const core = await phoneCore();
  const [store, keys, clock] = [memoryStore(), fakeKeys(), { skew: 0 }];
  const open = (): Promise<AppDevice> => AppDevice.open(store, "staging", { now: () => Date.now() + clock.skew, crypto: async () => core, keys });
  let device = await open();
  if (options.beforeVault === true) {
    await beginBeforeVault(core, store, keys);
    device = await open();
  }
  const backend = new TalkBackend(await phoneCore(), device.genesis);
  const life = new Life();
  const phone: Phone = { backend, store, keys, clock, device, life, target: targetOf(backend, life) };
  backend.registered.set(encodeBase64url(device.id), device.coreVersion ?? 0);
  if (options.line !== false) {
    const published = await publishRecord(publishInput(phone));
    if (published.state !== "published") {
      throw new Error(`the phone published no line: ${JSON.stringify(published)}`);
    }
  }
  keys.prompts.splice(0);
  backend.log.splice(0);
  return phone;
}

/** Another phone of the same account, holding what `phone` holds now: the account's root key and keys of its own to prove its requests with. */
export async function secondPhone(phone: Phone, life: Life = new Life()): Promise<Phone> {
  const store = memoryStore();
  const text = await phone.store.get("sylo.device");
  await store.set("sylo.device", text ?? "");
  return start({ backend: phone.backend, store, keys: phone.keys, clock: { skew: phone.clock.skew } }, life);
}

export function talkInput(phone: Phone, more: Partial<TalkInput> = {}): TalkInput {
  const device = phone.device.talkDevice();
  if (device === undefined) {
    throw new Error("this phone has no part in talk keys");
  }
  return { device, target: phone.target, records: vaultRecords(phone.target), routes: talkRoutes(phone.target, phone.device, "ios"), ...more };
}

export function look(phone: Phone, more: Partial<TalkInput> = {}): Promise<TalkLook> {
  return lookAtTalk(talkInput(phone, more));
}

/** Whether the record a look gave holds the keys of the card the backend serves, by the core's own reading of both. */
export function opensServed(phone: Phone, device: TalkDevice | undefined = phone.device.talkDevice()): boolean {
  const served = phone.backend.served;
  const card = served === undefined ? undefined : device?.checkCard(served.card);
  return phone.backend.live.some((id) => {
    const record = phone.backend.records.get(id);
    const opened = record?.envelope === undefined ? undefined : device?.open({ id, version: record.version, envelope: record.envelope });
    return opened?.ok === true && card?.ok === true && equal(opened.keys.pk, card.pk) && equal(opened.keys.spk, card.spk) && equal(opened.keys.apk, card.apk);
  });
}
