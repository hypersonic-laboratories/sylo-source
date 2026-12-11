// For tests only: the phone's key module stood in for by Node's own P-256 keys, which sign outside the crypto core as the Secure Enclave or
// the Keystore does (SHA-256, then ECDSA, as DER) and answer ECDH with the x-coordinate. The app's tests have no Node types, so the few calls
// used are declared here and Node's module is taken at run time.
import type { Biometrics, CheckedSignature, KeyLevel, KeyPurpose, PlatformKeys } from "./key-store.ts";

interface NodeKey {
  export(options: { readonly format: "jwk" }): { readonly x?: string; readonly y?: string };
}

interface NodeCrypto {
  generateKeyPairSync(type: "ec", options: { readonly namedCurve: "P-256" }): { readonly publicKey: NodeKey; readonly privateKey: NodeKey };
  sign(algorithm: "sha256", data: Uint8Array, key: { readonly key: NodeKey; readonly dsaEncoding: "der" }): Uint8Array;
  diffieHellman(options: { readonly privateKey: NodeKey; readonly publicKey: NodeKey }): Uint8Array;
  createPublicKey(options: {
    readonly key: { readonly kty: "EC"; readonly crv: "P-256"; readonly x: string; readonly y: string };
    readonly format: "jwk";
  }): NodeKey;
}

const process = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const node = process.getBuiltinModule("node:crypto") as NodeCrypto;

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function unbase64url(text: string): Uint8Array {
  const plain = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  return Uint8Array.from(plain, (char) => char.charCodeAt(0));
}

/** How the person answers a presence key's check: passes it, dismisses it, fails it (a wrong password), has none set up, or the key stopped opening. */
export type Check = "pass" | "cancelled" | "unavailable" | "invalidated" | "failed";

export interface FakeKeysOptions {
  biometrics?: Biometrics;
  /** Answers to presence checks in turn; each check passes once they run out. */
  checks?: Check[];
  /** Purposes the platform refuses to make keys for (no passcode set, say). */
  refuse?: readonly KeyPurpose[];
  softwareFallback?: boolean;
  /** Where the platform made a key (the Secure Enclave when left out; a presence fallback key is always software). */
  level?: KeyLevel;
  /** Whether the keys are the desktop's, whose software keys the device's entry marks (`marksSoftware`). */
  marksSoftware?: boolean;
  /** Whether keys from before this store are still kept in files beneath it (`legacy`); the test sets it as the Mac's key folder would read. */
  legacy?: boolean;
  /** Whether the biometric and passcode keys make the person pass a check themselves, as the desktop's do (`asksPerson`); absent, as the phone module before it said. */
  asksPerson?: boolean;
  /** Whether the passcode key is kept in secure hardware behind the system's own user verification, as a Windows PC's TPM key behind Hello is (`userVerified`); absent, as a phone. */
  userVerified?: boolean;
  /** Whether one check can cover a second signature, as on iOS (the default); false asks for each, as on Android. */
  holds?: boolean;
  /** Whether the module signs the background key off the JavaScript thread (`signBackground`, the default); false is a binary built before it. */
  asyncBackground?: boolean;
}

/** A hold the fake platform made: its prompt, the signatures made under it, and whether it was ended. */
export interface FakeHold {
  readonly prompt: string;
  signed: number;
  ended: boolean;
}

/** The fake platform's keys and blobs, and what it was asked: each check's prompt, the purpose each alias was made for, and its holds. */
export interface FakeKeys extends PlatformKeys {
  readonly prompts: string[];
  readonly made: Map<string, KeyPurpose>;
  readonly blobs: Map<string, Uint8Array>;
  readonly holds: FakeHold[];
  readonly options: FakeKeysOptions;
  /** How many background signatures were made on the calling thread (`signNow`) and off it (`signBackground`). */
  readonly signs: { sync: number; async: number };
}

/** How many signatures one hold covers at most. */
const HOLD_SIGNATURES = 2;

