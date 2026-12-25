// For the home's tests only: the home's own bundle, built from this commit, running in the workerd a home ships, with everything around it
// played by the test against the real crypto core. The person's computer holds the account's home device, whose keeper (a server at the
// bridge's address) signs tickets and tunnel proofs with its background key and serves the chain; a stand-in edge (./fixtures/pipe-
// relay.js) passes the tunnel through to the test, which plays the relay: its hello and welcome, pings, channels, the mailbox, cancels and the
// gateway, whose model answers the turn's call as OpenRouter's stream would. The person's phone opens a channel as the app does, and so does a
// browser under a web grant, whose keys the keeper releases with the browser's channel proof, and the person's own Chrome under its hands grant.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type Activation, type BundleChain, type DevDevice, type HomeChannel, type Result, SyloCrypto, type TapeMap } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { PROTOCOL_MINOR } from "@sylo/protocol/client/frames";
import { cutFrame, FragmentReader } from "@sylo/protocol/client/home";
import { drawId } from "@sylo/protocol/ids";
import { dueCheck } from "@sylo/protocol/keyrelease/schedule";
import { buildHome } from "./build.ts";
import { homeArgs, type KeeperAddress } from "./config.ts";
import { listenKeeper, until, withRelay } from "./testing.ts";
import { type Running, startWorkerd, workerdBinary } from "./workerd.ts";

export const HOUR = 3_600_000;
const DATE = "2026-08-15";
const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "local" });

export function ok<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`refused: ${result.code}`);
  }
  return result;
}

/** The person: the computer's device, whose head names it the home (unless the Sylo is still in the cloud), and their phone, joined before. */
export class World {
  readonly crypto = crypto;
  readonly mac: DevDevice;
  readonly phone: DevDevice;
  readonly account: Uint8Array;
  readonly chain: BundleChain;
  readonly heads: Uint8Array[] = [];

  constructor(options: { readonly inCloud?: boolean } = {}) {
    this.mac = crypto.createDevDevice();
    const at = Date.now() - 60_000;
    const { head } = ok(this.mac.genesis({ at, epochs: ["connectors", "conversation", "core"].map((scope) => ({ scope, epoch: 1, from: at })) }));
    const opened = ok(crypto.openChain({ heads: [head], pinned: null }));
    this.account = opened.account;
    this.chain = opened.chain;
    this.heads.push(head);
    this.phone = this.join();
    if (options.inCloud !== true) {
      this.homeOn();
    }
  }

  /** Whether the chain's last head names the computer as the home. */
  get isHome(): boolean {
    const home = this.chain.home();
    return home !== null && Buffer.from(home).equals(Buffer.from(this.mac.info().id));
  }

  get accountText(): string {
    return encodeBase64url(this.account);
  }

  /** Another full device of the person's, listed in a new head the computer signs. */
  join(): DevDevice {
    const { words, wrap } = this.mac.recovery(this.chain);
    const joining = ok(crypto.recoverDevDevice({ chain: this.chain, words, wrap })).device;
    const last = this.chain.last();
    const listed = ok(crypto.decodeObject("bundle", this.heads.at(-1) ?? new Uint8Array())).object;
    const devices = [...(listed.devices as TapeMap[]), joining.deviceEntry()];
    devices.sort((a, b) => Buffer.compare(Buffer.from(a.id as Uint8Array), Buffer.from(b.id as Uint8Array)));
    const members: TapeMap = {
      seq: last.seq + 1,
      account: this.account,
      prev: last.head,
      at: Date.now() - 50_000,
      devices,
      scopes: listed.scopes as TapeMap[],
      // A head after a home head names the same home (crypto objects spec, rule 265).
      ...homeOf(listed),
    };
    const { head } = ok(joining.signHead(members));
    ok(this.chain.extend(head));
    this.heads.push(head);
    return joining;
  }

  /** The next head, without `device`, signed by the computer: a device removed (crypto objects spec, rule 52). */
  remove(device: DevDevice): Uint8Array {
    const last = this.chain.last();
    const listed = ok(crypto.decodeObject("bundle", this.heads.at(-1) ?? new Uint8Array())).object;
    const gone = Buffer.from(device.info().id);
    const devices = (listed.devices as TapeMap[]).filter((entry) => !gone.equals(Buffer.from(entry.id as Uint8Array)));
    const scopes = listed.scopes as TapeMap[];
    const members: TapeMap = { seq: last.seq + 1, account: this.account, prev: last.head, at: Date.now(), devices, scopes, ...homeOf(listed) };
    const { head } = ok(this.mac.signHead(members));
    ok(this.chain.extend(head));
    this.heads.push(head);
    return head;
  }

  /** `scope` at its current epoch by the chain, as a device names it (crypto objects spec, rule 24): 1 until a take-in turns it (rule 290). */
  current(scope: string): { readonly scope: string; readonly epoch: number } {
    const current = this.chain.currentEpoch(scope, Date.now());
    return { scope, epoch: current.ok ? current.epoch : 1 };
  }

  /**
   * A web grant for a browser's session key, signed with the background key of `by` (the phone unless said), as an approving device signs one
   * (crypto objects spec, rule 116); `nbf` and `exp` as given, or twelve hours from now.
   */
  grant(browser: Uint8Array, options: { readonly by?: DevDevice; readonly nbf?: number; readonly exp?: number } = {}): Grant {
    const now = Date.now();
    const nbf = options.nbf ?? now - 1000;
    const members: TapeMap = {
      kind: "web",
      account: this.account,
      bundle: this.chain.last().head,
      scopes: [this.current("conversation"), this.current("core")],
      nbf,
      exp: options.exp ?? nbf + 12 * HOUR,
      reads: 1_000_000,
      releases: 100_000,
      browser,
    };
    const bytes = ok((options.by ?? this.phone).sign("intent", members, "background")).signed;
    return { bytes, id: ok(crypto.decodeObject("intent", bytes)).id };
  }

  /**
   * A hands grant for the person's own Chrome's session key, signed with the background key of `by` (the phone unless said), as an approving
   * device signs one (crypto objects spec, rule 200): no scope, no budget, and the computer's name as its label.
   */
  handsGrant(browser: Uint8Array, options: { readonly by?: DevDevice; readonly nbf?: number; readonly exp?: number; readonly label?: string } = {}): Grant {
    const now = Date.now();
    const nbf = options.nbf ?? now - 1000;
    const members: TapeMap = {
      kind: "hands",
      account: this.account,
      bundle: this.chain.last().head,
      scopes: [],
      nbf,
      exp: options.exp ?? nbf + 12 * HOUR,
      browser,
      ext: { label: options.label ?? "Work laptop" },
    };
    const bytes = ok((options.by ?? this.phone).sign("intent", members, "background")).signed;
    return { bytes, id: ok(crypto.decodeObject("intent", bytes)).id };
  }

  /** The head without the home that the computer signs as it leaves for the cloud (home spec, rule 65): the Sylo is the cloud's from it. */
  homeOff(): Uint8Array {
    const last = this.chain.last();
    const statement = ok(
      this.mac.sign("home", { account: this.account, prev: last.head, seq: last.seq + 1, from: this.mac.info().id, at: Date.now() - 1000 }, "passcode"),
    ).signed;
    const head = ok(this.mac.signHomeHead({ chain: this.chain, statement, home: null, at: Date.now() - 1000 })).head;
    ok(this.chain.extend(head));
    this.heads.push(head);
    return head;
  }

