/**
 * The web's `LockDevice` (spec 2.3.3): every check and signature is the key page's, on its own origin, asked over the existing postMessage protocol. This app origin never
 * sees a PRF output or the sealed copy of the lock's secret; it is handed the secret for one open session of Locked (`unseal`), and a statement the key page's passkey
 * signed on its relying party, which this origin can't forge. Releasing an item key to your Sylo stays in the world (`lockReleaseSeal` on the opened `ik`).
 */
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { KeyFrameClient, KeyReply } from "../../web-device/key-frame";
import type { HeldLock, LockDevice, LockNames, LockOpenSigned, LockSigned, Unsealed } from "./lock-device";

/** The activation key the Durable Object checks an opening against: its id (named in the statement) and its public key (releases are sealed to it). */
export interface Activation {
  readonly id: Uint8Array;
  readonly pk: Uint8Array;
}

export interface WebLockDeviceDeps {
  readonly keys: Pick<KeyFrameClient, "lockedKeep" | "lockedOpen" | "lockedForget" | "lockedSign">;
  /** The lock and its key id, which the statements name. */
  readonly lock: () => { readonly lock: Uint8Array; readonly kid: Uint8Array } | undefined;
  /** The activation key of the connection the opening goes on. */
  readonly activation: () => Activation | undefined;
}

const b64 = encodeBase64url;

function signed(reply: KeyReply): LockSigned {
  const statement = reply.ok && reply.statement !== undefined ? decodeBase64url(reply.statement) : undefined;
  if (statement !== undefined) return { ok: true, statement };
  return { ok: false, reason: reply.ok ? "failed" : reply.code === "cancelled" ? "cancelled" : reply.code };
}

export class WebLockDevice implements LockDevice {
  readonly #deps: WebLockDeviceDeps;

  constructor(deps: WebLockDeviceDeps) {
    this.#deps = deps;
  }

  hasCheck(): boolean {
    return true;
  }

  checkName(): string {
    return "your passkey";
  }

  async unseal(_reason: string, named?: { readonly lock: Uint8Array; readonly kid: Uint8Array }): Promise<Unsealed> {
    const reply = await this.#deps.keys.lockedOpen(named === undefined ? undefined : { lock: b64(named.lock), kid: b64(named.kid) });
    if (!reply.ok) {
      return { result: reply.code === "none" ? "none" : reply.code === "cancelled" ? "cancelled" : "failed" };
    }
    const held = reply.held;
    const [lock, kid, ls] = held === undefined ? [] : [decodeBase64url(held.lock), decodeBase64url(held.kid), decodeBase64url(held.ls)];
    return lock === undefined || kid === undefined || ls === undefined ? { result: "failed" } : { result: "passed", held: { lock, kid, ls } };
  }

  async keep(held: HeldLock): Promise<boolean> {
    const reply = await this.#deps.keys.lockedKeep({ lock: b64(held.lock), kid: b64(held.kid), ls: b64(held.ls) });
    return reply.ok;
  }

  async forget(): Promise<void> {
    await this.#deps.keys.lockedForget();
  }

  async signOpen(input: { items: readonly string[]; work: string; nbf: number; exp: number }): Promise<LockOpenSigned> {
    const [named, activation] = [this.#deps.lock(), this.#deps.activation()];
    if (named === undefined) {
      return { ok: false, reason: "closed" };
    }
    if (activation === undefined) {
      return { ok: false, reason: "no_connection" };
    }
    const reply = await this.#deps.keys.lockedSign({ kind: "open", lock: b64(named.lock), kid: b64(named.kid), ...input, activation: b64(activation.id) });
    const result = signed(reply);
    return result.ok ? { ok: true, statement: result.statement, activation: activation.pk } : result;
  }

  async signPut(input: LockNames & { items: readonly string[]; nbf: number; exp: number }): Promise<LockSigned> {
    const { lock, kid, ...rest } = input;
    return signed(await this.#deps.keys.lockedSign({ kind: "put", lock: b64(lock), kid: b64(kid), ...rest }));
  }
}
