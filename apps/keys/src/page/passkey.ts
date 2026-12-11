// The passkey's ceremonies (crypto objects rules 247, 249 and 252): the options the page gives WebAuthn, and what it reads from the answers.
// Registration makes a discoverable ES256 credential on the platform authenticator for the key page's relying party id, with user
// verification required and the PRF extension evaluated over the `unlock` salt alone (one salt: both purposes' keys come from that one
// output). Unlocking asks for an assertion with no credential named, since the credential id itself is sealed under the PRF output; the page
// then checks the one it gets is the device's.

/** The COSE algorithm ES256. */
const ES256 = -7;
/** How long the browser waits for the person. */
const TIMEOUT_MS = 120_000;
/** A P-256 public key's SubjectPublicKeyInfo up to its point, which `getPublicKey` gives: the point's 65 bytes follow. */
const P256_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);
const POINT_LEN = 65;
const PRF_LEN = 32;
/** The flags byte's bits (WebAuthn's authenticator data, after the 32-byte rpIdHash). */
const UP = 0x01;
const UV = 0x04;
const BE = 0x08;
const BS = 0x10;

/** The person's name for the credential in their passkey list: no account, address or name of theirs. */
export const CREDENTIAL_NAME = "Sylo on this computer";

/** What the page asks of `navigator.credentials`: `create` and `get`, each with its WebAuthn options. */
export interface Passkeys {
  create(options: PublicKeyCredentialCreationOptions): Promise<unknown>;
  get(options: PublicKeyCredentialRequestOptions): Promise<unknown>;
}

/** The flags an answer's authenticator data carries. */
export interface Flags {
  readonly up: boolean;
  readonly uv: boolean;
  readonly be: boolean;
  readonly bs: boolean;
}

/** Bytes WebAuthn takes: over an ArrayBuffer of their own. */
export type Bytes = Uint8Array<ArrayBuffer>;

function prfInput(salt: Bytes): AuthenticationExtensionsClientInputs {
  return { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs;
}

/** The options of a registration: a fresh random user handle, which names nobody (not the device's id), and the PRF over the one salt. */
export function creationOptions(input: {
  readonly rpId: string;
  readonly handle: Bytes;
  readonly challenge: Bytes;
  readonly salt: Bytes;
}): PublicKeyCredentialCreationOptions {
  return {
    rp: { id: input.rpId, name: "Sylo" },
    user: { id: input.handle, name: CREDENTIAL_NAME, displayName: CREDENTIAL_NAME },
    challenge: input.challenge,
    pubKeyCredParams: [{ type: "public-key", alg: ES256 }],
    authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "required", requireResidentKey: true, userVerification: "required" },
    attestation: "none",
    timeout: TIMEOUT_MS,
    extensions: prfInput(input.salt),
  };
}

/** The options of an assertion (rule 252, one salt): the PRF's `eval.first` alone, over the `unlock` salt. `allow` names the credential when
 * the page knows it (the join's confirmation); an unlock names none, since the credential id is sealed until the PRF output opens it. */
export function assertionOptions(input: {
  readonly rpId: string;
  readonly challenge: Bytes;
  readonly salt: Bytes;
  readonly allow?: readonly Bytes[];
}): PublicKeyCredentialRequestOptions {
  return {
    rpId: input.rpId,
    challenge: input.challenge,
    allowCredentials: (input.allow ?? []).map((id) => ({ type: "public-key" as const, id })),
    userVerification: "required",
    timeout: TIMEOUT_MS,
    extensions: prfInput(input.salt),
  };
}

function call(target: unknown, name: string): unknown {
  const method: unknown = typeof target === "object" && target !== null ? Reflect.get(target, name) : undefined;
  return typeof method === "function" ? Reflect.apply(method, target, []) : undefined;
}

export function buffer(value: unknown): Uint8Array | undefined {
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value.slice(0));
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength));
  }
  return undefined;
}

function flagsOf(authenticatorData: Uint8Array | undefined): Flags | undefined {
  const byte = authenticatorData?.[32];
  if (authenticatorData === undefined || authenticatorData.length < 37 || byte === undefined) {
    return undefined;
  }
  return { up: (byte & UP) !== 0, uv: (byte & UV) !== 0, be: (byte & BE) !== 0, bs: (byte & BS) !== 0 };
}

/** The PRF's first output from an answer's client extension results, when it gave one of 32 bytes. */
function prfFirst(credential: unknown): { readonly enabled: boolean; readonly first?: Uint8Array } {
  const results = call(credential, "getClientExtensionResults");
  const prf: unknown = typeof results === "object" && results !== null ? Reflect.get(results, "prf") : undefined;
  if (typeof prf !== "object" || prf === null) {
    return { enabled: false };
  }
  const outputs: unknown = Reflect.get(prf, "results");
  const first = typeof outputs === "object" && outputs !== null ? buffer(Reflect.get(outputs, "first")) : undefined;
  const enabled = Reflect.get(prf, "enabled") === true || first !== undefined;
  return first?.length === PRF_LEN ? { enabled, first } : { enabled };
}

