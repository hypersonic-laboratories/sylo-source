// A person's computer that their Sylo lives on, scripted for the run with a home account (./chats-home.ts). It is a full device of the account, approved from
// the phone as a second phone is (./chats-phone.ts), whose presence key signs the move to it (crypto objects spec, rules 265 to 267) and whose background key signs
// the runtime's ticket and each tunnel's proof (rules 268 to 271), as the desktop app's keeper signs them. "On" is a tunnel open to the person's relay (the home
// spec, rule 1) with no runtime behind it: it answers the hello and pings, and takes no channel. "Off" is no tunnel at all, as when the computer sleeps. Nothing
// of it is kept in a file: the run brings the Sylo back to the cloud before it ends, and a lock-out from the phone removes the computer as it removes every
// other device (rule 336).
import type { Activation, TapeMap } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type ChatPhone, given, stored } from "./chats-phone.ts";
import { PeopleError } from "./people.ts";

/** The tunnel's subprotocol and route (the home spec, rule 1). */
const HOME_SUBPROTOCOL = "sylo.home";
const HOME_PATH = "/home/";
/**
 * The home spec's minor this computer speaks. Minor 1 carries the hello, the welcome and pings as every later one does, and none of the frames a later minor adds
 * (the mailbox's aside, calls, the route between two people's Sylos), which a runtime with nothing behind it couldn't answer.
 */
const TUNNEL_MINOR = 1;
/** A ticket lasts 12 hours (rule 268), and a runtime pings well inside the relay's 75 s of quiet. */
const TICKET_MS = 12 * 3_600_000;
const PING_MS = 25_000;
const HELLO_MS = 10_000;
/** A statement and a head are dated a second back, so a clock a little behind the backend's takes them for ones of now. */
const EARLIER_MS = 1000;

/** What the relay said at the tunnel's start: its welcome, or the refusal it closed the tunnel with. */
export type TunnelAnswer = { readonly ok: true; readonly state: string; readonly mailbox: number } | { readonly ok: false; readonly code: string };

/** A frame of the relay's, as far as this computer reads one. */
interface RelayFrame {
  readonly type?: string;
  readonly challenge?: string;
  readonly state?: string;
  readonly mailbox?: number;
  readonly code?: string;
  readonly channel?: number;
}

/** A relay frame as far as this computer reads one; undefined for a data message or text that isn't JSON, which it skips. */
function frameOf(data: unknown): RelayFrame | undefined {
  if (typeof data !== "string") {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(data);
    return typeof parsed === "object" && parsed !== null ? (parsed as RelayFrame) : undefined;
  } catch {
    return undefined;
  }
}

/** What a relay frame says of the tunnel's start: its welcome, its refusal, or nothing yet. */
function answerOf(frame: RelayFrame): TunnelAnswer | undefined {
  if (frame.type === "relay_welcome") {
    return { ok: true, state: frame.state ?? "", mailbox: frame.mailbox ?? 0 };
  }
  return frame.type === "relay_error" ? { ok: false, code: frame.code ?? "relay_error" } : undefined;
}

/** The tunnel's end on the computer: open until `close`, or until the relay closes it. */
export class Tunnel {
  readonly #socket: WebSocket;
  readonly #ping: ReturnType<typeof setInterval>;
  /** The relay's frames by type, after the welcome. */
  readonly heard = new Map<string, number>();
  closedWith: number | undefined;

  constructor(socket: WebSocket) {
    this.#socket = socket;
    this.#ping = setInterval(() => this.#send({ type: "ping", at: Date.now() }), PING_MS);
    socket.addEventListener("close", (event) => {
      this.closedWith = event.code;
      clearInterval(this.#ping);
    });
    socket.addEventListener("message", (event) => {
      const frame = frameOf(event.data);
      const type = frame?.type ?? "data";
      this.heard.set(type, (this.heard.get(type) ?? 0) + 1);
      // A device's channel: the computer has no runtime to take it, and says so as a runtime that refuses one does.
      if (frame?.type === "channel_open" && frame.channel !== undefined) {
        this.#send({ type: "channel_close", channel: frame.channel, reason: "refused" });
      }
    });
  }

  get open(): boolean {
    return this.#socket.readyState === WebSocket.OPEN;
  }

  #send(frame: Record<string, unknown>): void {
    if (this.open) {
      this.#socket.send(JSON.stringify({ v: 1, ...frame }));
    }
  }

  /** The computer goes off: the tunnel closes as a runtime's does when it stops (1000). */
  close(): void {
    clearInterval(this.#ping);
    if (this.open) {
      this.#socket.close(1000);
    }
  }
}

/** The person's computer: a device of their account, its own chain kept up with the phone's. */
export class HomeComputer {
  readonly #phone: ChatPhone;
  readonly #computer: ChatPhone;
  readonly #activation: Activation;

  private constructor(phone: ChatPhone, computer: ChatPhone) {
    this.#phone = phone;
    this.#computer = computer;
    this.#activation = phone.crypto.createActivation();
  }

  /** A computer approved on `phone` with its biometric key, as a second phone is: listed by the next head, holding the account's root key. */
  static async paired(phone: ChatPhone): Promise<HomeComputer> {
    return new HomeComputer(phone, await phone.pairs("biometric"));
  }

  /** The computer's device id. */
  id(): Uint8Array {
    return this.#computer.id();
  }

  /** Takes in every head the phone has and the computer lacks. */
  #caughtUp(): void {
    this.#computer.caughtUpWith(this.#phone);
  }

