// The backend API spec's request vectors against the real backend: each `decode_request` case of the backend's routes (all but the edge's),
// with real credentials for the caller it names, through the same checks the backend runs on every request. A case HTTP can carry is sent
// over HTTP too, and must be answered alike. The crypto core checks the service signature, which its own service key makes as the edge does,
// as the key-release Worker does with its own key, or as the review page does with its own, naming no account (rule 180).
import { readFileSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath, vectorFilePaths } from "@sylo/vectors/vectors";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { bearer, devSignIn, type RawRequest, type SignedIn, startBackend, type TestBackend } from "../test/backend.ts";
import { realCore, serviceSigner } from "../test/core.ts";
import { type Signer, serviceRequest } from "../test/fake-requests.ts";
import { heldRequest, type Outcome } from "./pipeline.ts";

const repoRoot = new URL("../../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("backend-api", 1), repoRoot), "utf8"), "backend-api", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "backend (apps/api)";
const requests = file.cases.filter(
  (vector) => vector.operation === "decode_request" && !(vector.inputs.names().includes("server") && vector.inputs.text("server") === "edge"),
);

const cases = requests;

/** The codes of rule 10's steps that need no state: a case the spec accepts must be refused with none of them. */
const STATELESS = new Set([
  "invalid_request",
  "not_found",
  "too_large",
  "unauthenticated",
  "caller_not_allowed",
  "malformed",
  "intent_required",
  "activation_required",
  "proof_required",
]);
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "DELETE"]);

let backend: TestBackend;
let user: SignedIn;
let account: Uint8Array;
let sign: Signer;
let signKeyrelease: Signer;
let signReview: Signer;

beforeAll(async () => {
  // Every report the cases accept is stored twice, in memory and over HTTP: more than one user's day takes.
  // And every joiner's case comes from one source, with lookups that find nothing among them.
  backend = await startBackend({ core: await realCore(), feedbackPerDay: 1000, pairingLimits: { joinerPerMinute: 100_000, failedLookupsPerMinute: 100_000 } });
  sign = await serviceSigner(backend.serviceKey.seed);
  signKeyrelease = await serviceSigner(backend.keyreleaseKey.seed);
  signReview = await serviceSigner(backend.reviewKey.seed);
  // A genesis the crypto objects spec's vectors hold, which the real core verifies, posted under a sign-in naming its identity.
  const objects = parseVectorFile(
    vectorFilePaths("crypto-objects", 1).map((path) => readFileSync(new URL(path, repoRoot), "utf8")),
    "crypto-objects",
    1,
  );
  const genesis = objects.cases.find((vector) => vector.id === "chain-genesis");
  if (genesis === undefined || "error" in genesis) {
    throw new Error("the crypto objects spec's vectors hold no genesis");
  }
  const [head] = genesis.inputs.array("heads");
  const decoded = backend.core.decodeBundleHead(head as Uint8Array);
  user = await devSignIn(backend, "dev-test", { identity: decoded.ok ? decoded.identity : null });
  const posted = await backend.send({
    method: "POST",
    target: "/v1/bundle",
    headers: [bearer(user.token)],
    body: JSON.stringify({ head: encodeBase64url(head as Uint8Array) }),
  });
  expect(posted.status).toBe(200);
  account = genesis.expected.bytes("account");
});
afterAll(() => backend.close());

/** A body's text as bytes. Text a lone surrogate breaks is written as an encoder that doesn't check would write it (WTF-8): not UTF-8. */
function bodyBytes(text: string): Uint8Array {
  if (text.isWellFormed()) {
    return new TextEncoder().encode(text);
  }
  const bytes: number[] = [];
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    if (point >= 0xd800 && point <= 0xdfff) {
      bytes.push(0xe0 | (point >> 12), 0x80 | ((point >> 6) & 0x3f), 0x80 | (point & 0x3f));
    } else {
      bytes.push(...new TextEncoder().encode(char));
    }
  }
  return Uint8Array.from(bytes);
}

/** The case's body as bytes: its text, with `zeros` zero bytes in base64url for `$zeros` and `pad` spaces after it. */
function bodyOf(vector: VectorCase): Uint8Array | undefined {
  const { inputs } = vector;
  const has = (name: string): boolean => inputs.names().includes(name);
  if (!has("body")) {
    return undefined;
  }
  const zeros = has("zeros") ? encodeBase64url(new Uint8Array(inputs.integer("zeros"))) : "";
  const pad = has("pad") ? " ".repeat(inputs.integer("pad")) : "";
  return bodyBytes(`${inputs.text("body").replaceAll("$zeros", zeros)}${pad}`);
}

