// The crypto core's part in a server the person chose (crypto objects spec, rules 363 to 367), and the one place the app reaches it: every
// other module asks this one. TypeScript decides nothing here. It asks the core for a nonce, hands the core the server's answer and acts on
// the core's verdict; each crypto instance an install makes names the pinned server, so the core refuses every chain and kept device of
// another server there.
//
// The operations are the core's from its version 4 (`@sylo/crypto`'s `normaliseOrigin`, `serverFingerprint`, `serverChallenge`,
// `verifyServerProof` and `InstanceOptions.server`). They are reached through `ServerOps` below, the part of `SyloCrypto` this file uses,
// which the compiler checks the real type against. A device whose core is older offers no server at all.
import type { Environment, InstanceOptions, SyloCrypto } from "@sylo/crypto";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { Environment as AppEnvironment } from "../config/endpoints.ts";
import { CryptoUnavailable } from "../device/open-crypto.ts";
import type { CodeDelivery, Pin } from "./pin.ts";

/** The crypto core's version (`SyloCrypto.coreVersion`) from which it has the server operations. */
export const SERVER_CORE_VERSION = 4;

/** Whether a device's core, of `version` as it reports it, can check a server: the runtime half of the switch (release.ts `ownServer`). */
export function coreSpeaksServer(version: number | undefined): boolean {
  return version !== undefined && version >= SERVER_CORE_VERSION;
}

type CoreResult<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: string };

/** What a server proof that passed says, as the wrapper gives it (`VerifiedServerProof`), with `marked` (rule 369). */
interface VerifiedProof {
  readonly server: Uint8Array;
  readonly identity: Uint8Array;
  readonly fingerprint: string;
  readonly env: "production" | "staging";
  readonly origin: string;
  readonly connect: string;
  readonly api: string;
  readonly release: string;
  readonly apiVersion: string;
  readonly code: CodeDelivery;
  readonly proves: boolean;
  readonly marked: boolean;
}

/**
 * A refused proof as the wrapper gives it (`ServerProofRefusal`): the code, the other key's fingerprint only beside `server_changed` and the
 * origin a proof by the pinned key named only beside `wrong_origin`, each decided by the core (the wrapper throws on anything else).
 */
interface Refusal {
  readonly ok: false;
  readonly code: string;
  readonly fingerprint?: string;
  readonly origin?: string;
}

/** The wrapper's server operations (core version 4), by their own names: `SyloCrypto` must be assignable to it (`serverOps`). */
interface ServerOps {
  readonly coreVersion: number | undefined;
  readonly server: Uint8Array | undefined;
  normaliseOrigin(address: string): CoreResult<{ readonly origin: string }>;
  serverFingerprint(identity: Uint8Array): CoreResult<{ readonly server: Uint8Array; readonly fingerprint: string }>;
  serverChallenge(origin: string): CoreResult<{ readonly challenge: { drop(): void }; readonly nonce: Uint8Array; readonly origin: string }>;
  verifyServerProof(input: { readonly challenge: { drop(): void }; readonly proof: Uint8Array }): ({ readonly ok: true } & VerifiedProof) | Refusal;
  dropAll(): void;
}

// no cast: the phone's instance and the web's are both `SyloCrypto`, so a wrapper that changes one of these shapes fails the typecheck here
const serverOps = (crypto: SyloCrypto): ServerOps => crypto;

/**
 * What every crypto instance of an install is made with: its environment, and the 32-byte key id of the server it is pinned to (the core's
 * `instance.init`, `server`), with the option `activations` that says this bundle proves its connections (client protocol, rules 1168 and 1169): a proof of the
 * server that says it proves them marks the devices the instance holds, which from then on seal only to an activation a connection's proof proved (crypto
 * objects spec, rule 369). No server is today's options exactly.
 */
