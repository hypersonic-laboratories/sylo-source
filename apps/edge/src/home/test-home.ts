// A person whose Sylo lives on their computer, for the relay's tests: their dev device takes the Sylo in with a home head, its keeper signs
// tickets and tunnel proofs with the background key as the desktop app's would, and a fake runtime opens the tunnel through the edge Worker's
// own route, reading every relay frame through the tunnel's codec.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { Activation, DevDevice, Result, TapeMap } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { vi } from "vitest";
import worker, { type EdgeEnv } from "../main.ts";
import { syloStub } from "../sylo.ts";
import type { SyloEnv } from "../sylo-env.ts";
import { TestPerson } from "../test-backend.ts";
import {
  type CheckedDataMessage,
  checkDataMessage,
  checkRelayFrame,
  encodeRelayFrame,
  HOME_SPEC_MINOR,
  type ToHomeFrame,
  type ToRelayFrame,
} from "./frames.ts";

const WAIT_MS = 5000;
const MINUTE = 60_000;

function ok<T>(result: Result<T>): T {
  if (!result.ok) {
    throw new Error(`refused: ${result.code}`);
  }
  return result;
}

/** A person whose last head names their first device as the home, and the runtime's activation that device's tickets vouch for. */
export class HomePerson extends TestPerson {
  readonly runtime: Activation;
  /** A second device of the account, joined before the Sylo moved in: listed by every head, never the home. */
  readonly other: DevDevice;

  /** `inCloud`: the Sylo starts in the cloud, and moves in only once `homeOn` adds the head. `scopes`: the genesis's, `peers` among them for the route. */
  constructor(options: { readonly inCloud?: boolean; readonly scopes?: readonly string[] } = {}) {
    super(options.scopes);
    this.runtime = this.crypto.createActivation();
    this.other = this.join();
    if (options.inCloud !== true) {
      this.homeOn(this.device);
    }
  }

  /** The home device's id. */
  get homeId(): Uint8Array {
    return this.device.info().id;
  }

  /** The next head, naming `device` as the home or, with null, none: the Sylo moves to that computer or back to the cloud (crypto objects rule 266). */
  homeOn(device: DevDevice | null): Uint8Array {
    const last = this.chain.last();
    const current = this.chain.home();
    const change = device === null ? { from: current } : { to: device.info().id };
    const statement = ok(
      this.device.sign("home", { account: this.account, prev: last.head, seq: last.seq + 1, ...change, at: Date.now() - 1000 }, "passcode"),
    ).signed;
    const head = ok(this.device.signHomeHead({ chain: this.chain, statement, home: device === null ? null : device.info().id, at: Date.now() - 1000 })).head;
    ok(this.chain.extend(head));
    this.heads.push(head);
    return head;
  }

  /** A home ticket for the runtime's activation, signed by `by`'s background key (crypto objects rule 268). */
  ticket(options: { readonly at?: number; readonly exp?: number; readonly by?: DevDevice; readonly activation?: Activation } = {}): Uint8Array {
    const at = options.at ?? Date.now() - 1000;
    const by = options.by ?? this.device;
    const activation = options.activation ?? this.runtime;
    const members = {
      account: this.account,
      bundle: this.chain.last().head,
      device: by.info().id,
      activation: activation.keyObject,
      key: activation.channelKey(),
      at,
      exp: options.exp ?? at + 12 * 60 * MINUTE,
    };
    return ok(by.sign("home-ticket", members, "background")).signed;
  }

  ticketId(ticket: Uint8Array): Uint8Array {
    return ok(this.crypto.decodeObject("home-ticket", ticket)).id;
  }

  /** A tunnel proof over the relay's `challenge` for `ticket` (crypto objects rule 270). */
  proof(challenge: string, ticket: Uint8Array, options: { readonly at?: number; readonly by?: DevDevice } = {}): Uint8Array {
    const members = {
      account: this.account,
      bundle: this.chain.last().head,
      challenge: decodeBase64url(challenge) ?? new Uint8Array(),
      ticket: this.ticketId(ticket),
      at: options.at ?? Date.now(),
    };
    return ok((options.by ?? this.device).sign("tunnel-proof", members, "background")).signed;
  }

