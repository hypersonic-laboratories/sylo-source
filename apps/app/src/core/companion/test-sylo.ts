// For tests only: your Sylo's side of a browser's companion connections, speaking client protocol 1.20 (rules 250 to 255), over sockets that
// never touch the network. It checks each proof with the real crypto core against the account's chain and its cancel records, as your Sylo
// does, then welcomes the browser again; it refuses what only a full device sends, and ends a grant's connections when told to.
import type { BundleChain } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { type ClientFrame, COMPANION_MINOR, type CompanionEndReason, type ServerFrame } from "@sylo/protocol/client/frames";
import type { SocketLike } from "../chat/connection.ts";

/** Frames only a full device sends (rule 253). */
export const DEVICE_ONLY: ReadonlySet<string> = new Set(["session", "approve", "routine_intent", "connect_account", "disconnect_account", "autonomy_set"]);

/** What your Sylo holds to check a proof: the account's chain as it pinned it, and its activation. */
export interface SyloSide {
  readonly syloChain: Pick<BundleChain, "verifyCompanion">;
  readonly activation: { readonly id: Uint8Array; readonly keyObject: Uint8Array };
}

export class FakeSylo {
  readonly sockets: FakeSocket[] = [];
  readonly received: ClientFrame[][] = [];
  /** The cancel records your Sylo keeps (crypto objects spec, rule 98): a grant named here is refused `cancelled`. */
  readonly cancelled: { readonly intent: Uint8Array }[] = [];
  /** Codes to refuse the next proofs with before any check, as when the key-release Worker can't be reached. */
  readonly refuseNext: string[] = [];
  #seq = 0;
  readonly #side: SyloSide;
  readonly #now: () => number;

  constructor(side: SyloSide, now: () => number) {
    this.#side = side;
    this.#now = now;
  }

  readonly socket = (_url: string, _protocols: string[]): SocketLike => {
    const socket = new FakeSocket(this);
    this.sockets.push(socket);
    this.received.push(socket.sent);
    later(() => socket.open());
    return socket;
  };

  /** Ends every open connection, as your Sylo does when the grant ends (rule 255). */
  endAll(reason: CompanionEndReason): void {
    for (const socket of this.sockets.filter((each) => each.isOpen)) {
      socket.isOpen = false;
      socket.reply({ type: "companion_end", reason });
      socket.end(1008);
    }
  }

  take(socket: FakeSocket, frame: ClientFrame): void {
    if (frame.type === "ping") {
      socket.reply({ type: "pong" });
    } else if (frame.type === "hello") {
      if (frame.minor < COMPANION_MINOR) {
        socket.reply({ type: "error", code: "invalid_frame", version: "1.20" });
        socket.end(1002);
        return;
      }
      socket.challenge = crypto.getRandomValues(new Uint8Array(32));
      socket.reply({
        type: "welcome",
        minor: COMPANION_MINOR,
        serverMinor: COMPANION_MINOR,
        activationKey: this.#activationKey,
        challenge: encodeBase64url(socket.challenge),
      });
    } else if (frame.type === "companion") {
      this.#prove(socket, frame);
    } else if (!socket.isOpen) {
      socket.reply({ type: "error", code: "hello_required", version: "1.20" });
      socket.end(1002);
    } else if (DEVICE_ONLY.has(frame.type)) {
      socket.reply({ type: "error", code: "device_required", version: "1.20" });
    } else if (frame.type === "send") {
      this.#seq += 1;
      socket.reply(
        { type: "ack", clientMessageId: frame.clientMessageId, seq: this.#seq, at: this.#now() },
        { type: "message", seq: this.#seq, at: this.#now(), from: "person", text: frame.text, clientMessageId: frame.clientMessageId },
      );
    }
  }

  #prove(socket: FakeSocket, frame: Extract<ClientFrame, { readonly type: "companion" }>): void {
    const refusal = this.refuseNext.shift();
    const verified =
      refusal === undefined
        ? this.#side.syloChain.verifyCompanion({
            intent: decodeBase64url(frame.grant) ?? new Uint8Array(),
            now: this.#now(),
            cancelled: this.cancelled,
            proof: decodeBase64url(frame.proof) ?? new Uint8Array(),
            activation: this.#side.activation.id,
            challenge: socket.challenge ?? new Uint8Array(),
          })
        : { ok: false as const, code: refusal };
    if (!verified.ok) {
      socket.reply({ type: "companion_refused", code: verified.code });
      socket.end(1008);
      return;
    }
    socket.isOpen = true;
    const minor = COMPANION_MINOR;
    socket.reply(
      { type: "welcome", minor, latestSeq: this.#seq, serverMinor: minor, activationKey: this.#activationKey },
      { type: "presence", state: "idle", since: this.#now() },
    );
  }

  get #activationKey(): string {
    return encodeBase64url(this.#side.activation.keyObject);
  }
}

/** A WebSocket whose other end is the fake Sylo; frames go each way after a tick, as on a real socket. */
export class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  readonly sent: ClientFrame[] = [];
  challenge: Uint8Array | undefined;
  isOpen: boolean = false;
  readonly #sylo: FakeSylo;

  constructor(sylo: FakeSylo) {
    this.#sylo = sylo;
  }

  open(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`the browser wrote a frame your Sylo would refuse: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
    later(() => this.#sylo.take(this, decoded.frame));
  }

  reply(...frames: ServerFrame[]): void {
    for (const frame of frames) {
      later(() => this.readyState === 1 && this.onmessage?.({ data: encodeServerFrame(frame) }));
    }
  }

  end(code: number): void {
    later(() => {
      if (this.readyState === 1) {
        this.readyState = 3;
        this.onclose?.({ code });
      }
    });
  }

  close(): void {
    this.readyState = 3;
  }
}

function later(act: () => void): void {
  setTimeout(act, 0);
}