export function instanceOptions(environment: Environment, server: string | undefined): InstanceOptions {
  if (server === undefined) {
    return { environment };
  }
  const id = decodeBase64url(server);
  if (id === undefined || id.length !== 32) {
    throw new CryptoUnavailable("a pinned server's key id is 32 bytes", { reason: "no_build" });
  }
  return { environment, server: id, activations: "proven" } as InstanceOptions;
}

/**
 * An instance made with `server`, checked to name it: a core or a wrapper older than version 4 drops the option without a word, and an instance
 * that didn't know its server would open a cloud account's chain or kept device on a pinned install. Such an instance is dropped and refused.
 */
export function namingServer(crypto: SyloCrypto, server: string | undefined): SyloCrypto {
  if (server === undefined) {
    return crypto;
  }
  const named = serverOps(crypto).server;
  if (named === undefined || encodeBase64url(named) !== server) {
    crypto.dropAll();
    throw new CryptoUnavailable("this build's crypto core can't serve an install pinned to a server", { reason: "no_build" });
  }
  return crypto;
}

/** The codes the core refuses a server proof with, first failing first (crypto objects spec, rule 364). */
export type ProofRefusal =
  | "invalid_object"
  | "invalid_key"
  | "bad_signature"
  | "server_changed"
  | "wrong_env"
  | "wrong_use"
  | "wrong_challenge"
  | "wrong_origin"
  | "unknown_critical_extension";

/** What a proof that passed states, as the core read it: every member checked by the core, none by this app. */
export interface ProvenServer {
  readonly identity: string;
  readonly keyId: string;
  readonly fingerprint: string;
  readonly origin: string;
  readonly connect: string;
  readonly api: string;
  readonly release: string;
  readonly apiVersion: string;
  readonly code: CodeDelivery;
}

export type ProofVerdict =
  | { readonly ok: true; readonly server: ProvenServer; readonly proves: boolean; readonly marked: boolean }
  /** Signed by another key than the pinned one: that key's fingerprint, which the core gives once the proof verified under it, for the stop screen. */
  | { readonly ok: false; readonly code: "server_changed"; readonly fingerprint?: string }
  /**
   * A proof by the pinned key, for this nonce, naming another origin: that origin in the core's normal form, which the core gives only on a pinned
   * instance. It is the server's word, for the person to accept; a proof is asked there again before anything is sent.
   */
  | { readonly ok: false; readonly code: "wrong_origin"; readonly origin?: string }
  | { readonly ok: false; readonly code: Exclude<ProofRefusal, "server_changed" | "wrong_origin"> | "other" };

/** A nonce the core made and keeps behind a handle for the origin it normalised, spent by one `verify`. */
export interface ProofChallenge {
  /** The 32 bytes, base64url: what the request carries. */
  readonly nonce: string;
  /** The address as the core normalised it: where the request goes, and the origin the proof must name. */
  readonly origin: string;
}

/** What the app needs of the core to check a server. */
export interface ServerCore {
  /** A typed address as the core normalises it, or undefined for one it refuses (it rewrites nothing: upper case, a long IPv6 form). */
  normalise(address: string): string | undefined;
  /** A new nonce for one proof asked at `origin`, or undefined for an address the core refuses. */
  challenge(origin: string): ProofChallenge | undefined;
  /** Checks a proof (base64url) for `challenge`, against the instance's server and the origin and nonce the core kept, and spends it. */
  verify(challenge: ProofChallenge, proof: string): ProofVerdict;
  /** Lets go of a challenge no proof came back for. */
  drop(challenge: ProofChallenge): void;
  /**
   * On the instance that holds the install's device: seals its kept record again once a proof marked it (crypto objects spec, rule 369), so it seals to an
   * activation again. Absent on an instance that holds none, which marks nothing.
   */
  readonly kept?: () => Promise<void>;
}

/**
 * The core's part, over one instance made for `environment` with `server` (the pinned key id) where the install holds one; `kept` where that instance holds
 * the install's device, which keeps the mark a proof gives it.
 */