/** The case's request, with real credentials for the caller it names. */
function requestOf(vector: VectorCase): RawRequest {
  const { inputs } = vector;
  const optional = (name: string): string | undefined => (inputs.names().includes(name) ? inputs.text(name) : undefined);
  const body = bodyOf(vector);
  const method = inputs.text("method");
  const target = inputs.text("target");
  const credentials = inputs.text("credentials");
  const signs = ["signature", "both", "keyrelease", "review"].includes(credentials);
  const intent = optional("intent");
  const signed = signs
    ? (serviceRequest(
        backend,
        {
          method,
          target,
          ...signingFor(credentials),
          ...(body === undefined ? {} : { body }),
          ...(intent === undefined ? {} : { intent: Buffer.from(intent, "base64url") }),
        },
        signerFor(credentials),
      ).headers ?? [])
    : [];
  const named: [string, string | undefined][] = [
    ["sylo-intent", signs ? undefined : intent],
    ["sylo-activation", optional("activation")],
    ["sylo-activation-request", optional("activation_request")],
    ["sylo-receipt", optional("receipt")],
    ["sylo-proof", optional("proof")],
  ];
  const headers = [
    ...signed,
    ...(credentials === "bearer" || credentials === "both" ? [bearer(user.token)] : []),
    ...named.flatMap(([name, value]): [string, string][] => (value === undefined ? [] : [[name, value]])),
  ];
  return { method, target, headers, ...(body === undefined ? {} : { body }) };
}

/** The key and account a signed case names: the edge's for the user's account, the key-release Worker's, or the review page's for no account (rule 180). */
function signingFor(credentials: string): { readonly account: Uint8Array; readonly key?: string } {
  if (credentials === "review") {
    return { account: new Uint8Array(32), key: "review" };
  }
  return credentials === "keyrelease" ? { account, key: "keyrelease-1" } : { account };
}

function signerFor(credentials: string): Signer {
  if (credentials === "review") {
    return signReview;
  }
  return credentials === "keyrelease" ? signKeyrelease : sign;
}

/** A vector's value as plain data: objects for fields, arrays, and the rest as the loader reads them. */
function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(plain) : value;
}

function inMemory(request: RawRequest): Promise<Outcome> {
  const headers = new Map<string, string[]>();
  for (const [name, value] of request.headers ?? []) {
    headers.set(name.toLowerCase(), [...(headers.get(name.toLowerCase()) ?? []), value]);
  }
  const body = typeof request.body === "string" ? new TextEncoder().encode(request.body) : (request.body ?? new Uint8Array());
  return backend.check(heldRequest({ method: request.method, target: request.target, headers, body }));
}

// HTTP/1.1 carries an upper-case method of the parser's list and a printable ASCII target that starts with "/" and has no fragment.
function overHttp(request: RawRequest): boolean {
  return HTTP_METHODS.has(request.method) && /^\/[\x21-\x7e]*$/.test(request.target) && !request.target.includes("#");
}

describe("backend-api 1.4 requests, against the backend", () => {
  test.for(cases)("$id", async (vector) => {
    const request = requestOf(vector);
    const outcome = await inMemory(request);
    const code = typeof outcome.answer.body.error === "string" ? outcome.answer.body.error : undefined;
    if ("error" in vector) {
      expect(code).toBe(vector.error);
    } else {
      expect(outcome.route).toBe(vector.expected.text("route"));
      expect(STATELESS.has(code ?? "")).toBe(false);
      // What the backend's own bytes path decoded: the target, the query and the body as UTF-8 bytes, not a string.
      expect(outcome.decoded?.params).toEqual(plain(vector.expected.get("params")));
      if (!vector.inputs.names().includes("zeros")) {
        expect(outcome.decoded?.body).toEqual(plain(vector.expected.get("body")));
      }
    }
    if (overHttp(request)) {
      const answer = await backend.send({ ...requestOf(vector), ...(request.body === undefined ? {} : { body: request.body }) });
      expect([answer.status, answer.json?.error]).toEqual([outcome.answer.status, code]);
    }
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(cases.map((vector) => vector.id));
  });
});
