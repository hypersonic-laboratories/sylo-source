// Runs the backend API's vectors that need no key and no CBOR against @sylo/protocol/api. The signing, verifying, context, Unlock Log
// and restore hand-off cases are the Rust core's; this file checks that every case names one of the spec's operations and codes.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { type HeldPairing, type PairingStep, pairingStep } from "@sylo/protocol/api/pairing";
import {
  apiErrorCodes,
  decodeEdgeRequest,
  decodeRequest,
  logErrorCodes,
  type RequestCredentials,
  readerErrorCodes,
  restoreErrorCodes,
} from "@sylo/protocol/api/routes";
import {
  authorizeBlobRead,
  authorizeRead,
  authorizeWrite,
  type ChangesetState,
  checkActivationReceipt,
  checkActivationRequest,
  checkChangeset,
  checkEnvelope,
  checkRewrap,
  type Decoded,
  type EpochEntry,
  type Header,
  headPush,
  type KeptRequest,
  logEpoch,
  type ReaderEpoch,
  type RequestedAddress,
  type RestoredBlob,
  readerContext,
  readerEpoch,
  replay,
  restoreUse,
  syloEpochs,
  type WritableEpoch,
  type WriteChange,
  writableEpochs,
} from "@sylo/protocol/api/rules";
import { serviceString } from "@sylo/protocol/api/service";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("backend-api", 1), repoRoot), "utf8"), "backend-api", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "backend API rules (TypeScript)";

const CORE_OPERATIONS = [
  "sign_request",
  "verify_request",
  "context",
  "log_hash",
  "log_pin_input",
  "log_pin_signed",
  "verify_log",
  "handoff_input",
  "verify_handoff",
  "place_input",
  "verify_place",
];
const CHECKS: Readonly<Record<string, (vector: VectorCase) => void>> = {
  service_string: checkServiceString,
  decode_request: checkDecodeRequest,
  check_activation: checkCheckActivation,
  check_changeset: checkCheckChangeset,
  reader_epoch: checkReaderEpoch,
  sylo_epochs: checkSyloEpochs,
  head_push: checkHeadPush,
  reader_context: checkReaderContext,
  restore_use: checkRestoreUse,
  replay: checkReplay,
  authorize_read: checkAuthorizeRead,
  authorize_write: checkAuthorizeWrite,
  writable_epochs: checkWritableEpochs,
  log_epoch: checkLogEpoch,
  check_envelope: checkCheckEnvelope,
  check_rewrap: checkCheckRewrap,
  pairing_step: checkPairingStep,
};
const CODES = new Set<string>([...apiErrorCodes, ...logErrorCodes, ...readerErrorCodes, ...restoreErrorCodes]);

