// Your Sylo's vault connections (client protocol, rules 1077 and 1078): the connections of a web device's key page, which hold the `vault` scope
// alone. They are tagged `VAULT_TAG` and never `CLIENT_TAG`, so no fan-out of the object's (a message, a run, presence, a payment) reaches them;
// the only code that sends them anything is here, and in the two places that name them: a sign-in request opening, and the level of autonomy
// changing, each only while a connection is unlocked. The decisions are `./web-vault-connection.ts`'s; this file is the object's side of them:
// frames in, frames out, the state kept in each connection's attachment, the spent statements in the object's storage, the clock.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR, type Cap, settleCaps, speaks } from "@sylo/protocol/client/caps";
import { encodeServerFrame, errorFrame, receiveClientFrame, VAULT_LOCK_TYPES } from "@sylo/protocol/client/codec";
import {
  type ClientFrame,
  closeCodes,
  type HelloFrame,
  PONG_WIRE,
  type ServerFrame,
  type SigninAnswerFrame,
  type SigninDeclineFrame,
  type SigninHoldFrame,
  type VaultLockFrame,
  type VaultProofFrame,
  type VaultUnlockFrame,
} from "@sylo/protocol/client/frames";
import type { Log } from "./log.ts";
import { capsAnsweredOf, minorOf, phaseOf, setCaps, setVault, setVaultChallenged, speechOf, trySend, vaultOf } from "./sockets.ts";
import type { SyloKeys } from "./sylo-keys.ts";
import { type VaultConn, VaultMachine, type VaultPorts, type VaultStep } from "./web-vault-connection.ts";

const SPENT_PREFIX = "vault_spent:";

/** What the desk needs of the object it is in. */
export interface VaultDeskHost {
  /** The highest minor the server speaks. */
  readonly serverMinor: number;
  /** The vault connections the runtime holds. */
  readonly sockets: () => readonly WebSocket[];
  /** The keys of a sealed Sylo; none where nothing is sealed, and a vault connection is then refused. */
  readonly keys: () => SyloKeys | undefined;
  /** The heads of the account's chain from `from` on, as the backend serves them, for a proof naming a head not yet pinned. */
  readonly heads: () => (from: number) => Promise<readonly Uint8Array[]>;
  readonly kv: SyncKvStorage;
  /** Whether the object holds a retire for the device (crypto objects spec, rule 258). */
  readonly retired: (device: string) => boolean;
  readonly now: () => number;
  /** Asks for the object's alarm at `at`. */
  readonly wake: (at: number) => void;
  /** What an unlocking connection is sent after its `vault_state` (rule 1078): the level of autonomy, then every open sign-in request. */
  readonly opened: () => Promise<readonly ServerFrame[]>;
  /** Passes an answer that was accepted to the sign-in desk, as a full device's. */
  readonly answer: (socket: WebSocket, frame: SigninAnswerFrame | SigninDeclineFrame | SigninHoldFrame) => void;
  /**
   * A Locked frame the key page relays from its app tab, accepted from an unlocked connection: handed to the Locked desk with `proved`, the device this connection proved, which is
   * the only device a statement of a web passkey verifies for (crypto objects spec, rule 250). Nothing else of the frame is decided here.
   */
  readonly lock: (socket: WebSocket, frame: ClientFrame) => void;
  /** A connection stopped being unlocked (a lock, its statement's end, its device's end, or it dropped): requests it held back from the phones are weighed again (rule 1078). */
  readonly relocked: () => void;
  /** A connection came to be unlocked: a device that can answer a request is now in front of the person (rule 915). */
  readonly unlocked: () => void;
  readonly log: Log;
  readonly failed: (error: unknown) => void;
}

export class VaultDesk {
  readonly #host: VaultDeskHost;
  readonly #machine: VaultMachine;

  constructor(host: VaultDeskHost) {
    this.#host = host;
    this.#machine = new VaultMachine(this.#ports());
  }

