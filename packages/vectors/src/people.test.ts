// Checks the people spec's vectors (docs/specs/people/v1.md, rules 21 to 29) against a reference written here from the spec's text, with Node's own
// HKDF, HMAC and SHA-256: crypto/vectorgen/people.py writes the file (CI runs its `--check`), and this holds the bytes right apart from it.
// It is no runner of the spec and claims nothing: the crypto core runs the derivations and the join proof (crypto/vectors/coverage.json), and
// the link form's cases run against the shared link reader (invite-link.test.ts).
// From 1.4 the file also holds `peer_store`, the store-time checks of the route between two Sylos (rules 39 to 41): no keyed derivation, and an envelope's
// header only the crypto core reads, so those cases are checked where they run, against the code a person's Sylo runs (apps/edge/src/peer-store.test.ts).
import { createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseVectorFile, type VectorCase, type VectorFields, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("people", 1), repoRoot), "utf8"), "people", 1);

/** The two claims files (specs README, Running the vectors): the entries this spec's cases may sit in. */
interface CoverageEntries {
  readonly claims: readonly { readonly spec: string; readonly operations: readonly string[] }[];
  readonly pending: readonly { readonly spec: string; readonly operation: string; readonly package: string }[];
}
const claimsFiles = ["crypto/vectors/coverage.json", "packages/vectors/coverage.json"].map(
  (path) => JSON.parse(readFileSync(new URL(path, repoRoot), "utf8")) as CoverageEntries,
);

const ID_BYTES = 16;
const SECRET_BYTES = 32;
const ACCOUNT_BYTES = 32;
const MAC_BYTES = 32;

class Refused extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

function require(condition: boolean, code: string): void {
  if (!condition) {
    throw new Refused(code);
  }
}

/** A CBOR head (the crypto objects spec's rule 4), for the lengths a tagged input here can have. */
function head(major: number, length: number): Uint8Array {
  if (length < 24) {
    return Uint8Array.of((major << 5) | length);
  }
  if (length < 256) {
    return Uint8Array.of((major << 5) | 24, length);
  }
  throw new RangeError("longer than any item of an invite's tagged inputs");
}

/** T(tag, ...items): CBOR of the array of the tag and the byte strings (the crypto objects spec's rule 10). */
function tagged(tag: string, ...items: readonly Uint8Array[]): Uint8Array {
  const text = new TextEncoder().encode(tag);
  return Buffer.concat([head(4, items.length + 1), head(3, text.length), text, ...items.flatMap((item) => [head(2, item.length), item])]);
}

const hkdf = (ikm: Uint8Array, info: Uint8Array): Uint8Array => new Uint8Array(hkdfSync("sha256", ikm, new Uint8Array(0), info, 32));
const sha256 = (data: Uint8Array): Uint8Array => new Uint8Array(createHash("sha256").update(data).digest());
const b64u = (data: Uint8Array): string => Buffer.from(data).toString("base64url");

function fromB64u(text: string, size: number): Uint8Array {
  require(/^[A-Za-z0-9_-]*$/u.test(text) && text.length === Math.ceil((size * 8) / 6), "malformed_invite");
  const bytes = new Uint8Array(Buffer.from(text, "base64url"));
  require(bytes.length === size && b64u(bytes) === text, "malformed_invite");
  return bytes;
}

function sizes(secret: Uint8Array, inviter: Uint8Array, invite: Uint8Array, redeemer?: Uint8Array): void {
  require(secret.length === SECRET_BYTES && inviter.length === ACCOUNT_BYTES && invite.length === ID_BYTES, "malformed_invite");
  require(redeemer === undefined || redeemer.length === ACCOUNT_BYTES, "malformed_invite");
}

/** Rule 25 and 26: the lookup key, the lookup the backend keeps, and the MAC key, each bound to the inviter and the id. */
function inviteKeys(secret: Uint8Array, inviter: Uint8Array, invite: Uint8Array): Record<string, Uint8Array> {
  sizes(secret, inviter, invite);
  const lookupKey = hkdf(secret, tagged("sylo/v1/invite-lookup", inviter, invite));
  return {
    lookup_key: lookupKey,
    lookup: sha256(tagged("sylo/v1/invite-lookup-hash", lookupKey)),
    mac_key: hkdf(secret, tagged("sylo/v1/invite-mac", inviter, invite)),
  };
}

