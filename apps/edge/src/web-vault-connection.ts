// The vault connection's rules (client protocol, rules 1077 and 1078): a web device's key page connects with the role `vault`, proves its
// background key, and answers a sign-in only while the person's passkey has unlocked it. This file is the whole of that decision and nothing
// else: a state machine over one connection's kept state, with every fact it needs behind `VaultPorts`, so it holds no socket, no clock and no
// storage of its own. The object (`./web-vault.ts`) drives it and keeps each connection's state in the connection's attachment.
//
// What must never happen, and the one place it is stopped: a copied browser profile holds the background key and so can prove a connection, but
// it never holds the unlock key (memory only), so `unlock` is the only way to an answer, and `accepts` is the check every answer passes before
// the sign-in desk sees it. A connection that is not unlocked, or whose statement is spent, past its `until`, or whose device is retired, is
// dropped there.
import type { Result, SignedBy, VerifiedUnlock } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame, VaultProofFrame, VaultUnlockFrame } from "@sylo/protocol/client/frames";

/** How long a vault connection may wait unproved, in milliseconds (client protocol, rule 1077). */
export const VAULT_PROOF_WAIT_MS = 30_000;
/** How long a spent statement's id is kept past its `until`, in milliseconds: the unlock's own skew (crypto objects spec, rule 295) with room to spare. */
export const VAULT_SPENT_KEEP_MS = 300_000;

/** What a vault connection keeps, in its attachment, across hibernation. */
export interface VaultConn {
  /** The `welcome` challenge this connection's proof and resume are signed over, base64url. */
  readonly challenge: string;
  /** When the connection's `hello` was taken (epoch milliseconds): an unproved connection closes `VAULT_PROOF_WAIT_MS` after. */
  readonly helloAt: number;
  /** The web device its proof named, base64url; none until `vault_proof` passed. */
  readonly device?: string;
  /**
   * The statement it is unlocked by, until when the edge takes its answers (the statement's 12 hours or the entry's `until`, the sooner), and the statement's
   * own `until`, which a lock keeps it spent until: an entry that is renewed later does not make a locked statement good again.
   */
  readonly unlock?: { readonly id: string; readonly until: number; readonly statementUntil: number };
}

/** The facts the machine reads and the one thing it writes; the object supplies them from its pinned chain, its storage and its clock. */
export interface VaultPorts {
  now(): number;
  /** Whether the object holds the account's chain: with none it can say nothing of a device, and ends nothing for want of it. */
  chained(): boolean;
  /** The connection proof of a vault connection against the pinned chain, activation and `challenge` (crypto objects spec, rule 53). */
  proof(proof: Uint8Array, challenge: Uint8Array): Promise<Result<SignedBy>>;
  /** The web entry the pinned chain's last head lists for `device`, and its `until`; none for a device that is not one. */
  entry(device: Uint8Array): { readonly until: number } | undefined;
  /** Whether the edge holds a retire (crypto objects spec, rule 258) for the device. */
  retired(device: string): boolean;
  /** The unlock statement and its resume proof against the pinned chain, for the device the connection proved (crypto objects spec, rules 295 and 296). */
  unlock(input: {
    readonly statement: Uint8Array;
    readonly resume: Uint8Array;
    readonly proved: Uint8Array;
    readonly challenge: Uint8Array;
  }): Result<VerifiedUnlock>;
  /** Whether the statement `id` of `device` was spent: a lock ended it. */
  spent(device: string, id: string): boolean;
  /** Spends the statement `id` of `device`, kept until `keepUntil`. */
  spend(device: string, id: string, keepUntil: number): void;
}

/** What a step did: the connection's state now, the frames to send it in order, whether it ends, and a content-free word for the log. */
export interface VaultStep {
  readonly conn: VaultConn;
  readonly send: readonly ServerFrame[];
  /** An `error` frame to send before the rest: the frame was not one this connection may send now. */
  readonly refusal?: "invalid_frame" | "device_required";
  /** Close the connection (code `policy`) with this reason. */
  readonly close?: string;
  /** The connection became unlocked in this step: the object follows its `vault_state` with `autonomy` and every open `signin` (rule 1078). */
  readonly unlocked?: true;
  readonly log: string;
}

/** The frame that says where a connection stands (rule 1078): `until` exactly when it is unlocked. */
export function stateFrame(conn: VaultConn): ServerFrame {
  return conn.unlock === undefined ? { type: "vault_state", unlocked: false } : { type: "vault_state", unlocked: true, until: conn.unlock.until };
}