  /** The head that names the computer as the home: a move's commit. */
  homeOn(device: DevDevice = this.mac): void {
    const last = this.chain.last();
    const statement = ok(
      device.sign("home", { account: this.account, prev: last.head, seq: last.seq + 1, to: device.info().id, at: Date.now() - 40_000 }, "passcode"),
    ).signed;
    const head = ok(device.signHomeHead({ chain: this.chain, statement, home: device.info().id, at: Date.now() - 40_000 })).head;
    ok(this.chain.extend(head));
    this.heads.push(head);
  }

  /** A session intent of the phone for `activationKey` and its keys sealed to it, as a `session` frame (client protocol, rule 47). */
  session(
    activationKey: string,
    options: { readonly oneTurn?: boolean; readonly item?: TapeMap; readonly sub?: readonly string[]; readonly nbf?: number; readonly exp?: number } = {},
  ): { readonly intent: string; readonly sealedKeys: string } {
    const keyObject = decodeBase64url(activationKey) ?? new Uint8Array();
    const nbf = options.nbf ?? Date.now() - 1000;
    const members: TapeMap = {
      kind: options.sub === undefined ? "session" : "sub",
      account: this.account,
      bundle: this.chain.last().head,
      scopes: options.sub === undefined ? [this.current("conversation"), this.current("core")] : options.sub.map((scope) => this.current(scope)),
      ...(options.sub === undefined ? {} : { parent: new Uint8Array(32).fill(1) }),
      nbf,
      exp: options.exp ?? nbf + HOUR,
      reads: 1000,
      aud: ok(crypto.decodeObject("activation-key", keyObject)).id,
      ...(options.oneTurn === true ? { ext: { "!one-turn": true, ...(options.item === undefined ? {} : { "!item": options.item }) } } : {}),
    };
    const intent = ok(this.phone.sign("intent", members, "background")).signed;
    const sealed = ok(this.phone.sealIntentKeys({ activationKey: keyObject, intent })).sealed;
    return { intent: encodeBase64url(intent), sealedKeys: encodeBase64url(sealed) };
  }

  /**
   * A message the phone leaves in the mailbox for `ticket`'s activation (client protocol, rule 953): the item, its one-turn intent naming that
   * item (crypto objects rule 289), and its keys. `activation` names another activation's key object (a runtime started since), `nbf` and
   * `exp` the intent's times, and `unbound` leaves `!item` out, as a device of before crypto objects 1.47 signs it.
   */
  mailboxItem(
    ticket: Uint8Array,
    clientMessageId: string,
    text: string,
    options: { readonly activation?: Uint8Array; readonly nbf?: number; readonly exp?: number; readonly unbound?: true; readonly send?: object } = {},
  ): { readonly item: string; readonly intent: string; readonly keys: string } {
    const activation = options.activation ?? ok(this.chain.verifyHomeTicket({ ticket, now: Date.now(), last: null })).activation;
    const times = { ...(options.nbf === undefined ? {} : { nbf: options.nbf }), ...(options.exp === undefined ? {} : { exp: options.exp }) };
    const item = this.sealItem(clientMessageId, text, options.send);
    const binding = ok(crypto.itemBinding({ item, id: clientMessageId })).binding;
    const session = this.session(encodeBase64url(activation), { oneTurn: true, ...(options.unbound === true ? {} : { item: binding }), ...times });
    return { item: encodeBase64url(item), intent: session.intent, keys: session.sealedKeys };
  }

  /**
   * A mailbox item of `text` as `clientMessageId`'s `send` frame, sealed with no secret to `conversation` (crypto objects rule 276): which
   * needs no secret, so the relay could seal one as well as the phone.
   */
  sealItem(clientMessageId: string, text: string, send: object = {}): Uint8Array {
    const plaintext = new TextEncoder().encode(JSON.stringify({ v: 1, type: "send", clientMessageId, text, ...send }));
    const ctx = { use: "mailbox", account: this.account, id: clientMessageId };
    return ok(this.chain.sealToCurrent({ scope: "conversation", ctx, plaintext, now: Date.now() })).envelope;
  }

  /**
   * The routine intent the phone signs with its presence key for an open routine card (client protocol, rule 111): the card's schedule and scopes at their
   * current epochs, from a second ago for 400 days, with the budgets the key release spec's rule 16 gives.
   */
  routineIntent(card: { readonly schedule: TapeMap; readonly scopes: readonly string[]; readonly routine?: string }): string {
    const nbf = Date.now() - 1000;
    const days = 400;
    const times = Array.isArray(card.schedule.at) ? card.schedule.at.length : 1;
    const releases = Math.min(100_000, times * days + 1);
    const members: TapeMap = {
      kind: "routine",
      account: this.account,
      bundle: this.chain.last().head,
      scopes: card.scopes.map((scope) => this.current(scope)),
      nbf,
      exp: nbf + days * 24 * HOUR,
      reads: Math.min(1_000_000, 200 * releases),
      releases,
      routine: card.routine ?? drawId((length) => globalThis.crypto.getRandomValues(new Uint8Array(length))),
      schedule: card.schedule,
    };
    return encodeBase64url(ok(this.phone.sign("intent", members, "passcode")).signed);
  }

  /** A cancel statement of the phone's for `target` (crypto objects spec, rule 98). */
  cancel(target: TapeMap): Uint8Array {
    return ok(this.phone.sign("cancel", { account: this.account, bundle: this.chain.last().head, at: Date.now(), ...target }, "background")).signed;
  }
}

/** A head's home fact alone, as the next head carries it on (crypto objects spec, rule 265): `ext` holding it, or nothing for a head naming no home. */
function homeOf(head: TapeMap): { readonly ext?: TapeMap } {
  const ext = head.ext as TapeMap | undefined;
  return ext?.["!home"] === undefined ? {} : { ext: { "!home": ext["!home"] as TapeMap } };
}

/** A web grant's bytes and its id (crypto objects spec, rule 11). */
export interface Grant {
  readonly bytes: Uint8Array;
  readonly id: Uint8Array;
}

/** One call the keeper took: its method, path and body, and the headers it came with. */
export interface KeeperCall {
  readonly method: string;
  readonly path: string;
  readonly body: string;
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
}

/** One answer of the keeper's: a status, and JSON or bytes. */
type Answered = { readonly status: number; readonly json?: unknown; readonly raw?: Uint8Array };

/** A record the backend holds, as `list_records` answers it (backend API spec, rule 45). */
export interface HeldRecord {
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly at: number;
  readonly envelope: string;
}