  #ports(): VaultPorts {
    const host = this.#host;
    const unavailable = { ok: false, code: "unavailable" } as const;
    return {
      now: () => host.now(),
      chained: () => host.keys()?.hasChain === true,
      proof: async (proof, challenge) => {
        const verified = await host.keys()?.verifyVaultProof({ proof, challenge }, host.heads());
        // a server that holds no chain says so as rule 1077 does
        return verified === undefined || (!verified.ok && verified.code === "no_chain") ? unavailable : verified;
      },
      entry: (device) => host.keys()?.webEntry(device),
      retired: (device) => host.retired(device),
      unlock: (input) => host.keys()?.verifyVaultUnlock(input) ?? unavailable,
      spent: (device, id) => this.#spentIds(device).some(([spent]) => spent === id),
      spend: (device, id, keepUntil) => {
        const kept = this.#spentIds(device).filter(([spent]) => spent !== id);
        host.kv.put(SPENT_PREFIX + device, [...kept, [id, keepUntil]]);
      },
    };
  }

  /** The statements spent for a device, those still kept: each by its id and the time it is kept until. */
  #spentIds(device: string): [string, number][] {
    const kept: unknown = this.#host.kv.get(SPENT_PREFIX + device);
    const now = this.#host.now();
    return Array.isArray(kept)
      ? kept.flatMap((each: unknown): [string, number][] =>
          Array.isArray(each) && typeof each[0] === "string" && typeof each[1] === "number" && each[1] > now ? [[each[0], each[1]]] : [],
        )
      : [];
  }

  /** Whether any vault connection is unlocked now: a device in front of the person's sign-in requests (client protocol, rule 1078). */
  unlockedPresent(): boolean {
    return this.unlockedSockets().length > 0;
  }

  /** Whether a connection unlocked now speaks `minor` or more: a device that can answer a sign-in request (client protocol, rule 915). */
  holdsRequests(minor: number, cap?: Cap): boolean {
    return this.unlockedSockets().some((socket) => minorOf(socket) >= minor && (cap === undefined || speaks(speechOf(socket), cap)));
  }

  /** The connections unlocked now, before their statement's `until`, which a sign-in request and a change of autonomy are sent to. */
  unlockedSockets(): WebSocket[] {
    const now = this.#host.now();
    return this.#host.sockets().filter((socket) => {
      const unlock = vaultOf(socket)?.unlock;
      return socket.readyState === WebSocket.OPEN && phaseOf(socket) === "open" && unlock !== undefined && now < unlock.until;
    });
  }

  /** `frame` to every unlocked connection; `mine` marks it as the connection's own answer. */
  tell(frame: ServerFrame, mine?: WebSocket): void {
    for (const socket of this.unlockedSockets()) {
      trySend(socket, encodeServerFrame(socket === mine && frame.type === "signin" ? { ...frame, mine: true } : frame, speechOf(socket)));
    }
  }

  /** A vault connection closed: if it was unlocked, the requests it held back from the phones are weighed again (rule 1078). */
  closed(socket: WebSocket): void {
    if (vaultOf(socket)?.unlock !== undefined) {
      this.#host.relocked();
    }
  }

  /** A frame of a vault connection, read by the codec as the role `vault` takes it (rule 1077), and acted on. */
  async receive(socket: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const speech = speechOf(socket);
    const received = receiveClientFrame(phaseOf(socket), message, { role: "vault", minor: speech.minor, caps: speech.caps });
    if (!received.ok) {
      trySend(socket, encodeServerFrame(errorFrame(received, this.#host.serverMinor), speech));
      if (received.close) {
        socket.close(closeCodes.refused);
      }
      return;
    }
    const { frame } = received;
    switch (frame.type) {
      case "hello":
        this.#hello(socket, frame);
        return;
      case "vault_proof":
        await this.#proof(socket, frame);
        return;
      case "vault_unlock":
        await this.#unlock(socket, frame);
        return;
      case "vault_lock":
        this.#lock(socket, frame);
        return;
      case "signin_answer":
      case "signin_decline":
      case "signin_hold":
        this.#answer(socket, frame);
        return;
      case "ping":
        trySend(socket, PONG_WIRE);
        return;
      default:
        if (VAULT_LOCK_TYPES.includes(frame.type)) {
          this.#relay(socket, frame);
          return;
        }
        // The codec takes no other frame from this role; reaching here is a gap in it, and the frame is dropped.
        this.#host.log("vault.connection", { step: "unexpected", type: frame.type });
    }
  }

  /**
   * The hello (rule 1077): `welcome` with this activation's key and a challenge made for this connection, which its proof must sign, and nothing else.
   * A connection that does not ask for the capability `web_vault`, or a Sylo that keeps nothing sealed, is closed. Unproved after 30 seconds it closes.
   */
  #hello(socket: WebSocket, hello: HelloFrame): void {
    const keys = this.#host.keys();
    const minor = Math.min(hello.minor, this.#host.serverMinor);
    const settled = hello.caps !== undefined && minor >= CAPS_MINOR ? settleCaps(hello.caps) : undefined;
    if (keys === undefined || settled?.includes("web_vault") !== true) {
      const why = keys === undefined ? "unavailable" : "caps";
      this.#host.log("vault.connection", { step: "hello", result: why });
      socket.close(closeCodes.policy, why);
      return;
    }
    const challenge = encodeBase64url(crypto.getRandomValues(new Uint8Array(32)));
    const helloAt = this.#host.now();
    setCaps(socket, settled);
    setVaultChallenged(socket, { minor, challenge, helloAt });
    const answered = capsAnsweredOf(socket) ?? [];
    const welcome: ServerFrame = {
      type: "welcome",
      minor,
      activationKey: keys.activationKey,
      serverMinor: this.#host.serverMinor,
      challenge,
      caps: [...answered],
    };
    trySend(socket, encodeServerFrame(welcome, speechOf(socket)));
    this.#host.wake(helloAt + 30_000);
    // The chain is what the proof is checked against: fetched now, so the proof that follows needn't wait for it.
    void keys.loadChain(this.#host.heads()).catch((error: unknown) => this.#host.failed(error));
  }

  async #proof(socket: WebSocket, frame: VaultProofFrame): Promise<void> {
    const conn = vaultOf(socket);
    if (conn === undefined) {
      socket.close(closeCodes.policy, "no hello");
      return;
    }
    this.#apply(socket, await this.#machine.proof(conn, frame), "open");
  }

  async #unlock(socket: WebSocket, frame: VaultUnlockFrame): Promise<void> {
    const conn = vaultOf(socket);
    if (conn === undefined) {
      return;
    }
    const step = this.#machine.unlock(conn, frame);
    this.#apply(socket, step);
    if (step.unlocked !== true) {
      return;
    }
    // The level of autonomy and every sign-in request open now, in that order, to this connection alone (rule 1078): it was told nothing before.
    const frames = await this.#host.opened();
    if (!this.unlockedSockets().includes(socket)) {
      return;
    }
    for (const each of frames) {
      trySend(socket, encodeServerFrame(each, speechOf(socket)));
    }
  }

  /** A lock on one connection ends the statement on every connection of its device (rule 1078). */
  #lock(socket: WebSocket, _frame: VaultLockFrame): void {
    const conn = vaultOf(socket);
    if (conn === undefined) {
      return;
    }
    if (conn.device === undefined) {
      this.#apply(socket, this.#machine.lock(conn));
      return;
    }
    for (const each of this.#host.sockets()) {
      const kept = vaultOf(each);
      if (kept !== undefined && kept.device === conn.device) {
        this.#apply(each, this.#machine.lock(kept));
      }
    }
  }

  #answer(socket: WebSocket, frame: SigninAnswerFrame | SigninDeclineFrame | SigninHoldFrame): void {
    const conn = vaultOf(socket);
    if (conn === undefined) {
      return;
    }
    const verdict = this.#machine.accepts(conn);
    if (!verdict.ok) {
      this.#apply(socket, verdict.step);
      return;
    }
    this.#host.answer(socket, frame);
  }

  /** A Locked frame (the key page's relay): it reaches the Locked desk only from a connection that is proved, unlocked, within its statement and its device's standing, as an answer does. */
  #relay(socket: WebSocket, frame: ClientFrame): void {
    const conn = vaultOf(socket);
    if (conn === undefined) {
      return;
    }
    const verdict = this.#machine.accepts(conn);
    if (!verdict.ok) {
      this.#apply(socket, verdict.step);
      return;
    }
    this.#host.lock(socket, frame);
  }

  /** The device id (base64url) a vault connection proved, as the files desk names a device; none before its proof. */
  deviceOf(socket: WebSocket): string | undefined {
    return vaultOf(socket)?.device;
  }

  /** `frame` to every unlocked connection that speaks `cap` (Sylo's request to open Locked reaches a browser's key page this way, and nothing else does). */
  tellSpeaking(frame: ServerFrame, cap: Cap): void {
    for (const socket of this.unlockedSockets()) {
      if (speaks(speechOf(socket), cap)) {
        trySend(socket, encodeServerFrame(frame, speechOf(socket)));
      }
    }
  }

  /**
   * The device this connection proved (its id's bytes) while it is unlocked now; none otherwise, and for every connection that is not a vault connection. It does not
   * re-check a spent statement or the device's standing (`#relay` did, at the frame); the core checks the chain again for every statement, so a stale value fails closed.
   */
  provedDevice(socket: WebSocket): Uint8Array | undefined {
    const conn = vaultOf(socket);
    const device = conn?.device;
    if (conn === undefined || device === undefined || !this.unlockedSockets().includes(socket)) {
      return undefined;
    }
    return decodeBase64url(device);
  }

  /**
   * What the clock and the chain do to every vault connection: an unproved one closes at 30 seconds; one whose device lost its standing (its entry's
   * `until` passed, a head dropped it, a retire was recorded) is told `device_removed` and closed; one unlocked past its `until` is told it is locked.
   * Asks for the next wake.
   */
  check(): void {
    let next: number | undefined;
    for (const socket of this.#host.sockets()) {
      const conn = vaultOf(socket);
      if (conn === undefined || socket.readyState !== WebSocket.OPEN) {
        continue;
      }
      const step = this.#machine.tick(conn);
      if (step !== undefined) {
        this.#apply(socket, step);
      }
      const after = vaultOf(socket);
      const wake = after === undefined || step?.close !== undefined ? undefined : this.#machine.nextWake(after);
      next = wake === undefined ? next : Math.min(next ?? Number.POSITIVE_INFINITY, wake);
    }
    if (next !== undefined) {
      this.#host.wake(next);
    }
  }

  /** Every vault connection takes the step's state, frames and close as the machine decided them. */
  #apply(socket: WebSocket, step: VaultStep, phase?: "open"): void {
    const was = vaultOf(socket)?.unlock !== undefined;
    const conn: VaultConn = step.conn;
    setVault(socket, conn, step.close === undefined && conn.device !== undefined ? phase : undefined);
    const speech = speechOf(socket);
    if (step.refusal !== undefined) {
      trySend(socket, encodeServerFrame(errorFrame({ ok: false, code: step.refusal }, this.#host.serverMinor), speech));
    }
    for (const frame of step.send) {
      trySend(socket, encodeServerFrame(frame, speech));
    }
    this.#host.log("vault.connection", { step: "frame", result: step.log });
    // The next time the clock has something to do for this connection: its statement's end, its entry's, or the end of the wait for its proof.
    const wake = step.close === undefined ? this.#machine.nextWake(conn) : undefined;
    if (wake !== undefined) {
      this.#host.wake(wake);
    }
    if (!was && conn.unlock !== undefined && step.close === undefined) {
      this.#host.unlocked();
    }
    if (was && (conn.unlock === undefined || step.close !== undefined)) {
      this.#host.relocked();
    }
    if (step.close !== undefined) {
      try {
        socket.close(closeCodes.policy, step.close);
      } catch {
        // Closed meanwhile: its close event follows.
      }
    }
  }
}
