// A platform authenticator for the tests: it makes ES256 credentials (real P-256 keys) whose PRF is HMAC-SHA-256 under a secret of each
// credential's, as CTAP's hmac-secret is, and answers as a browser's `navigator.credentials` would, its assertions signed over the real challenge
// for the key page's origin. Flags and PRF support are the test's to choose.

import { createHash, createHmac, createSign, generateKeyPairSync, type KeyObject, randomBytes } from "node:crypto";
import { STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import type { Passkeys } from "./passkey.ts";

export interface AuthenticatorOptions {
  /** The flags byte: UP, UV, BE and BS by default. */
  flags?: number;
  /** Whether it has a PRF at all, and whether the browser evaluates it at creation. */
  prf?: "none" | "at-create" | "at-get";
  /** A NotAllowedError, as when the person cancels. */
  cancel?: boolean;
  /** The origin the client data names (the key page's). */
  origin?: string;
}

interface Credential {
  readonly id: Uint8Array;
  readonly secret: Buffer;
  readonly key: KeyObject;
  readonly rpId: string;
}

function authenticatorData(rpId: string, flags: number): Uint8Array {
  const data = new Uint8Array(37);
  data.set(createHash("sha256").update(rpId).digest(), 0);
  data[32] = flags;
  return data;
}

const buffer = (bytes: Uint8Array): ArrayBuffer => bytes.slice().buffer as ArrayBuffer;

function prfOf(credential: Credential, salt: BufferSource | undefined): ArrayBuffer {
  const input = salt instanceof ArrayBuffer ? new Uint8Array(salt) : new Uint8Array((salt as ArrayBufferView).buffer);
  return new Uint8Array(createHmac("sha256", credential.secret).update(input).digest()).buffer;
}

function saltOf(extensions: AuthenticationExtensionsClientInputs | undefined): BufferSource | undefined {
  return (extensions as { prf?: { eval?: { first?: BufferSource } } } | undefined)?.prf?.eval?.first;
}

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export class Authenticator implements Passkeys {
  readonly credentials: Credential[] = [];
  options: AuthenticatorOptions;
  /** The credential `get` answers with: the newest unless the test picks another. */
  pick: number | undefined;
  /** Every call, in order, with the PRF members it was given. */
  readonly calls: { readonly kind: "create" | "get"; readonly prf: unknown; readonly user?: Uint8Array }[] = [];
  /** The client data of the newest assertion, which holds the challenge it was asked over. */
  lastClientData: Uint8Array | undefined;

  constructor(options: AuthenticatorOptions = {}) {
    this.options = options;
  }

  #refuse(): void {
    if (this.options.cancel === true) {
      throw Object.assign(new Error("The operation either timed out or was not allowed."), { name: "NotAllowedError" });
    }
  }

  async create(options: PublicKeyCredentialCreationOptions): Promise<unknown> {
    this.calls.push({ kind: "create", prf: (options.extensions as { prf?: unknown } | undefined)?.prf, user: new Uint8Array(options.user.id as ArrayBuffer) });
    this.#refuse();
    const pair = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const credential: Credential = { id: new Uint8Array(randomBytes(32)), secret: randomBytes(32), key: pair.privateKey, rpId: options.rp.id ?? "" };
    this.credentials.push(credential);
    const spki = new Uint8Array(pair.publicKey.export({ type: "spki", format: "der" }));
    const mode = this.options.prf ?? "at-create";
    const outputs = { enabled: true, results: { first: prfOf(credential, saltOf(options.extensions)) } };
    const prf = { none: undefined, "at-get": { enabled: true }, "at-create": outputs }[mode];
    return {
      rawId: buffer(credential.id),
      response: {
        getPublicKey: () => buffer(spki),
        getPublicKeyAlgorithm: () => -7,
        getAuthenticatorData: () => buffer(authenticatorData(credential.rpId, this.options.flags ?? 0x1d)),
      },
      getClientExtensionResults: () => (prf === undefined ? {} : { prf }),
    };
  }

  async get(options: PublicKeyCredentialRequestOptions): Promise<unknown> {
    this.calls.push({ kind: "get", prf: (options.extensions as { prf?: unknown } | undefined)?.prf });
    this.#refuse();
    const credential = this.credentials[this.pick ?? this.credentials.length - 1];
    if (credential === undefined) {
      throw Object.assign(new Error("No passkey"), { name: "NotAllowedError" });
    }
    const challenge = new Uint8Array(options.challenge as ArrayBuffer);
    const ad = authenticatorData(credential.rpId, this.options.flags ?? 0x1d);
    const cd = new TextEncoder().encode(
      JSON.stringify({ type: "webauthn.get", challenge: b64url(challenge), origin: this.options.origin ?? STAGING_KEY_PAGE }),
    );
    this.lastClientData = cd;
    const signer = createSign("SHA256");
    signer.update(Buffer.concat([ad, createHash("sha256").update(cd).digest()]));
    const der = new Uint8Array(signer.sign(credential.key));
    const prf = this.options.prf === "none" ? undefined : { results: { first: prfOf(credential, saltOf(options.extensions)) } };
    return {
      rawId: buffer(credential.id),
      // biome-ignore lint/style/useNamingConvention: WebAuthn's own member name.
      response: { authenticatorData: buffer(ad), clientDataJSON: buffer(cd), signature: buffer(der) },
      getClientExtensionResults: () => (prf === undefined ? {} : { prf }),
    };
  }
}