  /**
   * The move to this computer, committed: the home statement its presence key signs (rule 266), and the head that names it the home (rule 265), signed on it with
   * the account's identity key and posted. The package a real move hands over first (the client protocol, rules 958 to 960) is left out: a head that names a home
   * with no package taken leaves the cloud's storage whole for the relay, and the chats' tables are kept over the move either way.
   */
  async movesIn(): Promise<Uint8Array> {
    this.#caughtUp();
    const { device, keys } = this.#computer;
    const at = this.#computer.now() - EARLIER_MS;
    const last = device.chain.last();
    const members: TapeMap = { account: device.account(), prev: last.head, seq: last.seq + 1, to: this.id(), at };
    const statement = given(keys.signed("home", members, "biometric"), "the computer's home statement").signed;
    const { head } = given(keys.device.signHomeHead({ chain: device.chain, statement, home: this.id(), at }), "the head that names the computer the home");
    stored(await this.#phone.backend.postHead(head), "the head that moves the Sylo to the computer");
    given(this.#phone.device.takeHead(head), "the home head, on the phone");
    given(device.takeHead(head), "the home head, on the computer");
    return head;
  }

  /** The ticket for this computer's runtime (rule 268): its activation and channel key, signed with the background key under the newest head. */
  #ticket(): Uint8Array {
    this.#caughtUp();
    const { device, keys } = this.#computer;
    const at = Date.now() - EARLIER_MS;
    const members: TapeMap = {
      account: device.account(),
      bundle: device.chain.last().head,
      device: this.id(),
      activation: this.#activation.keyObject,
      key: this.#activation.channelKey(),
      at,
      exp: at + TICKET_MS,
    };
    return given(keys.signed("home-ticket", members, "background"), "the runtime's ticket").signed;
  }

  /** A tunnel proof over the relay's challenge, for `ticket` (rule 270). */
  #proof(challenge: string, ticket: Uint8Array): Uint8Array {
    const { device, keys, crypto } = this.#computer;
    const id = given(crypto.decodeObject("home-ticket", ticket), "the runtime's ticket").id;
    const members: TapeMap = {
      account: device.account(),
      bundle: device.chain.last().head,
      challenge: decodeBase64url(challenge) ?? new Uint8Array(),
      ticket: id,
      at: Date.now(),
    };
    return given(keys.signed("tunnel-proof", members, "background"), "a tunnel proof").signed;
  }

  /** The runtime's hello to the relay's challenge (the home spec, rule 5): the ticket and a proof over the challenge, as the keeper signs them. */
  #hello(challenge: string, ticket: Uint8Array): string {
    const hello = {
      ...{ v: 1, type: "home_hello", minor: TUNNEL_MINOR },
      ...{ proof: encodeBase64url(this.#proof(challenge, ticket)), ticket: encodeBase64url(ticket) },
      ...{ runtime: "1.0.0", storage: 1, state: "ready" },
    };
    return JSON.stringify(hello);
  }

  /**
   * The computer comes on: a tunnel to its relay through the edge's route, the relay's hello answered with the ticket and a proof over its challenge. What the
   * relay said, and the tunnel where it was welcomed (the computer is reached); a refusal (`not_home` where the object isn't a relay yet) leaves it closed.
   */
  async on(edge: string): Promise<{ readonly tunnel?: Tunnel; readonly answer: TunnelAnswer }> {
    const url = new URL(`${HOME_PATH}${this.#computer.device.accountId()}`, edge);
    url.protocol = url.protocol === "https:" || url.protocol === "wss:" ? "wss:" : "ws:";
    const socket = new WebSocket(url.href, [HOME_SUBPROTOCOL]);
    const ticket = this.#ticket();
    const answer = await new Promise<TunnelAnswer>((resolve) => {
      const timer = setTimeout(() => resolve({ ok: false, code: "no_welcome" }), HELLO_MS);
      const done = (said: TunnelAnswer): void => {
        clearTimeout(timer);
        resolve(said);
      };
      socket.addEventListener("error", () => done({ ok: false, code: "no_tunnel" }), { once: true });
      socket.addEventListener("close", (event) => done({ ok: false, code: `closed_${event.code}` }), { once: true });
      socket.addEventListener("message", (event) => {
        const frame = frameOf(event.data) ?? {};
        if (frame.type === "relay_hello" && frame.challenge !== undefined) {
          socket.send(this.#hello(frame.challenge, ticket));
          return;
        }
        const said = answerOf(frame);
        if (said !== undefined) {
          done(said);
        }
      });
    });
    if (!answer.ok) {
      // Still connecting when no welcome came, or open with a refusal on its way: closed either way, and no ping was ever started for it.
      if (socket.readyState === WebSocket.CONNECTING || socket.readyState === WebSocket.OPEN) {
        socket.close();
      }
      return { answer };
    }
    return { tunnel: new Tunnel(socket), answer };
  }
}

/**
 * The Sylo back to the cloud from the phone (rules 266 and 267): a statement with `from` its presence key signs, which any full device the last head lists may
 * sign, a home that is off or lost among them, and the head that names no home. For a run that left the Sylo on a computer whose keys went with it.
 */
export async function movesBack(phone: ChatPhone): Promise<void> {
  const { device, keys } = phone;
  const home = device.chain.home();
  if (home === null) {
    throw new PeopleError("the Sylo is in the cloud already");
  }
  const at = phone.now() - EARLIER_MS;
  const last = device.chain.last();
  const members: TapeMap = { account: device.account(), prev: last.head, seq: last.seq + 1, from: home, at };
  const statement = given(keys.signed("home", members, "biometric"), "the phone's statement that brings the Sylo back").signed;
  const { head } = given(keys.device.signHomeHead({ chain: device.chain, statement, home: null, at }), "the head that names no home");
  stored(await phone.backend.postHead(head), "the head that brings the Sylo back to the cloud");
  given(device.takeHead(head), "that head, on the phone");
}
