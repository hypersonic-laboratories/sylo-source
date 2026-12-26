// The keys a scripted phone holds outside the crypto core (crypto objects spec, rules 59 and 244): P-256 keys that a real phone's own chip makes and never gives
// out, and its two platform services sign and agree with. Here Node makes them and a file keeps them, as the terminal's dev device keeps its own, so a scripted
// phone is no safer than that file. Nothing of the core's is done here: a signature over bytes the core gave, or one ECDH answer the core asked for.
import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import type { PlatformKey } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

/** The keys an entry in the account's chain lists. */
const SIGNING = ["background", "biometric", "passcode"] as const;
type SigningKey = (typeof SIGNING)[number];
/** `vault` opens what the phone keeps between launches, `alerts` what its notification code keeps (crypto objects spec, rule 382). */
const AGREEING = ["vault", "alerts"] as const;
type AgreeingKey = (typeof AGREEING)[number];
const USES = [...SIGNING, ...AGREEING];

interface Jwk {
  readonly x: string;
  readonly y: string;
  readonly d: string;
}

/** The keys as their file holds them, their secret halves among them: never printed. */
export type SavedKeys = Readonly<Record<SigningKey | AgreeingKey, Jwk>>;

function coordinates(key: KeyObject): Jwk {
  const { x = "", y = "", d = "" } = key.export({ format: "jwk" }) as Partial<Jwk>;
  return { x, y, d };
}

function bytes(text: string): Uint8Array {
  const value = decodeBase64url(text);
  if (value?.length !== 32) {
    throw new Error("a saved phone key that isn't a P-256 key");
  }
  return value;
}

export class PhoneChip {
  readonly #keys: ReadonlyMap<string, KeyObject>;

  private constructor(keys: ReadonlyMap<string, KeyObject>) {
    this.#keys = keys;
  }

  static make(): PhoneChip {
    return new PhoneChip(new Map(USES.map((use) => [use, generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey])));
  }

  static from(saved: SavedKeys): PhoneChip {
    return new PhoneChip(new Map(USES.map((use) => [use, createPrivateKey({ key: { kty: "EC", crv: "P-256", ...saved[use] }, format: "jwk" })])));
  }

  saved(): SavedKeys {
    return Object.fromEntries(USES.map((use) => [use, coordinates(this.#key(use))])) as SavedKeys;
  }

  /** The public halves the phone's entry lists. */
  listed(): readonly PlatformKey[] {
    return SIGNING.map((role) => ({ role, pk: this.publicKey(role) }));
  }

  /** A key's public half: 65 bytes, uncompressed. */
  publicKey(use: SigningKey | AgreeingKey): Uint8Array {
    const { x, y } = coordinates(this.#key(use));
    return Uint8Array.of(4, ...bytes(x), ...bytes(y));
  }

  /** ES256 over what the core gave to sign, as DER. */
  sign(role: SigningKey, message: Uint8Array): Uint8Array {
    return new Uint8Array(sign("sha256", message, { key: this.#key(role), dsaEncoding: "der" }));
  }

  /** The x-coordinate of the key times a point the core asks about. */
  agree(use: AgreeingKey, point: Uint8Array): Uint8Array {
    const [x, y] = [encodeBase64url(point.slice(1, 33)), encodeBase64url(point.slice(33, 65))];
    const publicKey = createPublicKey({ key: { kty: "EC", crv: "P-256", x, y }, format: "jwk" });
    return new Uint8Array(diffieHellman({ privateKey: this.#key(use), publicKey }));
  }

  #key(use: string): KeyObject {
    const key = this.#keys.get(use);
    if (key === undefined) {
      throw new Error(`no ${use} key`);
    }
    return key;
  }
}