/** Rule 28: HMAC-SHA-256 under the MAC key over T("sylo/v1/invite-join", inviter, id, redeemer). */
function joinProof(secret: Uint8Array, inviter: Uint8Array, invite: Uint8Array, redeemer: Uint8Array): Uint8Array {
  sizes(secret, inviter, invite, redeemer);
  const macKey = inviteKeys(secret, inviter, invite).mac_key ?? new Uint8Array(0);
  return new Uint8Array(
    createHmac("sha256", macKey)
      .update(tagged("sylo/v1/invite-join", inviter, invite, redeemer))
      .digest(),
  );
}

/** Rule 22: the link form. */
function writeLink(host: string, invite: Uint8Array, secret: Uint8Array, inviter: Uint8Array): string {
  sizes(secret, inviter, invite);
  return `https://${host}/i#1.${b64u(invite)}.${b64u(secret)}.${b64u(inviter)}`;
}

/** Rule 23: reading a link, given the build's link host. */
function readLink(url: string, host: string): Record<string, string | Uint8Array> {
  if (url.startsWith(`https://${host}/g#`)) {
    throw new Refused("groups_not_yet");
  }
  const form = `https://${host}/i#`;
  require(url.startsWith(form), "not_an_invite_link");
  const parts = url.slice(form.length).split(".");
  const version = parts[0] ?? "";
  if (/^[1-9][0-9]{0,8}$/u.test(version) && version !== "1") {
    throw new Refused("unknown_invite_version");
  }
  require(version === "1" && parts.length === 4, "malformed_invite");
  return {
    kind: "person",
    invite: fromB64u(parts[1] ?? "", ID_BYTES),
    secret: fromB64u(parts[2] ?? "", SECRET_BYTES),
    inviter: fromB64u(parts[3] ?? "", ACCOUNT_BYTES),
  };
}

function run(vector: VectorCase): Record<string, string | boolean | Uint8Array> {
  const inputs: VectorFields = vector.inputs;
  switch (vector.operation) {
    case "write_invite_link":
      return { url: writeLink(inputs.text("host"), inputs.bytes("invite"), inputs.bytes("secret"), inputs.bytes("inviter")) };
    case "read_invite_link":
      return readLink(inputs.text("url"), inputs.text("link_host"));
    case "invite_keys":
      return inviteKeys(inputs.bytes("secret"), inputs.bytes("inviter"), inputs.bytes("invite"));
    case "join_proof":
      return { mac: joinProof(inputs.bytes("secret"), inputs.bytes("inviter"), inputs.bytes("invite"), inputs.bytes("redeemer")) };
    case "check_join_proof": {
      const expected = joinProof(inputs.bytes("secret"), inputs.bytes("inviter"), inputs.bytes("invite"), inputs.bytes("redeemer"));
      const mac = inputs.bytes("mac");
      require(mac.length === MAC_BYTES && timingSafeEqual(expected, mac), "bad_join_proof");
      return { valid: true };
    }
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

/** The cases this reference checks: every operation but `peer_store`, which the edge's runner holds to the code that runs it. */
const checked = file.cases.filter((vector) => vector.operation !== "peer_store");

describe(`people ${file.version.major}.${file.version.minor}`, () => {
  test.for(checked)("$id", (vector) => {
    if ("error" in vector) {
      expect(() => run(vector)).toThrow(new Refused(vector.error));
      return;
    }
    const result = run(vector);
    expect(Object.keys(result).sort()).toEqual(vector.expected.names());
    for (const name of vector.expected.names()) {
      expect(result[name], name).toEqual(vector.expected.get(name));
    }
  });

  test("the reference's HKDF is RFC 5869's with no salt (its test case 3)", () => {
    const okm = Buffer.from(hkdfSync("sha256", new Uint8Array(22).fill(0x0b), new Uint8Array(0), new Uint8Array(0), 42)).toString("hex");
    // biome-ignore lint/security/noSecrets: RFC 5869's published output, which only looks random.
    expect(okm).toBe("8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8");
  });

  test("an edited inviter derives another lookup, so the backend finds no invite for it", () => {
    const keys = file.cases.filter((vector) => vector.operation === "invite_keys" && "expected" in vector);
    const lookups = keys.map((vector) => ("expected" in vector ? b64u(vector.expected.bytes("lookup")) : ""));
    expect(new Set(lookups).size).toBe(lookups.length);
  });

  test("each operation is claimed by a runner or waits for a named package, so none is left out of the coverage files", () => {
    const named = new Set(
      claimsFiles.flatMap((claims) => [
        ...claims.claims.filter((claim) => claim.spec === "people").flatMap((claim) => claim.operations),
        ...claims.pending.filter((entry) => entry.spec === "people" && entry.package !== "").map((entry) => entry.operation),
      ]),
    );
    expect([...new Set(file.cases.map((vector) => vector.operation))].filter((operation) => !named.has(operation))).toEqual([]);
  });
});