export type Refusal = { readonly refused: "no_prf" | "not_verified" | "bad_credential" };

/** What a registration made: the credential's id, its public key as rule 15 writes it, its flags, and the PRF output when the browser
 * evaluated it at creation (some evaluate it only at an assertion). */
export interface Created {
  readonly credentialId: Uint8Array;
  readonly pk: Uint8Array;
  readonly flags: Flags;
  readonly prf?: Uint8Array;
}

/** Reads a registration's answer. `bad_credential` for one that isn't an ES256 credential with readable authenticator data; `not_verified`
 * for one made without user presence and verification; `no_prf` where the authenticator has no PRF (rule 252: no web device here). */
export function readCreation(credential: unknown): Created | Refusal {
  const response: unknown = typeof credential === "object" && credential !== null ? Reflect.get(credential, "response") : undefined;
  const credentialId = buffer(typeof credential === "object" && credential !== null ? Reflect.get(credential, "rawId") : undefined);
  const spki = buffer(call(response, "getPublicKey"));
  const flags = flagsOf(buffer(call(response, "getAuthenticatorData")));
  // biome-ignore lint/security/noSecrets: a WebAuthn method's name.
  const algorithm = call(response, "getPublicKeyAlgorithm");
  if (credentialId === undefined || credentialId.length === 0 || algorithm !== ES256 || flags === undefined) {
    return { refused: "bad_credential" };
  }
  if (spki?.length !== P256_SPKI_PREFIX.length + POINT_LEN || P256_SPKI_PREFIX.some((byte, i) => spki[i] !== byte)) {
    return { refused: "bad_credential" };
  }
  if (!flags.up || !flags.uv) {
    return { refused: "not_verified" };
  }
  const prf = prfFirst(credential);
  if (!prf.enabled) {
    return { refused: "no_prf" };
  }
  const pk = spki.slice(P256_SPKI_PREFIX.length);
  return prf.first === undefined ? { credentialId, pk, flags } : { credentialId, pk, flags, prf: prf.first };
}

/** What an assertion gave: the credential's id, the PRF output, and the signature over the challenge (raw r and s, 32 bytes each) with the
 * authenticator data and client data it covers. */
export interface Asserted {
  readonly credentialId: Uint8Array;
  readonly prf: Uint8Array;
  readonly flags: Flags;
  readonly sig: Uint8Array;
  readonly ad: Uint8Array;
  readonly cd: Uint8Array;
}

/** An ECDSA signature in DER (WebAuthn's form) as raw r and s of 32 bytes each, or undefined when it isn't a P-256 signature's DER. */
export function rawSignature(der: Uint8Array): Uint8Array | undefined {
  let at = 0;
  const next = (): number | undefined => der[at++];
  if (next() !== 0x30) {
    return undefined;
  }
  const total = next();
  if (total === undefined || total !== der.length - 2) {
    return undefined;
  }
  const raw = new Uint8Array(64);
  for (const half of [0, 32]) {
    if (next() !== 0x02) {
      return undefined;
    }
    let length = next();
    if (length === undefined || length === 0 || at + length > der.length) {
      return undefined;
    }
    let start = at;
    while (length > 32 && der[start] === 0) {
      start += 1;
      length -= 1;
    }
    if (length > 32) {
      return undefined;
    }
    raw.set(der.subarray(start, start + length), half + 32 - length);
    at = start + length;
  }
  return at === der.length ? raw : undefined;
}

/** Reads an assertion's answer: `not_verified` without UP and UV, `no_prf` without a 32-byte PRF output, `bad_credential` for the rest. */
export function readAssertion(credential: unknown): Asserted | Refusal {
  const response: unknown = typeof credential === "object" && credential !== null ? Reflect.get(credential, "response") : undefined;
  const field = (name: string): Uint8Array | undefined => buffer(typeof response === "object" && response !== null ? Reflect.get(response, name) : undefined);
  const credentialId = buffer(typeof credential === "object" && credential !== null ? Reflect.get(credential, "rawId") : undefined);
  const ad = field("authenticatorData");
  const cd = field("clientDataJSON");
  const der = field("signature");
  const flags = flagsOf(ad);
  const sig = der === undefined ? undefined : rawSignature(der);
  if (credentialId === undefined || credentialId.length === 0 || ad === undefined || cd === undefined || sig === undefined || flags === undefined) {
    return { refused: "bad_credential" };
  }
  if (!flags.up || !flags.uv) {
    return { refused: "not_verified" };
  }
  const prf = prfFirst(credential).first;
  return prf === undefined ? { refused: "no_prf" } : { credentialId, prf, flags, sig, ad, cd };
}