/** A connection that has been told its device is gone: `device_removed`, then closed (rule 1077). */
function ended(conn: VaultConn, at: number, log: string): VaultStep {
  const { unlock: _, ...rest } = conn;
  const frames: ServerFrame[] = conn.device === undefined ? [] : [{ type: "device_removed", device: conn.device, at }];
  return { conn: rest, send: frames, close: "ended", log };
}

function locked(conn: VaultConn): VaultConn {
  const { unlock: _, ...rest } = conn;
  return rest;
}

const NO_CHAIN = "no_chain";

export class VaultMachine {
  readonly #ports: VaultPorts;

  constructor(ports: VaultPorts) {
    this.#ports = ports;
  }

  /**
   * Why `device` may not hold a connection, or undefined while it may: it is still a web entry of the pinned last head (`wrong_device`), before its
   * `until` (`expired`) and not retired (`unknown_key`). Holding no chain at all is `no_chain`, which is no loss of standing: nothing ends for it.
   */
  standing(device: string, at: number): string | undefined {
    if (!this.#ports.chained()) {
      return NO_CHAIN;
    }
    const id = decodeBase64url(device);
    const entry = id === undefined ? undefined : this.#ports.entry(id);
    if (entry === undefined) {
      return "wrong_device";
    }
    if (at >= entry.until) {
      return "expired";
    }
    return this.#ports.retired(device) ? "unknown_key" : undefined;
  }

  /**
   * `vault_proof` (client protocol, rule 1077), the checks in this order, refusing with the first: the connection proof itself with the core's code;
   * the proving key not the web entry's background key, `wrong_key_role`; its device not a web entry of the last head, `wrong_device`; the device
   * retired, `unknown_key`. A refused proof is told with `vault_refused` and closes the connection. A proved one is told it is locked.
   */
  async proof(conn: VaultConn, frame: VaultProofFrame): Promise<VaultStep> {
    const refuse = (code: string): VaultStep => ({ conn, send: [{ type: "vault_refused", code }], close: "refused", log: code });
    if (conn.device !== undefined) {
      return { conn, send: [], refusal: "invalid_frame", log: "proof_repeated" };
    }
    const proof = decodeBase64url(frame.proof);
    const challenge = decodeBase64url(conn.challenge);
    if (proof === undefined || challenge === undefined) {
      return refuse("malformed");
    }
    const proved = await this.#ports.proof(proof, challenge);
    if (!proved.ok) {
      return refuse(proved.code);
    }
    if (proved.role !== "background") {
      return refuse("wrong_key_role");
    }
    const device = encodeBase64url(proved.device);
    if (this.#ports.entry(proved.device) === undefined) {
      return refuse("wrong_device");
    }
    if (this.#ports.retired(device)) {
      return refuse("unknown_key");
    }
    const next = { ...conn, device };
    return { conn: next, send: [stateFrame(next)], log: "proved" };
  }

  /**
   * `vault_unlock` (rule 1078): the statement and its resume proof against the device this connection proved, on this connection's challenge; then the
   * statement not spent. Unlocked, the connection takes answers until the statement's `until` or the entry's, the sooner. A statement refused leaves
   * the connection as it was and tells it where it stands; the connection stays (a failed unlock is not a close).
   */
  unlock(conn: VaultConn, frame: VaultUnlockFrame): VaultStep {
    const at = this.#ports.now();
    const device = conn.device;
    const statement = decodeBase64url(frame.statement);
    const resume = decodeBase64url(frame.resume);
    const proved = device === undefined ? undefined : decodeBase64url(device);
    const challenge = decodeBase64url(conn.challenge);
    if (device === undefined || proved === undefined) {
      return { conn, send: [], refusal: "invalid_frame", log: "unlock_unproved" };
    }
    const gone = this.standing(device, at);
    const refuse = (code: string): VaultStep => ({ conn, send: [stateFrame(conn)], log: code });
    if (gone === NO_CHAIN) {
      return refuse(NO_CHAIN);
    }
    if (gone !== undefined) {
      return ended(conn, at, gone);
    }
    if (statement === undefined || resume === undefined || challenge === undefined) {
      return refuse("malformed");
    }
    const verified = this.#ports.unlock({ statement, resume, proved, challenge });
    if (!verified.ok) {
      return refuse(verified.code);
    }
    const id = encodeBase64url(verified.id);
    if (this.#ports.spent(device, id)) {
      return refuse("expired");
    }
    const entry = this.#ports.entry(proved);
    const until = Math.min(verified.until, entry?.until ?? 0);
    if (until <= at) {
      return refuse("expired");
    }
    const next = { ...conn, unlock: { id, until, statementUntil: verified.until } };
    return { conn: next, send: [stateFrame(next)], unlocked: true, log: "unlocked" };
  }