  /** The id of `activation` (the runtime's by default), as a one-turn intent's `aud` names it. */
  activationId(activation: Activation = this.runtime): Uint8Array {
    return ok(this.crypto.decodeObject("activation-key", activation.keyObject)).id;
  }

  /**
   * A one-turn intent for `activation` (crypto objects rule 277), as a device signs one beside a message the computer couldn't take: from
   * `nbf` (a second ago by default) for six hours, or to `exp`.
   */
  oneTurn(activation: Activation = this.runtime, options: { readonly nbf?: number; readonly exp?: number } = {}): Uint8Array {
    const nbf = options.nbf ?? Date.now() - 1000;
    const members: TapeMap = {
      kind: "session",
      account: this.account,
      bundle: this.chain.last().head,
      scopes: [{ scope: "conversation", epoch: 1 }],
      nbf,
      exp: options.exp ?? nbf + 6 * 60 * MINUTE,
      reads: 100,
      aud: this.activationId(activation),
      ext: { "!one-turn": true },
    };
    return ok(this.device.sign("intent", members, "background")).signed;
  }

  /** A package's manifest signed by the home device's background key (crypto objects rule 283). */
  manifest(pkg: Uint8Array, seq: number, purpose: "backup" | "move" = "backup"): Uint8Array {
    const members = {
      account: this.account,
      bundle: this.chain.last().head,
      package: pkg,
      purpose,
      ...(purpose === "move" ? { move: new Uint8Array(32).fill(3) } : {}),
      seq,
      storage: 1,
      parts: [{ i: 0, size: 10, hash: new Uint8Array(32).fill(4) }],
      at: Date.now(),
    };
    return ok(this.device.sign("home-manifest", members, "background")).signed;
  }
}

/**
 * The person's Sylo starts as a relay: its storage holds their chain, home head included, as one the backend passed on would. `via` names the
 * Sylos' namespace, the tests' own by default (a relay that places calls is `CallsSylo`'s, ../call-testing.ts).
 */
export async function seedRelay(person: TestPerson, via: SyloEnv = env as unknown as SyloEnv): Promise<void> {
  await runInDurableObject(syloStub(via, person.name), async (_instance, state) => {
    state.storage.sql.exec("CREATE TABLE IF NOT EXISTS chain_heads (seq INTEGER PRIMARY KEY, head BLOB NOT NULL)");
    for (const [seq, head] of person.heads.entries()) {
      state.storage.sql.exec("INSERT OR REPLACE INTO chain_heads (seq, head) VALUES (?, ?)", seq, head.slice().buffer);
    }
    await state.storage.sync();
    state.abort("seeded");
  }).catch(() => undefined);
}

/** A runtime's end of the tunnel: every relay frame read through the tunnel's codec, every data message kept apart. */
export class Runtime {
  readonly #socket: WebSocket;
  #reading: Promise<void> = Promise.resolve();
  readonly frames: ToHomeFrame[] = [];
  readonly data: Extract<CheckedDataMessage, { ok: true }>[] = [];
  readonly closed: Promise<CloseEvent>;
  readonly subprotocol: string | null;
  /** While set, every channel message is sent straight back on its channel, as a runtime answering at once would. */
  echo: boolean = false;