/** The computer's keeper on the bridge's socket, as the desktop app's agent answers the runtime (the home spec, rules 34 to 43). */
export class FakeKeeper {
  readonly calls: KeeperCall[] = [];
  readonly secret = new Uint8Array(32).fill(7);
  readonly agent = new Uint8Array(32).fill(9);
  port = 0;
  /** While set, a release waits for it before the keeper answers. */
  holdRedeem: Promise<void> | undefined;
  /** The error reports the runtime sent, each the envelope as it came (the home spec, rule 75). */
  readonly reports: string[] = [];
  /** The requests whose body their route could not read as JSON, which the keeper refused. */
  readonly unreadable: { readonly method: string; readonly path: string }[] = [];
  /** When the keeper's storage began (key release spec, rule 66), before which it serves no occurrence (rule 12). */
  since = 1;
  /** What the keeper answered each release with, in order: a code, or the receipt and whether it was a kept one. */
  readonly releases: ({ readonly receipt: string; readonly retry: boolean } | { readonly error: string })[] = [];
  readonly #world: World;
  readonly #server: Server;
  #ticket: Uint8Array | undefined;
  #receipts = 0;
  #lastReceipt: Uint8Array | undefined;
  /** A routine's receipts and releases kept for a retry, by intent, occurrence and activation (key release spec, rules 33 and 66). */
  readonly #kept = new Map<string, { readonly receipt: string; readonly release: string }>();
  /** The account's blobs at the backend, by id: a package's parts the runtime sent, and the scopes' blobs the cloud left. */
  readonly blobs = new Map<string, { readonly scope: string; readonly bytes: Uint8Array }>();
  /** The scopes' records the cloud left at the backend. */
  readonly records: HeldRecord[] = [];
  /** What the runtime deleted at the backend: records by `scope/kind/id`, blobs and deposits by id. */
  readonly deleted: string[] = [];
  /** The move's keys the keeper gave (home spec, rule 51), by purpose and the activation's id; refused while `moving` is off. */
  readonly moveKeys: { readonly purpose: string; readonly activation: string }[] = [];
  /** Blobs whose next read the backend answers 503, once each: a part's fetch that fails partway through a move's import. */
  readonly failOnce = new Set<string>();
  moving: boolean = false;
  /** What the keeper answers tickets and tunnel proofs with in their place, while a test says: a refusal of its own, whatever the chain. */
  refuse: { readonly status: number; readonly code: string } | undefined;
  /** The model the person's computer has chosen, as the agent keeps it in its own file (the home spec, rule 74); undefined is a computer with none. */
  localModel: { readonly app: string; readonly port: number } | undefined;