describe(`backend-api ${file.version.major}.${file.version.minor}`, () => {
  test.for(file.cases.filter((vector) => Object.hasOwn(CHECKS, vector.operation)))("$id", (vector) => {
    CHECKS[vector.operation]?.(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(file.cases.filter((vector) => Object.hasOwn(CHECKS, vector.operation)).map((vector) => vector.id));
  });

  test("names only the spec's operations and error codes, and has cases for every operation", () => {
    expect(new Set(file.cases.map((vector) => vector.operation))).toEqual(new Set([...Object.keys(CHECKS), ...CORE_OPERATIONS]));
    for (const vector of file.cases) {
      if ("error" in vector) {
        expect(CODES).toContain(vector.error);
      }
    }
  });
});

function expectOutcome(vector: VectorCase, result: { readonly ok: boolean; readonly code?: string }, expected: () => void): void {
  if ("error" in vector) {
    expect(result).toEqual({ ok: false, code: vector.error });
  } else {
    expect(result.ok).toBe(true);
    expected();
  }
}

function checkServiceString(vector: VectorCase): void {
  const { inputs } = vector;
  const intent = inputs.text("intent");
  const text = serviceString({
    env: inputs.text("env"),
    key: inputs.text("key"),
    method: inputs.text("method"),
    target: inputs.text("target"),
    account: inputs.text("account"),
    intent: intent === "" ? undefined : intent,
    time: inputs.text("time"),
    nonce: inputs.text("nonce"),
    bodyDigest: encodeBase64url(createHash("sha256").update(inputs.bytes("body")).digest()),
  });
  if ("error" in vector) {
    throw new Error("service_string never fails");
  }
  expect(text).toBe(vector.expected.text("string"));
}

function checkDecodeRequest(vector: VectorCase): void {
  const { inputs } = vector;
  const has = (name: string) => inputs.names().includes(name);
  let body = has("body") ? inputs.text("body") : undefined;
  if (body !== undefined && has("zeros")) {
    body = body.replaceAll("$zeros", encodeBase64url(new Uint8Array(inputs.integer("zeros"))));
  }
  if (body !== undefined && has("pad")) {
    body += " ".repeat(inputs.integer("pad"));
  }
  const optional = (name: string) => (has(name) ? inputs.text(name) : undefined);
  const request = { credentials: inputs.text("credentials") as RequestCredentials, method: inputs.text("method"), target: inputs.text("target"), body };
  const headers = {
    intent: optional("intent"),
    activation: optional("activation"),
    activationRequest: optional("activation_request"),
    receipt: optional("receipt"),
    proof: optional("proof"),
  };
  const result = optional("server") === "edge" ? decodeEdgeRequest(request) : decodeRequest({ ...request, ...headers });
  expectOutcome(vector, result, () => {
    if (result.ok && "expected" in vector) {
      expect(result.route.name).toBe(vector.expected.text("route"));
      expect(result.params).toEqual(plain(vector.expected.get("params")));
      if (!has("zeros")) {
        expect(result.body).toEqual(plain(vector.expected.get("body")));
      }
    }
  });
}

function checkPairingStep(vector: VectorCase): void {
  const { inputs } = vector;
  const has = (name: string) => inputs.names().includes(name);
  const pairing = inputs.get("pairing");
  const step = {
    route: inputs.text("route"),
    caller: inputs.text("caller"),
    pairing: pairing === null ? null : (plain(pairing) as Omit<HeldPairing, "approved"> & { readonly approved?: number }),
    now: inputs.integer("now"),
    share: inputs.boolean("share"),
    same: inputs.boolean("same"),
    ...(has("exp") ? { exp: inputs.integer("exp") } : {}),
    ...(has("kind") ? { kind: inputs.text("kind") } : {}),
  };
  const held = step.pairing === null ? null : { ...step.pairing, approved: step.pairing.approved ?? null };
  const result = pairingStep({ ...step, pairing: held } as PairingStep);
  expectOutcome(vector, result, () => {
    if ("expected" in vector) {
      expect(result).toEqual({ ok: true, state: vector.expected.text("state"), answered: vector.expected.boolean("answered") });
    }
  });
}

function checkCheckActivation(vector: VectorCase): void {
  const { inputs } = vector;
  const receipt = checkActivationReceipt({ kind: inputs.text("kind"), receipt: inputs.boolean("receipt") });
  const result = receipt.ok
    ? checkActivationRequest({ time: inputs.text("time"), nonce: inputs.text("nonce") }, { at: inputs.integer("at"), nonce: inputs.bytes("request_nonce") })
    : receipt;
  expectOutcome(vector, result, () => {
    if ("expected" in vector) {
      expect(vector.expected.boolean("accepted")).toBe(true);
    }
  });
}

function checkCheckChangeset(vector: VectorCase): void {
  const { inputs } = vector;
  const state = {
    caller: inputs.text("caller"),
    replay: inputs.text("replay"),
    granted: scopePairs(inputs.array("granted")),
    changes: plain(inputs.get("changes")),
    stored: plain(inputs.get("stored")),
    writable: plain(inputs.get("writable")),
    quotaLeft: inputs.integer("quota_left"),
    recordsLeft: inputs.integer("records_left"),
    logAvailable: inputs.boolean("log_available"),
  } as ChangesetState;
  const result = checkChangeset(state);
  expectOutcome(vector, result, () => {
    if ("expected" in vector) {
      expect(result).toEqual({ ok: true, replayed: vector.expected.boolean("replayed"), logged: vector.expected.boolean("logged") });
    }
  });
}

function checkReplay(vector: VectorCase): void {
  const { inputs } = vector;
  const kept = inputs.get("kept");
  const result = replay(kept === null ? null : (plain(kept) as KeptRequest), { target: inputs.text("target"), body: inputs.bytes("body") });
  expectOutcome(vector, result, () => {
    if (result.ok && "expected" in vector) {
      expect(result.replayed).toBe(vector.expected.boolean("replayed"));
    }
  });
}

function checkRestoreUse(vector: VectorCase): void {
  const { inputs } = vector;
  if ("error" in vector) {
    throw new Error("restore_use never fails");
  }
  const blob = { id: inputs.text("id"), scope: inputs.text("scope"), digest: inputs.bytes("digest") };
  const use = restoreUse(blob, plain(inputs.get("handoff")) as RestoredBlob[], plain(inputs.get("named")) as { id: string; scope: string }[]);
  expect(use).toBe(vector.expected.text("use"));
}

function checkReaderContext(vector: VectorCase): void {
  const { inputs } = vector;
  const answer = plain(inputs.get("answer")) as { scope: string; kind: string; id: string; version: number };
  const result = readerContext(plain(inputs.get("request")) as RequestedAddress, answer);
  expectOutcome(vector, result, () => {
    if (result.ok && "expected" in vector) {
      expect(result.context).toEqual(plain(vector.expected.get("context")));
    }
  });
}

function checkReaderEpoch(vector: VectorCase): void {
  const { inputs } = vector;
  const header = plain(inputs.get("header")) as { kid: Uint8Array; kem: number };
  const has = (name: string) => inputs.names().includes(name);
  const dropped = has("dropped") ? (plain(inputs.get("dropped")) as ReaderEpoch[]) : [];
  const since = has("dropped") || has("use") ? { dropped, use: (has("use") ? inputs.text("use") : "read") as "read" | "restored" | "log" } : undefined;
  const result = readerEpoch(header, inputs.text("scope"), plain(inputs.get("epochs")) as ReaderEpoch[], since);
  expectOutcome(vector, result, () => {
    if ("expected" in vector) {
      expect(result).toEqual({ ok: true, epoch: vector.expected.integer("epoch") });
    }
  });
}

function checkHeadPush(vector: VectorCase): void {
  const { inputs } = vector;
  if ("error" in vector) {
    throw new Error("head_push never fails");
  }
  const answer = inputs.get("answer");
  const next = headPush({
    answer: typeof answer === "string" ? answer : null,
    chain: inputs.text("chain") as "own" | "other" | "none",
    waited: inputs.integer("waited"),
  });
  expect(next).toEqual({ push: vector.expected.boolean("push"), resign: vector.expected.boolean("resign"), tell: vector.expected.boolean("tell") });
}

function checkSyloEpochs(vector: VectorCase): void {
  const { inputs } = vector;
  if ("error" in vector) {
    throw new Error("sylo_epochs never fails");
  }
  const epochs = syloEpochs(plain(inputs.get("released")) as ReaderEpoch[], plain(inputs.get("pinned")) as ReaderEpoch[]);
  expect(epochs).toEqual(plain(vector.expected.get("epochs")));
}

function checkAuthorizeRead(vector: VectorCase): void {
  const { inputs } = vector;
  const grant = { scopes: scopePairs(inputs.array("granted")), reads: inputs.integer("reads"), used: inputs.integer("used") };
  const epochs = inputs.array("epochs").map((epoch) => (epoch === null ? null : (epoch as number)));
  const blob = inputs.names().includes("blob") && inputs.boolean("blob");
  const result = blob ? authorizeBlobRead(grant, inputs.text("scope"), epochs[0] ?? null) : authorizeRead(grant, inputs.text("scope"), epochs);
  expectOutcome(vector, result, () => {
    if ("expected" in vector) {
      expect(result).toEqual({ ok: true, served: plain(vector.expected.get("served")), used: vector.expected.integer("used") });
    }
  });
}

function checkAuthorizeWrite(vector: VectorCase): void {
  const { inputs } = vector;
  const changes = inputs.array("changes").map((value) => plain(value) as WriteChange);
  const result = authorizeWrite({ scopes: scopePairs(inputs.array("granted")) }, changes);
  expectOutcome(vector, result, () => {
    if ("expected" in vector) {
      expect(vector.expected.boolean("allowed")).toBe(true);
    }
  });
}

function checkWritableEpochs(vector: VectorCase): void {
  const { inputs } = vector;
  if ("error" in vector) {
    throw new Error("writable_epochs never fails");
  }
  expect(writableEpochs(epochEntries(inputs), inputs.text("scope"), inputs.integer("now"))).toEqual(plain(vector.expected.get("epochs")));
}

function checkLogEpoch(vector: VectorCase): void {
  const result = logEpoch(epochEntries(vector.inputs), vector.inputs.integer("now"));
  expectOutcome(vector, result, () => {
    if ("expected" in vector) {
      expect(result).toEqual({ ok: true, epoch: vector.expected.integer("epoch") });
    }
  });
}

function checkCheckEnvelope(vector: VectorCase): void {
  const { inputs } = vector;
  const result = checkEnvelope(plain(inputs.get("header")) as Header, plain(inputs.get("context")) as Decoded, writable(inputs));
  expectOutcome(vector, result, () => {
    if ("expected" in vector) {
      expect(vector.expected.boolean("accepted")).toBe(true);
    }
  });
}

function checkCheckRewrap(vector: VectorCase): void {
  const { inputs } = vector;
  const storedEpoch = inputs.get("stored_epoch");
  const epoch = typeof storedEpoch === "number" ? storedEpoch : null;
  const result = checkRewrap(plain(inputs.get("stored")) as Header, plain(inputs.get("header")) as Header, epoch, writable(inputs));
  expectOutcome(vector, result, () => {
    if ("expected" in vector) {
      expect(vector.expected.boolean("accepted")).toBe(true);
    }
  });
}

function scopePairs(values: readonly VectorValue[]): { scope: string; epoch: number }[] {
  return values.map((value) => {
    const fields = value as VectorFields;
    return { scope: fields.text("scope"), epoch: fields.integer("epoch") };
  });
}

function epochEntries(inputs: VectorFields): EpochEntry[] {
  return inputs.array("entries").map((value) => plain(value) as EpochEntry);
}

function writable(inputs: VectorFields): WritableEpoch[] {
  return inputs.array("writable").map((value) => plain(value) as WritableEpoch);
}

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(plain) : value;
}
