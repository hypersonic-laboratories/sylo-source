/**
 * The phone's and the desktop app's `LockDevice` (spec 2.3.3): the lock's secret comes only from the platform's custody after a fresh check (./lock-custody.ts), and a statement is signed
 * only by calling the device's presence key from here, inside the call that needs it, so the platform prompt's own callback is what releases a signature. No statement or secret is kept:
 * the lock's id and key id (public) are remembered to name in statements, and everything secret is wiped as soon as the caller is done. Releasing an item key to your Sylo stays in the world.
 */
import type { LockStatementAsk, LockWhy } from "@/core/device/app-device";
import type { PresenceCheck } from "@/core/device/keyholder";
import type { LockCustody } from "./lock-custody";
import type { HeldLock, LockAnswering, LockDevice, LockNames, LockOpenSigned, LockSigned, Unsealed } from "./lock-device";

/** The activation key of the connection an opening goes on: its id (named in the statement) and its public key (releases are sealed to it). */
export interface ActivationKey {
  readonly id: Uint8Array;
  readonly pk: Uint8Array;
}

export interface NativeLockDeviceDeps {
  readonly custody: LockCustody;
  /** The device's presence key signing the statement the core built for `ask`, after the check that shows `prompt` (`AppDevice.signLock`). */
  readonly sign: (ask: LockStatementAsk, prompt: string | PresenceCheck) => Promise<LockSigned>;
  /** One check of the person for one answer's two steps (`AppDevice.lockCheck`); absent where there is none to share. */
  readonly check?: (prompt: string) => PresenceCheck;
  /** The activation key of the live connection, or undefined with none. */
  readonly activation: () => ActivationKey | undefined;
  readonly now?: () => number;
}

const ID = 16;
const SECRET = 32;
const OPEN_WORDS = "Confirm it's you to open files from Locked";
const SETUP_WORDS = "Confirm it's you to set up Locked";
const PUT_WORDS = "Confirm it's you to put files in Locked";
const PASSWORD_WORDS = "Confirm it's you to change Locked's password";

export class NativeLockDevice implements LockDevice {
  readonly #deps: NativeLockDeviceDeps;
  #named: { readonly lock: Uint8Array; readonly kid: Uint8Array } | undefined;

  constructor(deps: NativeLockDeviceDeps) {
    this.#deps = deps;
  }

  hasCheck(): boolean {
    return this.#deps.custody.available();
  }

  checkName(): string {
    return this.#deps.custody.name();
  }

  checkWhy(): LockWhy | undefined {
    return this.#deps.custody.available() ? undefined : this.#deps.custody.why?.();
  }

  answering(reason: string): LockAnswering {
    const check = this.#deps.check?.(reason);
    return {
      unseal: (_reason) => this.#unseal(reason, check),
      signOpen: (input) => this.#signOpen(input, check ?? OPEN_WORDS),
      end: () => check?.end(),
    };
  }

  unseal(reason: string): Promise<Unsealed> {
    return this.#unseal(reason, undefined);
  }

  async #unseal(reason: string, check: PresenceCheck | undefined): Promise<Unsealed> {
    const opened = await this.#deps.custody.open(reason, check);
    if (!opened.ok) return { result: opened.reason };
    const bytes = opened.bytes;
    try {
      if (bytes.length !== ID + ID + SECRET) return { result: "failed" };
      const held: HeldLock = { lock: bytes.slice(0, ID), kid: bytes.slice(ID, 2 * ID), ls: bytes.slice(2 * ID) };
      this.#named = { lock: held.lock.slice(), kid: held.kid.slice() };
      return { result: "passed", held };
    } finally {
      bytes.fill(0);
    }
  }

  async keep(held: HeldLock): Promise<boolean> {
    const packed = new Uint8Array(ID + ID + SECRET);
    packed.set(held.lock, 0);
    packed.set(held.kid, ID);
    packed.set(held.ls, 2 * ID);
    try {
      const kept = await this.#deps.custody.keep(packed, SETUP_WORDS);
      if (kept) this.#named = { lock: held.lock.slice(), kid: held.kid.slice() };
      return kept;
    } finally {
      packed.fill(0);
    }
  }

  async forget(): Promise<void> {
    this.#named = undefined;
    await this.#deps.custody.forget();
  }

  signOpen(input: { items: readonly string[]; work: string; nbf: number; exp: number }): Promise<LockOpenSigned> {
    return this.#signOpen(input, OPEN_WORDS);
  }

  async #signOpen(input: { items: readonly string[]; work: string; nbf: number; exp: number }, asked: string | PresenceCheck): Promise<LockOpenSigned> {
    const [named, activation] = [this.#named, this.#deps.activation()];
    if (named === undefined) return { ok: false, reason: "closed" };
    if (activation === undefined) return { ok: false, reason: "no_connection" };
    const signed = await this.#deps.sign({ kind: "open", ...named, ...input, activation: activation.id }, asked);
    if (!signed.ok) return signed;
    return { ok: true, statement: signed.statement, activation: activation.pk, ...(signed.proven === undefined ? {} : { proven: signed.proven }) };
  }

  /** A write's statement names the lock from the caller's `lock-info`, never from an unsealed secret, so Locked may be closed (or relocked by the system picker) while it is signed. */
  signPut(input: LockNames & { items: readonly string[]; nbf: number; exp: number }): Promise<LockSigned> {
    return this.#deps.sign({ kind: "put", ...input }, PUT_WORDS);
  }

  async signPassword(input: { op: "set" | "remove"; seq: number; generation: number; request?: Uint8Array; nbf: number; exp: number }): Promise<LockSigned> {
    const named = this.#named;
    if (named === undefined) return { ok: false, reason: "closed" };
    const { op, ...rest } = input;
    return this.#deps.sign({ kind: op, ...named, ...rest }, PASSWORD_WORDS);
  }
}