export function boundCore(crypto: SyloCrypto, kept?: () => Promise<void>): ServerCore {
  const ops = serverOps(crypto);
  const handles = new WeakMap<ProofChallenge, { drop(): void }>();
  // what the core reports beside its code, and only beside the code that may carry it; nothing is read from the refused proof here
  const refused = ({ code, fingerprint, origin }: Refusal): ProofVerdict => {
    if (code === "server_changed") {
      return fingerprint === undefined ? { ok: false, code } : { ok: false, code, fingerprint };
    }
    if (code === "wrong_origin") {
      return origin === undefined ? { ok: false, code } : { ok: false, code, origin };
    }
    return { ok: false, code: (KNOWN as readonly string[]).includes(code) ? (code as (typeof KNOWN)[number]) : "other" };
  };
  return {
    normalise: (address) => {
      const normal = ops.normaliseOrigin(address);
      return normal.ok ? normal.origin : undefined;
    },
    challenge: (origin) => {
      const drawn = ops.serverChallenge(origin);
      if (!drawn.ok) {
        return undefined;
      }
      const challenge: ProofChallenge = { nonce: encodeBase64url(drawn.nonce), origin: drawn.origin };
      handles.set(challenge, drawn.challenge);
      return challenge;
    },
    verify: (challenge, proof) => {
      const handle = handles.get(challenge);
      const bytes = decodeBase64url(proof);
      if (handle === undefined || bytes === undefined) {
        return { ok: false, code: "invalid_object" };
      }
      handles.delete(challenge);
      const verified = ops.verifyServerProof({ challenge: handle, proof: bytes });
      if (!verified.ok) {
        return refused(verified);
      }
      const { server, identity, fingerprint, origin, connect, api, release, apiVersion, code, proves, marked } = verified;
      return {
        ok: true,
        server: { identity: encodeBase64url(identity), keyId: encodeBase64url(server), fingerprint, origin, connect, api, release, apiVersion, code },
        proves,
        marked,
      };
    },
    drop: (challenge) => {
      handles.get(challenge)?.drop();
      handles.delete(challenge);
    },
    ...(kept === undefined ? {} : { kept }),
  };
}

const KNOWN = ["invalid_object", "invalid_key", "bad_signature", "wrong_env", "wrong_use", "wrong_challenge", "unknown_critical_extension"] as const;

/** The platform's crypto opener (core/device/crypto*.ts), which makes each instance with the install's options. */
export type OpenCheckCrypto = (environment: Environment) => Promise<SyloCrypto>;

/**
 * The core's part for checks under `environment`, on an instance that names `server` (the pinned key id) where the install holds one and no
 * server at a first setup; undefined where the device's core can't check a server.
 */
export async function openServerCore(environment: Environment, server: string | undefined, open: OpenCheckCrypto): Promise<ServerCore | undefined> {
  const crypto = namingServer(await open(environment), server);
  if (!coreSpeaksServer(serverOps(crypto).coreVersion)) {
    crypto.dropAll();
    return undefined;
  }
  return boundCore(crypto);
}

/**
 * A pin made from what a passing proof stated: the only kind the session owner pins or changes to (`chooseServer`, `changeServer`). It is made
 * by `pinOf` alone, from a verdict the core gave, so no other value of the same shape can become an install's pin.
 */
export class ProvenPin {
  readonly pin: Pin;

  private constructor(pin: Pin) {
    this.pin = pin;
  }

  /** The pin a passing proof makes, under the build's environment (`pinOf`). */
  static of(environment: AppEnvironment, server: ProvenServer): ProvenPin {
    const { identity, keyId, fingerprint, origin, connect, api, release, apiVersion, code } = server;
    return new ProvenPin({ env: environment, identity, keyId, fingerprint, origin, connect, api, release, apiVersion, code });
  }
}

/** The pin a passing proof makes, under the build's environment: the server in the verdict the core gave. */
export function pinOf(environment: AppEnvironment, server: ProvenServer): ProvenPin {
  return ProvenPin.of(environment, server);
}