  constructor(world: World) {
    this.#world = world;
    this.#server = createServer((request, response) => {
      void readBytes(request).then((bytes) => {
        const path = request.url ?? "";
        const body = bytes.toString("utf8");
        this.calls.push({ method: request.method ?? "", path, body, headers: request.headers });
        if (request.method === "POST" && path === "/model") {
          void this.#model(request.headers["x-local-app"], bytes, response);
          return;
        }
        const held = path.startsWith("/release/v1/redeem/") ? this.holdRedeem : undefined;
        void (held ?? Promise.resolve()).then(() => {
          const answered = this.#answered(request.method ?? "", path, bytes, body);
          if (answered.raw !== undefined) {
            response.writeHead(answered.status, { "content-type": "application/octet-stream" }).end(answered.raw);
            return;
          }
          response.writeHead(answered.status, { "content-type": "application/json" }).end(JSON.stringify(answered.json));
        });
      });
    });
  }

  /**
   * The keeper's answer to one request. The runtime's error reports are the SDK's envelopes, newline-delimited JSON rather than one JSON document, and
   * the keeper takes them whole (the home spec, rule 75); a body any other route cannot read is refused as `invalid_request`, as the real keeper
   * refuses it. An answer never throws on a body: a throw here is an unhandled rejection that fails whatever test is running.
   */
  #answered(method: string, path: string, bytes: Buffer, body: string): Answered {
    if (method === "POST" && path.split("?")[0] === "/report") {
      this.reports.push(body);
      return { status: 200, json: {} };
    }
    try {
      return this.#move(method, path, bytes) ?? this.#answer(method, path, body);
    } catch (error) {
      if (error instanceof SyntaxError) {
        this.unreadable.push({ method, path });
        return { status: 400, json: { error: "invalid_request" } };
      }
      throw error;
    }
  }

  /**
   * The agent's `/model` (the home spec, rule 74): the body goes unchanged to the app on the loopback port the person's choice names, and the app's status and
   * stream come back as they arrive. The agent's own refusals are JSON `error` codes.
   */
  async #model(app: string | string[] | undefined, bytes: Buffer, response: ServerResponse): Promise<void> {
    const refuse = (status: number, error: string) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ error }));
    const chosen = this.localModel;
    if (chosen === undefined) {
      refuse(503, "not_set");
      return;
    }
    if (app !== chosen.app) {
      refuse(409, "changed");
      return;
    }
    if (bytes.length > 8 * 1024 * 1024) {
      refuse(413, "too_large");
      return;
    }
    const path = chosen.app === "ollama" ? "/api/chat" : "/v1/chat/completions";
    let upstream: Response;
    try {
      upstream = await fetch(`http://127.0.0.1:${chosen.port}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: new Uint8Array(bytes),
      });
    } catch {
      refuse(503, "not_running");
      return;
    }
    response.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/octet-stream" });
    for await (const chunk of upstream.body ?? []) {
      response.write(chunk);
    }
    response.end();
  }

  /** The routes a move in reaches (backend API spec, rules 45, 49 to 52, 159, 169 and 170; the home spec, rule 51), or undefined for others. */
  #move(method: string, path: string, bytes: Buffer): Answered | undefined {
    const route = new URL(`http://keeper${path}`).pathname;
    if (method === "POST" && route === "/move") {
      return this.#moveKeys(JSON.parse(bytes.toString("utf8")) as { readonly activation: string; readonly for: string });
    }
    return route.startsWith("/backend/v1/") ? this.#backend(method, route.slice("/backend".length), bytes) : undefined;
  }

  /** A move's keys as the keeper signs them: a session intent for `core` alone for the runtime's activation, its keys sealed to it. */
  #moveKeys(asked: { readonly activation: string; readonly for: string }): Answered {
    const world = this.#world;
    const activation = decodeBase64url(asked.activation) ?? new Uint8Array();
    const id = ok(crypto.decodeObject("activation-key", activation)).id;
    if (!this.moving || (asked.for === "import") === world.isHome) {
      return { status: 409, json: { error: "not_moving" } };
    }
    // The real keeper gives one for each purpose and activation (its own tests hold it to that); the test's counts what it gave.
    const now = Date.now();
    const members: TapeMap = {
      kind: "session",
      account: world.account,
      bundle: world.chain.last().head,
      // `core`'s current epoch and the one before, as the newest head lists them (the home spec, rule 51).
      scopes: world.chain
        .last()
        .scopes.filter((entry) => entry.scope === "core" && entry.epoch <= world.current("core").epoch)
        .slice(-2)
        .map(({ scope, epoch }) => ({ scope, epoch })),
      nbf: now - 1000,
      exp: now + 15 * 60_000,
      reads: 1,
      aud: id,
    };
    const intent = ok(world.mac.sign("intent", members, "background")).signed;
    const keys = ok(world.mac.sealIntentKeys({ activationKey: activation, intent })).sealed;
    this.moveKeys.push({ purpose: asked.for, activation: encodeBase64url(id) });
    return { status: 200, json: { intent: encodeBase64url(intent), keys: encodeBase64url(keys) } };
  }

  /** The backend's routes a move reaches: the listings, the blobs, the deletions and the Unlock Log. */
  #backend(method: string, target: string, bytes: Buffer): Answered | undefined {
    if (method === "GET" && target === "/v1/kinds") {
      const kinds = new Map<string, { scope: string; kind: string; count: number }>();
      for (const record of this.records) {
        const key = `${record.scope}/${record.kind}`;
        kinds.set(key, { scope: record.scope, kind: record.kind, count: (kinds.get(key)?.count ?? 0) + 1 });
      }
      return { status: 200, json: { kinds: [...kinds.values()] } };
    }
    const listed = target.match(/^\/v1\/records\/([a-z]+)\/([a-z-]+)$/);
    if (method === "GET" && listed !== null) {
      return { status: 200, json: { records: this.records.filter((record) => record.scope === listed[1] && record.kind === listed[2]), used: 0 } };
    }
    if (method === "GET" && target === "/v1/blobs") {
      const stored = [...this.blobs].filter(([id]) => !id.startsWith("pkg-")).map(([id, held]) => ({ id, scope: held.scope, size: held.bytes.length, at: 1 }));
      return { status: 200, json: { stored } };
    }
    const blob = target.match(/^\/v1\/blobs\/([A-Za-z0-9_-]+)$/);
    if (blob !== null) {
      return this.#blob(method, blob[1] ?? "", bytes);
    }
    return this.#deletion(method, target, bytes);
  }

  #blob(method: string, id: string, bytes: Buffer): Answered {
    if (method === "PUT") {
      this.blobs.set(id, { scope: "core", bytes: new Uint8Array(bytes) });
      return { status: 200, json: { id, scope: "core", size: bytes.length, at: 1 } };
    }
    if (method === "DELETE") {
      this.deleted.push(id);
      this.blobs.delete(id);
      return { status: 200, json: {} };
    }
    if (this.failOnce.delete(id)) {
      return { status: 503, json: { error: "unavailable" } };
    }
    const held = this.blobs.get(id);
    return held === undefined ? { status: 404, json: { error: "blob_not_found" } } : { status: 200, raw: held.bytes };
  }

  #deletion(method: string, target: string, bytes: Buffer): Answered | undefined {
    if (method === "POST" && target === "/v1/changesets") {
      const changes = (JSON.parse(bytes.toString("utf8")) as { changes: { scope: string; kind: string; id: string; op: string }[] }).changes;
      this.deleted.push(...changes.filter((change) => change.op === "delete").map((change) => `${change.scope}/${change.kind}/${change.id}`));
      return { status: 200, json: { cursor: 1, at: 1 } };
    }
    if (method === "DELETE" && target.startsWith("/v1/deposits/")) {
      this.deleted.push(`deposit:${target.slice("/v1/deposits/".length)}`);
      return { status: 200, json: {} };
    }
    return method === "POST" && target === "/v1/unlock-log" ? { status: 200, json: { seq: 1, at: 1, hash: "AA" } } : undefined;
  }

  listen(socket: string): Promise<KeeperAddress> {
    return listenKeeper(this.#server, socket);
  }

  close(): void {
    this.#server.close();
  }

  /** The keeper's routes, the order of the calls kept: the paths alone, the backend's without its query. */
  paths(): string[] {
    return this.calls.map((call) => call.path.split("?")[0] ?? "");
  }

  /** A home ticket for the activation and key the runtime names; while the chain names no home here, `not_home` (the home spec, rule 41). */
  #ticketOf(json: Record<string, string | undefined>): Answered {
    const world = this.#world;
    if (!world.isHome) {
      return { status: 409, json: { error: "not_home" } };
    }
    const at = Date.now() - 1000;
    const members = {
      account: world.account,
      bundle: world.chain.last().head,
      device: world.mac.info().id,
      activation: decodeBase64url(json.activation ?? "") ?? new Uint8Array(),
      key: decodeBase64url(json.key ?? "") ?? new Uint8Array(),
      at,
      exp: at + 24 * HOUR,
    };
    this.#ticket = ok(world.mac.sign("home-ticket", members, "background")).signed;
    return { status: 200, json: { ticket: encodeBase64url(this.#ticket) } };
  }

  /** A test's refusal of a ticket or a tunnel proof, while it sets one. */
  #refused(route: string): Answered | undefined {
    const refuse = this.refuse;
    return refuse !== undefined && (route === "POST /ticket" || route === "POST /tunnel-proof")
      ? { status: refuse.status, json: { error: refuse.code } }
      : undefined;
  }

  #answer(method: string, path: string, body: string): Answered {
    const world = this.#world;
    const json = body === "" ? {} : (JSON.parse(body) as Record<string, string | undefined>);
    if (method === "GET" && path.startsWith("/backend/v1/bundle")) {
      const from = Number(new URL(`http://keeper${path}`).searchParams.get("from") ?? "0");
      return { status: 200, json: { heads: world.heads.slice(from).map((head) => encodeBase64url(head)) } };
    }
    const route = `${method} ${path.split("?")[0]}`;
    const refused = this.#refused(route);
    if (refused !== undefined) {
      return refused;
    }
    switch (route) {
      case "POST /ticket":
        return this.#ticketOf(json);
      case "POST /tunnel-proof": {
        // As the real keeper: a proof only while its newest chain names this computer as the home (rule 41).
        if (!world.isHome) {
          return { status: 409, json: { error: "not_home" } };
        }
        const members = {
          account: world.account,
          bundle: world.chain.last().head,
          challenge: decodeBase64url(json.challenge ?? "") ?? new Uint8Array(),
          ticket: decodeBase64url(json.ticket ?? "") ?? new Uint8Array(),
          at: Date.now(),
        };
        return { status: 200, json: { proof: encodeBase64url(ok(world.mac.sign("tunnel-proof", members, "background")).signed) } };
      }
      case "POST /clock":
        return { status: 200, json: {} };
      case "GET /local":
        return this.port === 0
          ? { status: 503, json: { error: "unavailable" } }
          : { status: 200, json: { port: this.port, secret: encodeBase64url(this.secret), agent: encodeBase64url(this.agent) } };
      case `POST /release/v1/redeem/${world.accountText}`:
        return this.#release(json);
      case `GET /release/v1/state/${world.accountText}`:
        return { status: 200, json: { since: this.since } };
      case `POST /release/v1/stamp/${world.accountText}`:
      case `POST /release/v1/cancel/${world.accountText}`:
        return { status: 200, json: {} };
      case "POST /backend/v1/cancels":
        return { status: 200, json: { recorded: true, intent: encodeBase64url(new Uint8Array(32)) } };
      case "POST /backend/v1/notify":
        return { status: 200, json: { tokens: 0, sent: 0 } };
      default:
        return { status: 404, json: { error: "not_found" } };
    }
  }

  /**
   * A home's release under a web grant (key release spec, rules 60 and 63), as the keeper makes one: the grant's channel proof checked with the
   * channel's hash against the chain, then a receipt the computer's background key signs and the grant's scopes sealed to the activation. A request
   * with no proof is a routine's.
   */
  #release(json: Record<string, string | undefined>): Answered {
    const world = this.#world;
    const intent = decodeBase64url(json.intent ?? "") ?? new Uint8Array();
    const activation = decodeBase64url(json.activation ?? "") ?? new Uint8Array();
    const proof = decodeBase64url(json.proof ?? "");
    const hash = decodeBase64url(json.hash ?? "");
    if (json.proof === undefined && json.hash === undefined) {
      return this.#routineRelease(json, intent, activation);
    }
    if (proof === undefined || hash === undefined) {
      return { status: 400, json: { error: "invalid_request" } };
    }
    const checked = world.chain.verifyChannelProof({ proof, hash, now: Date.now(), intent, cancelled: [] });
    if (!checked.ok) {
      return { status: 403, json: { error: "intent_refused", detail: checked.code } };
    }
    return this.#released(intent, activation, Date.now());
  }

  /**
   * A home's release for a routine's occurrence (key release spec, rules 60, 62 and 63), as the keeper makes one: the intent checked in the background role
   * against the chain, the occurrence's due check against its root's schedule and `nbf` by the keeper's clock and `since`, then a receipt whose `due` is the
   * occurrence. A second ask for the same occurrence from the same activation is answered with the kept receipt (rules 33 and 66).
   */
  #routineRelease(json: Record<string, string | undefined>, intent: Uint8Array, activation: Uint8Array): Answered {
    const parent = json.parent === undefined ? undefined : decodeBase64url(json.parent);
    const occurrence = Number(json.occurrence);
    if (!Number.isSafeInteger(occurrence) || (json.parent !== undefined && parent === undefined)) {
      return this.#refuse(400, "invalid_request");
    }
    const now = Date.now();
    const verified = this.#world.chain.verifyIntent({ intent, now, cancelled: [], as: "background", ...(parent === undefined ? {} : { parent }) });
    if (!verified.ok) {
      return this.#refuse(403, "intent_refused", verified.code);
    }
    const root = ok(crypto.decodeObject("intent", parent ?? intent)).object;
    const due = dueCheck({ schedule: root.schedule, nbf: Number(root.nbf), since: this.since, occurrence, now });
    if (!due.ok) {
      return this.#refuse(409, due.code);
    }
    const key = `${encodeBase64url(verified.id)} ${occurrence} ${encodeBase64url(ok(crypto.decodeObject("activation-key", activation)).id)}`;
    const kept = this.#kept.get(key);
    if (kept !== undefined) {
      this.releases.push({ receipt: kept.receipt, retry: true });
      return { status: 200, json: { ...kept, retry: true } };
    }
    const answered = this.#released(intent, activation, occurrence);
    const made = answered.json as { readonly receipt: string; readonly release: string };
    this.#kept.set(key, { receipt: made.receipt, release: made.release });
    this.releases.push({ receipt: made.receipt, retry: false });
    return answered;
  }

  #refuse(status: number, error: string, detail?: string): Answered {
    this.releases.push({ error });
    return { status, json: { error, ...(detail === undefined ? {} : { detail }) } };
  }

  /** The home chain's next receipt for `intent`, `due` as given, signed by the computer's background key, and the intent's scopes sealed to the activation. */
  #released(intent: Uint8Array, activation: Uint8Array, due: number): { readonly status: number; readonly json: unknown } {
    const world = this.#world;
    const scopes = ok(world.mac.homeReleaseScopes({ chain: world.chain, intent })).scopes;
    this.#receipts += 1;
    const members = {
      account: world.account,
      bundle: world.chain.last().head,
      seq: this.#receipts,
      ...(this.#lastReceipt === undefined ? {} : { prev: this.#lastReceipt }),
      intent: ok(crypto.decodeObject("intent", intent)).id,
      aud: ok(crypto.decodeObject("activation-key", activation)).id,
      scopes: scopes.map((scope) => ({ scope: scope.scope, epoch: scope.epoch })),
      due,
      at: Date.now(),
    };
    const receipt = ok(world.mac.sign("home-receipt", members, "background")).signed;
    const receiptId = ok(crypto.decodeObject("home-receipt", receipt)).id;
    this.#lastReceipt = receiptId;
    const release = ok(world.mac.sealHomeRelease({ chain: world.chain, activationKey: activation, receipt: receiptId, scopes })).release;
    return { status: 200, json: { receipt: encodeBase64url(receipt), release: encodeBase64url(release), retry: false } };
  }
}