  constructor(socket: WebSocket, subprotocol: string | null) {
    this.#socket = socket;
    this.subprotocol = subprotocol;
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        const checked = checkRelayFrame("to_home", HOME_SPEC_MINOR, event.data);
        if (!checked.ok) {
          throw new Error(`the runtime refused a relay frame: ${checked.code}`);
        }
        this.frames.push(checked.frame);
        return;
      }
      // A test's own WebSocket reads binary messages as blobs: read in order, each before the next.
      const bytes = event.data instanceof Blob ? event.data.arrayBuffer() : Promise.resolve(event.data as ArrayBuffer);
      this.#reading = this.#reading.then(async () => {
        const checked = checkDataMessage(new Uint8Array(await bytes));
        if (!checked.ok) {
          throw new Error(`the runtime refused a data message: ${checked.code}`);
        }
        if (this.echo && checked.kind === 1) {
          this.#socket.send(new Uint8Array(await bytes));
          return;
        }
        this.data.push({ ...checked, payload: checked.payload.slice() });
      });
    });
    this.closed = new Promise((resolve) => socket.addEventListener("close", resolve, { once: true }));
    socket.accept();
  }

  send(frame: ToRelayFrame): void {
    this.#socket.send(encodeRelayFrame("to_relay", frame));
  }

  sendText(text: string): void {
    this.#socket.send(text);
  }

  sendBytes(bytes: Uint8Array): void {
    this.#socket.send(bytes);
  }

  close(code = 1000): void {
    this.#socket.close(code);
  }

  /** The first frame of `type` not taken before, waiting for it. */
  async next<Type extends ToHomeFrame["type"]>(type: Type, timeout = WAIT_MS): Promise<Extract<ToHomeFrame, { type: Type }>> {
    return vi.waitFor(
      () => {
        const index = this.frames.findIndex((frame) => frame.type === type);
        if (index < 0) {
          throw new Error(`no ${type} yet`);
        }
        return this.frames.splice(index, 1)[0] as Extract<ToHomeFrame, { type: Type }>;
      },
      { timeout },
    );
  }

  /** The first data message not taken before, waiting for it. */
  async nextData(): Promise<Extract<CheckedDataMessage, { ok: true }>> {
    return vi.waitFor(
      () => {
        const first = this.data.shift();
        if (first === undefined) {
          throw new Error("no data message yet");
        }
        return first;
      },
      { timeout: WAIT_MS },
    );
  }

  /** The tunnel's close, with its code. */
  async closedWith(): Promise<number> {
    return (await this.closed).code;
  }

  /** Answers the relay's hello with a ticket and a proof over its challenge, as the agent's keeper signs them. */
  async hello(
    person: HomePerson,
    options: { readonly ticket?: Uint8Array; readonly state?: "starting" | "ready"; readonly minor?: number } = {},
  ): Promise<Uint8Array> {
    const { challenge } = await this.next("relay_hello");
    const ticket = options.ticket ?? person.ticket();
    this.send({
      type: "home_hello",
      minor: options.minor ?? 1,
      proof: encodeBase64url(person.proof(challenge, ticket)),
      ticket: encodeBase64url(ticket),
      runtime: "1.0.0",
      storage: 1,
      state: options.state ?? "ready",
    });
    return ticket;
  }
}

/** Opens a tunnel for `person`'s account through the edge Worker's route, as the runtime does (the home spec, rule 1). */
export async function openTunnel(person: TestPerson, via: EdgeEnv = env as unknown as EdgeEnv): Promise<Runtime> {
  const request = new Request(`https://edge.example.com/home/${encodeBase64url(person.account)}`, {
    headers: { upgrade: "websocket", "sec-websocket-protocol": "sylo.home" },
  });
  const response = await worker.fetch(request, via);
  if (response.webSocket === null) {
    throw new Error(`no tunnel: ${response.status} ${await response.text()}`);
  }
  return new Runtime(response.webSocket, response.headers.get("sec-websocket-protocol"));
}

/** A tunnel accepted: the hello answered and `relay_welcome` read. */
export async function acceptedTunnel(
  person: HomePerson,
  state: "starting" | "ready" = "ready",
): Promise<{ readonly runtime: Runtime; readonly welcome: Extract<ToHomeFrame, { type: "relay_welcome" }> }> {
  const runtime = await openTunnel(person);
  await runtime.hello(person, { state });
  return { runtime, welcome: await runtime.next("relay_welcome") };
}