  /**
   * `vault_lock` on one connection of the device (rule 1078): the statement it holds is spent, so no connection can be unlocked by it again, and the
   * connection is told it is locked. The object runs this for every vault connection of the device, so a lock ends the statement everywhere.
   */
  lock(conn: VaultConn): VaultStep {
    const device = conn.device;
    if (device === undefined) {
      return { conn, send: [], refusal: "invalid_frame", log: "lock_unproved" };
    }
    const held = conn.unlock;
    if (held !== undefined) {
      this.#ports.spend(device, held.id, held.statementUntil + VAULT_SPENT_KEEP_MS);
    }
    const next = locked(conn);
    return { conn: next, send: [stateFrame(next)], log: held === undefined ? "lock_idle" : "locked" };
  }

  /**
   * Whether this connection's `signin_answer` or `signin_decline` may reach the sign-in desk (client protocol, rule 1078), at the edge's clock: the
   * connection is proved; its device is still a web entry of the pinned last head, before its `until`, not retired; the connection is unlocked,
   * before its statement's `until`, and the statement is not spent. Otherwise the frame is dropped: the connection gets `device_required` and the
   * state it is in, locked, and one whose device is gone is closed.
   */
  accepts(conn: VaultConn): { readonly ok: true } | { readonly ok: false; readonly step: VaultStep } {
    const at = this.#ports.now();
    const device = conn.device;
    if (device === undefined) {
      return { ok: false, step: this.#dropped(conn, "answer_unproved") };
    }
    const gone = this.standing(device, at);
    if (gone === NO_CHAIN) {
      return { ok: false, step: { conn, send: [stateFrame(conn)], refusal: "device_required", log: `answer_${NO_CHAIN}` } };
    }
    if (gone !== undefined) {
      return { ok: false, step: ended(conn, at, `answer_${gone}`) };
    }
    const held = conn.unlock;
    if (held === undefined) {
      return { ok: false, step: this.#dropped(conn, "answer_locked") };
    }
    if (at >= held.until) {
      return { ok: false, step: this.#dropped(conn, "answer_lapsed") };
    }
    if (this.#ports.spent(device, held.id)) {
      return { ok: false, step: this.#dropped(conn, "answer_spent") };
    }
    return { ok: true };
  }

  #dropped(conn: VaultConn, log: string): VaultStep {
    const next = locked(conn);
    return { conn: next, send: [stateFrame(next)], refusal: "device_required", log };
  }

  /**
   * What the clock does to a connection: an unproved one waits `VAULT_PROOF_WAIT_MS` and closes; a proved one whose device lost its standing (its
   * entry's `until` passed, the head dropped it, a retire was recorded) is told `device_removed` and closes; an unlocked one past its statement's
   * `until` is told it is locked. Undefined while nothing is due.
   */
  tick(conn: VaultConn): VaultStep | undefined {
    const at = this.#ports.now();
    if (conn.device === undefined) {
      return at - conn.helloAt >= VAULT_PROOF_WAIT_MS ? { conn, send: [], close: "unproved", log: "unproved" } : undefined;
    }
    const gone = this.standing(conn.device, at);
    if (gone !== undefined && gone !== NO_CHAIN) {
      return ended(conn, at, gone);
    }
    if (conn.unlock !== undefined && at >= conn.unlock.until) {
      const next = locked(conn);
      return { conn: next, send: [stateFrame(next)], log: "lapsed" };
    }
    return undefined;
  }

  /** When `tick` next has something to do for a connection (epoch milliseconds), or undefined for one that needs no wake. */
  nextWake(conn: VaultConn): number | undefined {
    if (conn.device === undefined) {
      return conn.helloAt + VAULT_PROOF_WAIT_MS;
    }
    const id = decodeBase64url(conn.device);
    const entry = id === undefined ? undefined : this.#ports.entry(id);
    const wakes = [entry?.until, conn.unlock?.until].filter((at): at is number => at !== undefined);
    return wakes.length === 0 ? undefined : Math.min(...wakes);
  }
}