/** What a stand-in model app was asked: the path the agent forwarded to and the body, once whole. */
export interface AppCall {
  readonly path: string;
  readonly body: Record<string, unknown>;
}

/**
 * Ollama or LM Studio, played by the test on a loopback port of its own: Ollama's native `/api/chat` answers in JSON lines and LM Studio's
 * `/v1/chat/completions` in an event stream, each a reply of `reply` word by word, then its usage.
 */
export class StandInModel {
  readonly calls: AppCall[] = [];
  reply = "Hello from my own computer";
  port = 0;
  readonly #server: Server;

  constructor() {
    this.#server = createServer((request, response) => {
      void readBytes(request).then((bytes) => {
        const path = request.url ?? "";
        this.calls.push({ path, body: JSON.parse(bytes.toString("utf8")) as Record<string, unknown> });
        if (path === "/api/chat") {
          const words = this.reply.split(" ");
          const lines = words.map((word, at) => ({ model: "qwen3:30b", message: { role: "assistant", content: at === 0 ? word : ` ${word}` }, done: false }));
          lines.push({
            model: "qwen3:30b",
            message: { role: "assistant", content: "" },
            done: true,
            done_reason: "stop",
            prompt_eval_count: 40,
            eval_count: words.length,
          } as never);
          response.writeHead(200, { "content-type": "application/x-ndjson" }).end(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
          return;
        }
        if (path === "/v1/chat/completions") {
          response.writeHead(200, { "content-type": "text/event-stream" }).end(modelStream(this.reply));
          return;
        }
        response.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ error: "not found" }));
      });
    });
  }

  listen(): Promise<number> {
    return new Promise((resolve) => {
      this.#server.listen(0, "127.0.0.1", () => {
        const address = this.#server.address();
        this.port = typeof address === "object" && address !== null ? address.port : 0;
        resolve(this.port);
      });
    });
  }

  close(): void {
    this.#server.close();
    this.#server.closeAllConnections();
  }
}