export function fakeKeys(options: FakeKeysOptions = {}): FakeKeys {
  const keys = new Map<string, { readonly publicKey: NodeKey; readonly privateKey: NodeKey }>();
  const made = new Map<string, KeyPurpose>();
  const blobs = new Map<string, Uint8Array>();
  const prompts: string[] = [];
  const holds: FakeHold[] = [];
  const signs = { sync: 0, async: 0 };
  const pair = (alias: string) => {
    const found = keys.get(alias);
    if (found === undefined) {
      throw new Error("no key under this alias");
    }
    return found;
  };
  const raw = (key: NodeKey): Uint8Array => {
    const { x, y } = key.export({ format: "jwk" });
    return Uint8Array.of(4, ...unbase64url(x ?? ""), ...unbase64url(y ?? ""));
  };
  /** A check shown with `prompt` and answered by the next of `options.checks`, then the signature it lets through. */
  const checked = (alias: string, message: Uint8Array, prompt: string): CheckedSignature => {
    prompts.push(prompt);
    const check = options.checks?.shift() ?? "pass";
    if (check !== "pass") {
      return { ok: false, reason: check };
    }
    return { ok: true, signature: node.sign("sha256", message, { key: pair(alias).privateKey, dsaEncoding: "der" }) };
  };
  return {
    prompts,
    made,
    blobs,
    holds,
    options,
    signs,
    generate: async (alias, purpose) => {
      if (options.refuse?.includes(purpose) === true) {
        throw new Error(`the platform refused a ${purpose} key`);
      }
      const generated = node.generateKeyPairSync("ec", { namedCurve: "P-256" });
      keys.set(alias, generated);
      made.set(alias, purpose);
      return { publicKey: raw(generated.publicKey), level: purpose === "presence-fallback" ? "software" : (options.level ?? "secure-enclave") };
    },
    publicKey: (alias) => {
      const found = keys.get(alias);
      return found === undefined ? undefined : raw(found.publicKey);
    },
    signNow: (alias, message) => {
      signs.sync += 1;
      return node.sign("sha256", message, { key: pair(alias).privateKey, dsaEncoding: "der" });
    },
    ...(options.asyncBackground === false
      ? {}
      : {
          signBackground: async (alias: string, message: Uint8Array) => {
            signs.async += 1;
            return node.sign("sha256", message, { key: pair(alias).privateKey, dsaEncoding: "der" });
          },
        }),
    sign: async (alias, message, prompt) => checked(alias, message, prompt),
    hold: (prompt) => {
      if (options.holds === false) {
        return undefined;
      }
      const hold: FakeHold = { prompt, signed: 0, ended: false };
      let passed = false;
      holds.push(hold);
      return {
        // As the platform holds it: the first signature asks, the second goes through on the check it passed; an ended hold asks again.
        sign: async (alias, message) => {
          if (hold.ended || hold.signed >= HOLD_SIGNATURES) {
            hold.ended = true;
            return checked(alias, message, prompt);
          }
          hold.signed += 1;
          const signature = passed
            ? { ok: true as const, signature: node.sign("sha256", message, { key: pair(alias).privateKey, dsaEncoding: "der" }) }
            : checked(alias, message, prompt);
          passed = signature.ok;
          if (!signature.ok || hold.signed >= HOLD_SIGNATURES) {
            hold.ended = true;
          }
          return signature;
        },
        end: () => {
          hold.ended = true;
        },
      };
    },
    agree: async (alias, point) => {
      const publicKey = node.createPublicKey({
        key: { kty: "EC", crv: "P-256", x: base64url(point.subarray(1, 33)), y: base64url(point.subarray(33, 65)) },
        format: "jwk",
      });
      return new Uint8Array(node.diffieHellman({ privateKey: pair(alias).privateKey, publicKey }));
    },
    remove: (alias) => {
      keys.delete(alias);
      made.delete(alias);
    },
    store: (name, bytes) => {
      blobs.set(name, bytes.slice());
    },
    load: (name) => blobs.get(name)?.slice(),
    erase: (name) => {
      blobs.delete(name);
    },
    biometrics: () => options.biometrics ?? "available",
    softwareFallback: () => options.softwareFallback ?? false,
    legacy: () => options.legacy === true,
    ...(options.marksSoftware === true ? { marksSoftware: true } : {}),
    ...(options.asksPerson === undefined
      ? {}
      : { asksPerson: (alias: string) => options.asksPerson === true && made.get(alias) !== "background" && made.get(alias) !== "vault" }),
    ...(options.userVerified === undefined ? {} : { userVerified: (alias: string) => options.userVerified === true && made.get(alias) === "passcode" }),
  };
}
