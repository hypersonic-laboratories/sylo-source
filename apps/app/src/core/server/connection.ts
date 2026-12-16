// One connection's proofs of a server the person runs for themselves (client protocol, capability `server_proof`, rules 1168 and 1169; crypto objects spec,
// rules 364 and 369), on the crypto instance that holds the device: the core draws the nonce the `hello` carries, checks the `welcome`'s and each `rekey`'s
// proof against it, and gives a proven activation for each that passes, which the device seals to and names in place of an activation's bytes. This file
// carries bytes and handles; it reads no member of a proof and compares nothing.
import type { ProvenActivation, Result, SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

/** The core's half of a connection's nonce (`ServerConnection` of `@sylo/crypto`), by its own names. */
interface HeldConnection {
  verify(input: { readonly proof: Uint8Array; readonly activationKey: Uint8Array }): Result<{ readonly proven: ProvenActivation }>;
  drop(): void;
}

/** The wrapper's operation (core version 4): `SyloCrypto` must be assignable to it (`connectionOps`). */
interface ConnectionOps {
  serverConnection(input: {
    readonly origin: string;
    readonly account: Uint8Array;
  }): Result<{ readonly connection: HeldConnection; readonly nonce: Uint8Array }>;
}

// no cast: a wrapper that changes this shape fails the typecheck here
const connectionOps = (crypto: SyloCrypto): ConnectionOps => crypto;

/** A frame's proof checked: passed, or the core's code (`invalid_object` for bytes that aren't base64url, which the core is not asked about). */
export type ProofChecked = { readonly ok: true } | { readonly ok: false; readonly code: string };

export class ConnectionProofs {
  readonly #held: HeldConnection;
  /** The connection's nonce, base64url: what its `hello` carries. */
  readonly nonce: string;
  #latest: ProvenActivation | undefined;

  private constructor(held: HeldConnection, nonce: Uint8Array) {
    this.#held = held;
    this.nonce = encodeBase64url(nonce);
  }

  /**
   * A new connection to `origin` (the pin's, which the core normalises and keeps) for `account`'s object, or the core's code: an instance with no server,
   * an origin out of form.
   */
  static open(crypto: SyloCrypto, origin: string, account: Uint8Array): ConnectionProofs | { readonly refused: string } {
    const opened = connectionOps(crypto).serverConnection({ origin, account });
    return opened.ok ? new ConnectionProofs(opened.connection, opened.nonce) : { refused: opened.code };
  }

  /**
   * The core's check of a `welcome`'s or a `rekey`'s proof for the activation key object the frame carries (rule 364). A pass makes its activation the one
   * the device seals to and names next; a refusal leaves the latest as it was, so a replayed or injected frame changes nothing (`superseded_activation` for
   * an activation the connection has moved past).
   */
  check(activationKey: string, proof: string): ProofChecked {
    const key = decodeBase64url(activationKey);
    const bytes = decodeBase64url(proof);
    if (key === undefined || bytes === undefined) {
      return { ok: false, code: "invalid_object" };
    }
    const verified = this.#held.verify({ proof: bytes, activationKey: key });
    if (!verified.ok) {
      return { ok: false, code: verified.code };
    }
    this.#latest = verified.proven;
    return { ok: true };
  }

  /** The activation this connection's proofs proved last (rule 369), or undefined before its `welcome` passed. */
  get latest(): ProvenActivation | undefined {
    return this.#latest;
  }

  /** Drops the nonce from the core, and with it every proven activation of this connection. */
  drop(): void {
    this.#latest = undefined;
    this.#held.drop();
  }
}