function readBytes(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

/** A relay frame either way, as the test reads and writes it. */
export type Frame = { readonly type: string } & Record<string, unknown>;
/** A gateway call's answer as the test's provider gives it: a status, a body, and, to keep it going, a promise it waits for first. */
export interface GatewayAnswer {
  readonly status: number;
  readonly body: Uint8Array;
  readonly hold?: Promise<void>;
  /** A refusal in place of an answer: the gateway's code and its detail (the home spec, rule 29), read once `hold` is over. */
  readonly error?: string;
  readonly detail?: string;
}

/** OpenRouter's event stream for a reply of `text`, its usage in the last chunk. */
export function modelStream(text: string): Uint8Array {
  const events = [
    { choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 1, cost: 0.001 } },
  ];
  return new TextEncoder().encode(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`);
}

/** The relay, played by the test on the stand-in edge's pipe: it answers the hello by itself and keeps every frame the runtime sends. */
export class FakeRelay {
  readonly frames: Frame[] = [];
  /** When each of `frames` came, by the test's clock. */
  readonly at: number[] = [];
  readonly opened: string[] = [];
  readonly closed: number[] = [];
  /** How many of the runtime's frames had come when each tunnel closed, so a test can tell what came before a close. */
  readonly closedAfter: number[] = [];
  /** The gateway's requests with their bodies, once whole. */
  readonly gateway: { readonly request: Frame; readonly body: Uint8Array }[] = [];
  /** How the test's gateway answers each request; a chat role gets a reply by default. */
  answer: (request: Frame, body: Uint8Array) => GatewayAnswer = (request) =>
    request.role === "embedding"
      ? { status: 200, body: new TextEncoder().encode(JSON.stringify({ vectors: [] })) }
      : { status: 200, body: modelStream("Hello from home") };
  /** Whether the relay welcomes a hello: off, it says nothing. */
  welcomes: boolean = true;
  /** The minor the relay speaks (the home spec, rule 39). */
  minor: number = 3;
  /** A move's tail's parts and the box's saved home it serves a piece at a time (rules 52 and 54). */
  tailParts: readonly Uint8Array[] = [];
  boxBytes: Uint8Array | undefined;
  readonly #world: World;
  readonly #socket: WebSocket;
  readonly #bodies = new Map<number, { readonly request: Frame; readonly parts: Uint8Array[]; size: number }>();
  readonly #listeners = new Set<(channel: number, payload: Uint8Array) => void>();
  #challenge = "";
  ticket: Uint8Array | undefined;
  #next = 1;

  private constructor(world: World, socket: WebSocket) {
    this.#world = world;
    this.#socket = socket;
    socket.binaryType = "arraybuffer";
    socket.addEventListener("message", (event) => this.#heard(event.data));
  }

  static async connect(world: World, port: number): Promise<FakeRelay> {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/test`);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    return new FakeRelay(world, socket);
  }

  /** Sends a relay frame to the runtime. */
  send(frame: Frame): void {
    this.#socket.send(JSON.stringify({ v: 1, ...frame }));
  }

  /** Sends a data message to the runtime (the home spec, rule 9). */
  sendData(kind: number, number: number, payload: Uint8Array): void {
    const bytes = new Uint8Array(5 + payload.length);
    bytes[0] = kind;
    new DataView(bytes.buffer).setUint32(1, number, false);
    bytes.set(payload, 5);
    this.#socket.send(bytes);
  }

  /** Closes the tunnel from the relay's side. */
  drop(code = 1001): void {
    this.#socket.send(JSON.stringify({ pipe: "close", code }));
  }

  close(): void {
    this.#socket.close();
  }

  /** The frames of `type` the runtime sent so far. */
  of(type: string): Frame[] {
    return this.frames.filter((frame) => frame.type === type);
  }

  async next(type: string, after = 0, ms = 15_000): Promise<Frame> {
    await until(() => this.of(type).length > after, ms, `the runtime's ${type}`);
    return this.of(type)[after] as Frame;
  }

  /** A channel's number for a new channel, as the relay gives one (rule 14). */
  channelNumber(): number {
    const number = this.#next;
    this.#next += 1;
    return number;
  }

  onChannel(listener: (channel: number, payload: Uint8Array) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #heard(data: unknown): void {
    if (typeof data !== "string") {
      this.#data(new Uint8Array(data as ArrayBuffer));
      return;
    }
    const json = JSON.parse(data) as Record<string, unknown>;
    if (typeof json.pipe === "string") {
      if (json.pipe === "home_open") {
        this.opened.push(String(json.path));
        this.#challenge = encodeBase64url(globalThis.crypto.getRandomValues(new Uint8Array(32)));
        this.send({ type: "relay_hello", minor: this.minor, challenge: this.#challenge, time: Date.now() });
      } else if (json.pipe === "home_closed") {
        this.closed.push(Number(json.code));
        this.closedAfter.push(this.frames.length);
      }
      return;
    }
    this.#frameHeard(json as Frame);
  }

  /** A relay frame the runtime sent, kept and answered as the relay answers it. */
  #frameHeard(frame: Frame): void {
    this.frames.push(frame);
    this.at.push(Date.now());
    if (frame.type === "move_get" || frame.type === "box_get") {
      this.#piece(frame);
      return;
    }
    if (frame.type === "heads_get") {
      // The chain from `from`, as the relay serves it to a runtime with no ticket (the home spec, rule 68).
      for (const head of this.#world.heads.slice(Number(frame.from))) {
        this.send({ type: "head", head: encodeBase64url(head) });
      }
      this.send({ type: "heads_end", more: false });
    } else if (frame.type === "home_hello") {
      this.#hello(frame);
    } else if (frame.type === "ping") {
      this.send({ type: "pong", at: Date.now() });
    } else if (frame.type === "gateway_request") {
      this.#bodies.set(Number(frame.id), { request: frame, parts: [], size: 0 });
      if (frame.size === 0) {
        this.#whole(Number(frame.id));
      }
    }
  }

  /** A piece of the tail's part or of the box's saved home, from its offset (the home spec, rules 52 and 54). */
  #piece(frame: Frame): void {
    const id = Number(frame.id);
    const offset = Number(frame.offset);
    const whole = frame.type === "move_get" ? this.tailParts[Number(frame.part)] : this.boxBytes;
    const answer = frame.type === "move_get" ? { type: "move_part", id, part: Number(frame.part) } : { type: "box_part", id };
    if (whole === undefined) {
      // A relay that holds no tail at all says so (`no_tail`), and `no_part` only past a tail's last part.
      const none = this.tailParts.length === 0 ? "no_tail" : "no_part";
      this.send({ ...answer, refused: frame.type === "move_get" ? none : "no_box" });
      return;
    }
    if (offset >= whole.length) {
      this.send({ ...answer, refused: "out_of_range" });
      return;
    }
    this.send({ ...answer, size: whole.length });
    this.sendData(3, id, whole.subarray(offset, offset + 1_048_571));
  }

  /** The hello checked as the relay checks it (the home spec, rule 5), against the person's chain, and welcomed. */
  #hello(frame: Frame): void {
    const ticket = decodeBase64url(String(frame.ticket)) ?? new Uint8Array();
    const verified = ok(this.#world.chain.verifyHomeTicket({ ticket, now: Date.now(), last: null }));
    ok(
      this.#world.chain.verifyTunnelProof({
        proof: decodeBase64url(String(frame.proof)) ?? new Uint8Array(),
        challenge: decodeBase64url(this.#challenge) ?? new Uint8Array(),
        ticket: verified.id,
        now: Date.now(),
        last: null,
      }),
    );
    this.ticket = ticket;
    if (this.welcomes) {
      this.send({ type: "relay_welcome", minor: this.minor, state: "online", mailbox: 0, route: "relay-route", time: Date.now() });
    }
  }

  #data(bytes: Uint8Array): void {
    const kind = bytes[0];
    const number = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1, false);
    const payload = bytes.subarray(5);
    if (kind === 1) {
      for (const listener of this.#listeners) {
        listener(number, payload.slice());
      }
      return;
    }
    const body = this.#bodies.get(number);
    if (body === undefined) {
      return;
    }
    body.parts.push(payload.slice());
    body.size += payload.length;
    if (body.size >= Number(body.request.size)) {
      this.#whole(number);
    }
  }

  #whole(id: number): void {
    const held = this.#bodies.get(id);
    if (held === undefined) {
      return;
    }
    this.#bodies.delete(id);
    const body = Buffer.concat(held.parts);
    this.gateway.push({ request: held.request, body });
    const answer = this.answer(held.request, body);
    void (answer.hold ?? Promise.resolve()).then(() => {
      if (this.of("gateway_cancel").some((cancel) => cancel.id === id)) {
        this.send({ type: "gateway_end", id, sparks: 0, ok: false });
        return;
      }
      if (answer.error !== undefined) {
        this.send({ type: "gateway_error", id, code: answer.error, ...(answer.detail === undefined ? {} : { detail: answer.detail }) });
        return;
      }
      this.send({ type: "gateway_head", id, status: answer.status });
      if (answer.body.length > 0) {
        this.sendData(2, id, answer.body);
      }
      this.send({ type: "gateway_end", id, sparks: 1, ok: true });
    });
  }
}

/** The phone's end of one channel through the relay: the app's handshake, its channel proof, then the client protocol as fragments. */
export class Phone {
  readonly inner: Frame[] = [];
  readonly #relay: FakeRelay;
  readonly #world: World;
  readonly number: number;
  readonly #channel: HomeChannel;
  readonly #reader = new FragmentReader();
  readonly #stop: () => void;

  private constructor(world: World, relay: FakeRelay, number: number, channel: HomeChannel) {
    this.#world = world;
    this.#relay = relay;
    this.number = number;
    this.#channel = channel;
    this.#stop = relay.onChannel((on, payload) => {
      if (on === number) {
        const taken = this.#reader.take(ok(this.#channel.open(payload)).plaintext);
        if (taken.ok && taken.frame !== undefined) {
          this.inner.push(JSON.parse(taken.frame) as Frame);
        }
      }
    });
  }

  /**
   * Opens a channel to the runtime the relay's ticket vouches for, proved with the phone's background key (crypto objects spec, rules 272 to
   * 274), or with `by`'s, another full device of the person's.
   */
  static async open(world: World, relay: FakeRelay, options: { readonly by?: DevDevice } = {}): Promise<Phone> {
    const ticket = relay.ticket;
    if (ticket === undefined) {
      throw new Error("no ticket yet");
    }
    const verified = ok(world.chain.verifyHomeTicket({ ticket, now: Date.now(), last: null }));
    const started = ok(world.crypto.initiateHomeChannel({ account: world.account, ticket: verified.id, key: verified.key }));
    const number = relay.channelNumber();
    const answered = new Promise<Uint8Array>((resolve) => {
      const stop = relay.onChannel((channel, payload) => {
        if (channel === number) {
          stop();
          resolve(payload);
        }
      });
    });
    relay.send({ type: "channel_open", channel: number, from: "client" });
    relay.sendData(1, number, started.message);
    const finished = ok(started.initiator.finish(await answered));
    const phone = new Phone(world, relay, number, finished.channel);
    const last = world.chain.last();
    const proof = ok(
      (options.by ?? world.phone).sign("channel-proof", { account: world.account, bundle: last.head, hash: finished.hash }, "background"),
    ).signed;
    relay.sendData(1, number, ok(finished.channel.seal(proof)).message);
    return phone;
  }

  /** Sends an inner frame of the client protocol. */
  say(frame: Frame): void {
    const channel = this.#channel;
    for (const plaintext of cutFrame(JSON.stringify({ v: 1, ...frame }))) {
      this.#relay.sendData(1, this.number, ok(channel.seal(plaintext)).message);
    }
  }

  async next(type: string, ms = 15_000): Promise<Frame> {
    await until(() => this.inner.some((frame) => frame.type === type), ms, `the inner ${type}`);
    return this.inner.find((frame) => frame.type === type) as Frame;
  }

  /** Says hello and gives the activation the inner welcome names its session (client protocol, rules 47 and 950). */
  async connect(): Promise<string> {
    this.say({ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0, client: "test/1.0" });
    const welcome = await this.next("welcome");
    const activationKey = String(welcome.activationKey);
    this.say({ type: "session", ...this.#world.session(activationKey) });
    return activationKey;
  }

  /** Ends the channel, as the device's connection going does (the home spec, rule 16). */
  close(): void {
    this.#stop();
    this.#relay.send({ type: "channel_close", channel: this.number, reason: "client_gone" });
  }
}

/**
 * A browser's session key, as the web companion keeps one in WebCrypto (crypto objects spec, rule 109): it signs only what the crypto core
 * prepares for it.
 */
export class SessionKey {
  readonly publicKey: Uint8Array;
  readonly #privateKey: CryptoKey;

  private constructor(publicKey: Uint8Array, privateKey: CryptoKey) {
    this.publicKey = publicKey;
    this.#privateKey = privateKey;
  }

  static async create(): Promise<SessionKey> {
    const pair = await globalThis.crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    return new SessionKey(new Uint8Array(await globalThis.crypto.subtle.exportKey("raw", pair.publicKey)), pair.privateKey);
  }

  /** A channel proof under `grant` over the channel's hash (crypto objects spec, rules 273 and 285), the core making its body. */
  async channelProof(world: World, grant: Uint8Array, hash: Uint8Array): Promise<Uint8Array> {
    const prepared = ok(world.crypto.prepareChannelProof({ account: world.account, bundle: world.chain.last().head, hash, grant, browser: this.publicKey }));
    const signature = await globalThis.crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, this.#privateKey, prepared.message.slice());
    return ok(world.crypto.finishChannelProof({ body: prepared.body, browser: this.publicKey, signature: new Uint8Array(signature) })).proof;
  }
}

/**
 * A browser's end of one channel through the relay, as the web companion opens one (client protocol, rules 968 and 979): the handshake, a
 * channel proof its session key signs under its grant, then the client protocol as fragments, its `hello` carrying the grant.
 */
export class Browser {
  readonly inner: Frame[] = [];
  readonly number: number;
  readonly #relay: FakeRelay;
  readonly #channel: HomeChannel;
  readonly #reader = new FragmentReader();
  readonly #stop: () => void;

  private constructor(relay: FakeRelay, number: number, channel: HomeChannel) {
    this.#relay = relay;
    this.number = number;
    this.#channel = channel;
    this.#stop = relay.onChannel((on, payload) => {
      if (on === number) {
        const taken = this.#reader.take(ok(this.#channel.open(payload)).plaintext);
        if (taken.ok && taken.frame !== undefined) {
          this.inner.push(JSON.parse(taken.frame) as Frame);
        }
      }
    });
  }

  /**
   * Opens a channel marked a companion's to the runtime the relay's ticket vouches for, and sends its proof: `key`'s under `grant`, or with
   * `names` as the proof's grant id when a test wants another id named. `from` `box` marks it the person's own Chrome's instead, and `token`
   * is the grant id its edge token named, which a relay of 1.12 passes on (the home spec, rule 70).
   */
  static async open(
    world: World,
    relay: FakeRelay,
    key: SessionKey,
    names: Uint8Array,
    options: { readonly from?: "companion" | "box"; readonly token?: Uint8Array } = {},
  ): Promise<Browser> {
    const ticket = relay.ticket;
    if (ticket === undefined) {
      throw new Error("no ticket yet");
    }
    const verified = ok(world.chain.verifyHomeTicket({ ticket, now: Date.now(), last: null }));
    const started = ok(world.crypto.initiateHomeChannel({ account: world.account, ticket: verified.id, key: verified.key }));
    const number = relay.channelNumber();
    const answered = new Promise<Uint8Array>((resolve) => {
      const stop = relay.onChannel((channel, payload) => {
        if (channel === number) {
          stop();
          resolve(payload);
        }
      });
    });
    const token = options.token === undefined ? {} : { grant: encodeBase64url(options.token) };
    relay.send({ type: "channel_open", channel: number, from: options.from ?? "companion", ...token });
    relay.sendData(1, number, started.message);
    const finished = ok(started.initiator.finish(await answered));
    const browser = new Browser(relay, number, finished.channel);
    relay.sendData(1, number, ok(finished.channel.seal(await key.channelProof(world, names, finished.hash))).message);
    return browser;
  }

  /** Sends an inner frame of the client protocol, or any text as one. */
  say(frame: Frame | string): void {
    for (const plaintext of cutFrame(typeof frame === "string" ? frame : JSON.stringify({ v: 1, ...frame }))) {
      this.#relay.sendData(1, this.number, ok(this.#channel.seal(plaintext)).message);
    }
  }

  /** The browser's inner hello, carrying `grant` when given (client protocol, rule 979). */
  hello(grant?: Uint8Array): void {
    this.say({ type: "hello", minor: PROTOCOL_MINOR, afterSeq: 0, client: "test-web/1.0", ...(grant === undefined ? {} : { grant: encodeBase64url(grant) }) });
  }

  async next(type: string, ms = 15_000): Promise<Frame> {
    await until(() => this.inner.some((frame) => frame.type === type), ms, `the inner ${type}`);
    return this.inner.find((frame) => frame.type === type) as Frame;
  }

  /** The reason the runtime ended this channel with, once it did (the home spec, rule 16). */
  async ended(ms = 15_000): Promise<string> {
    const closing = () => this.#relay.of("channel_close").find((frame) => frame.channel === this.number);
    await until(() => closing() !== undefined, ms, `channel ${this.number} ended`);
    return String(closing()?.reason);
  }

  close(): void {
    this.#stop();
    this.#relay.send({ type: "channel_close", channel: this.number, reason: "client_gone" });
  }
}

/** The home's bundle running for `world`, with its keeper, the stand-in edge, and the test's relay on it. */
export interface Home {
  readonly world: World;
  readonly keeper: FakeKeeper;
  readonly relay: FakeRelay;
  readonly workerd: Running;
  /** The agent's notice (the home spec, rule 47). */
  notice(notice: "start" | "sleep" | "wake" | "update", secret?: Uint8Array): Promise<Response>;
  /** The lines the Worker logged, read as JSON. */
  logs(): readonly Record<string, unknown>[];
  stop(): Promise<void>;
}

/**
 * Builds the bundle once into `root`, for every start of a test file. A staging home is built as a real one is, its edge's address and all: `startHome` hands
 * its `edge` service to the test's relay, so nothing goes to that address.
 */
export function buildOnce(root: string, environment: "local" | "staging" = "local"): { readonly bundle: string; readonly config: string } {
  const bundle = join(root, "bundle");
  const built = environment === "local" ? buildHome(bundle, "local", "http://127.0.0.1:1") : buildHome(bundle, environment);
  return { bundle, config: built.config };
}

/** Starts the home, its keeper and its relay, and tells it to start; `idleTailMs` shortens its idle tail, as a local home may. */
export async function startHome(
  root: string,
  built: { readonly bundle: string; readonly config: string },
  idleTailMs = 2000,
  settings: Readonly<Record<string, string>> = {},
  options: { readonly inCloud?: boolean; readonly minor?: number; readonly world?: World } = {},
): Promise<Home> {
  // A world given is another home's of the same person: its chain as it stands says whether the Sylo is in the cloud.
  const world = options.world ?? new World({ inCloud: options.inCloud === true });
  const place = mkdtempSync(join(root, "home-"));
  for (const folder of ["do", "blobs", "bridge"]) {
    mkdirSync(join(place, folder));
  }
  let config = withRelay(readFileSync(built.config, "utf8"), "pipe-relay.js", DATE);
  const extra = Object.entries({ IDLE_TAIL_MS: String(idleTailMs), ...settings })
    .map(([name, value]) => `(name = "${name}", text = "${value}"),\n    `)
    .join("");
  config = config.replace('(name = "HOME_VERSION",', `${extra}(name = "HOME_VERSION",`);
  const configPath = join(built.bundle, `config-${basename(place)}.capnp`);
  writeFileSync(configPath, config);
  writeFileSync(join(built.bundle, "pipe-relay.js"), readFileSync(new URL("fixtures/pipe-relay.js", import.meta.url)));
  const keeper = new FakeKeeper(world);
  // A unix socket's path must be short (104 bytes on macOS): the keeper's sits in a folder of its own near the top of the temporary folder.
  const sockets = mkdtempSync(join(tmpdir(), "sk-"));
  const keeperAt = await keeper.listen(join(sockets, "k.sock"));
  const args = homeArgs({ config: configPath, objects: join(place, "do"), blobs: join(place, "blobs"), keeper: keeperAt, port: 0, controlFd: 3 });
  const workerd = await startWorkerd(workerdBinary().path, [...args.slice(0, -1), "--socket-addr=relay=127.0.0.1:0", ...args.slice(-1)], ["http", "relay"]);
  keeper.port = workerd.port;
  const relay = await FakeRelay.connect(world, Number(workerd.ports.relay));
  relay.minor = options.minor ?? 3;
  const notice = (what: string, secret: Uint8Array = keeper.agent) =>
    fetch(`http://127.0.0.1:${workerd.port}/notice`, {
      method: "POST",
      headers: { "Sylo-Agent": encodeBase64url(secret) },
      body: JSON.stringify({ account: world.accountText, notice: what }),
    });
  const home: Home = {
    world,
    keeper,
    relay,
    workerd,
    notice,
    logs: () =>
      workerd
        .stdout()
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    stop: async () => {
      relay.close();
      await workerd.stop();
      keeper.close();
      rmSync(place, { recursive: true, force: true });
      rmSync(sockets, { recursive: true, force: true });
    },
  };
  try {
    const started = await notice("start");
    if (started.status !== 200) {
      throw new Error(`the runtime didn't start: ${started.status} ${await started.text()} ${workerd.stderr()}`);
    }
    // A Sylo still in the cloud opens no tunnel: the keeper signs it no ticket.
    if (options.inCloud !== true) {
      await relay.next("home_hello");
    }
  } catch (error) {
    // Nothing else ends a home that didn't start: its process would outlive the test and, on Windows, keep its folder from being removed.
    await home.stop();
    throw error;
  }
  return home;
}

/** A folder for one test file's homes, removed at its end. */
export function testRoot(): string {
  return mkdtempSync(join(tmpdir(), "sylo home runtime-"));
}

export type { Activation };
