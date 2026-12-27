// What the check app runs on a phone, through @sylo/crypto-mobile's native instances: every vector case of the operations the core
// implements, through the test build's dispatcher, and a phone's flow, from a new account to reading back what your Sylo sealed.

import type { Result, SyloCrypto, TapeMap, TapeValue } from "@sylo/crypto";
import { createSyloCrypto } from "@sylo/crypto-mobile";
import backendApi from "../../../docs/specs/backend-api/v1.vectors.json";
import cryptoObjectsPart2 from "../../../docs/specs/crypto-objects/v1.part2.vectors.json";
import cryptoObjectsPart3 from "../../../docs/specs/crypto-objects/v1.part3.vectors.json";
import cryptoObjects from "../../../docs/specs/crypto-objects/v1.vectors.json";
import cryptoObjectsGroups from "../../../docs/specs/crypto-objects-groups/v1.vectors.json";
import cryptoObjectsLock from "../../../docs/specs/crypto-objects-lock/v1.vectors.json";
import cryptoObjectsMade from "../../../docs/specs/crypto-objects-made/v1.vectors.json";
import cryptoObjectsPeers from "../../../docs/specs/crypto-objects-peers/v1.vectors.json";
import cryptoObjectsRotate from "../../../docs/specs/crypto-objects-rotate/v1.vectors.json";
import cryptoObjectsServer from "../../../docs/specs/crypto-objects-server/v1.vectors.json";
import cryptoObjectsTalk from "../../../docs/specs/crypto-objects-talk/v1.vectors.json";
import { OPERATIONS } from "./operations.ts";

/** How a run went: the cases that passed, and each failure by case id. */
export interface Report {
  readonly passed: number;
  readonly failed: readonly string[];
}

type Json = null | boolean | number | string | readonly Json[] | { readonly [name: string]: Json };

/** A case of a vector file, as Metro bundles the file: parsed already. */
interface VectorCase {
  readonly id: string;
  readonly operation: string;
  readonly inputs: Json;
  readonly expected?: Json;
  readonly error?: string;
}

// @sylo/vectors' parser can't run on Hermes, whose JSON.parse gives no number sources; the files' format is checked where it can run (Node's
// tests and the Rust loader), so this only reads the values. Bytes are written {"hex": "..."}; members go on the tape in name order, as there.
// A file written in parts is given as its parts in order.
function cases(file: unknown): readonly VectorCase[] {
  const parts = (Array.isArray(file) ? file : [file]) as readonly { readonly cases: readonly VectorCase[] }[];
  return parts.flatMap((part) => part.cases);
}

function tape(value: Json): TapeValue {
  if (Array.isArray(value)) {
    return (value as readonly Json[]).map(tape);
  }
  if (value === null || typeof value !== "object") {
    return value as TapeValue;
  }
  const members = value as { readonly [name: string]: Json };
  const names = Object.keys(members).sort();
  if (names.length === 1 && names[0] === "hex") {
    return bytes(members.hex as string);
  }
  return Object.fromEntries(names.map((name) => [name, tape(members[name] as Json)]));
}

function fields(value: Json | undefined): TapeMap {
  const map = tape(value ?? null);
  if (map === null || typeof map !== "object" || Array.isArray(map) || map instanceof Uint8Array) {
    throw new Error("a case's inputs and outputs are objects");
  }
  return map as TapeMap;
}

function bytes(hex: string): Uint8Array {
  return Uint8Array.from({ length: hex.length / 2 }, (_, at) => Number.parseInt(hex.slice(2 * at, 2 * at + 2), 16));
}

/** Whether two tape values are the same, bytes compared byte by byte. */
function same(left: TapeValue | undefined, right: TapeValue | undefined): boolean {
  if (left instanceof Uint8Array || right instanceof Uint8Array) {
    return left instanceof Uint8Array && right instanceof Uint8Array && left.length === right.length && left.every((byte, at) => byte === right[at]);
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    const [items, others] = [left as readonly TapeValue[], right as readonly TapeValue[]];
    return Array.isArray(left) && Array.isArray(right) && items.length === others.length && items.every((item, at) => same(item, others[at]));
  }
  if (left !== null && right !== null && typeof left === "object" && typeof right === "object") {
    const [members, others] = [left as TapeMap, right as TapeMap];
    const names = Object.keys(members);
    return names.length === Object.keys(others).length && names.every((name) => same(members[name], others[name]));
  }
  return left === right;
}

function passes(crypto: SyloCrypto, spec: string, vector: VectorCase): boolean {
  const result = crypto.runVector(spec, vector.operation, fields(vector.inputs));
  if (vector.error !== undefined) {
    return !result.ok && result.code === vector.error;
  }
  return result.ok && same(result.outputs, fields(vector.expected));
}

/** Every case of the operations the core implements, of both specs, through one instance of the test build. */
export function runVectors(): Report {
  const crypto = createSyloCrypto({ environment: "local", allowTestInputs: true });
  let passed = 0;
  const failed: string[] = [];
  for (const [spec, json] of [
    ["crypto-objects", [cryptoObjects, cryptoObjectsPart2, cryptoObjectsPart3]],
    ["crypto-objects-lock", cryptoObjectsLock],
    ["crypto-objects-rotate", cryptoObjectsRotate],
    ["crypto-objects-peers", cryptoObjectsPeers],
    ["crypto-objects-made", cryptoObjectsMade],
    ["crypto-objects-server", cryptoObjectsServer],
    ["crypto-objects-talk", cryptoObjectsTalk],
    ["crypto-objects-groups", cryptoObjectsGroups],
    ["backend-api", backendApi],
  ] as const) {
    const ours: readonly string[] = OPERATIONS[spec];
    for (const vector of cases(json).filter((each) => ours.includes(each.operation))) {
      if (passes(crypto, spec, vector)) {
        passed += 1;
      } else {
        failed.push(`${spec}/${vector.id}`);
      }
    }
  }
  return { passed, failed };
}

const T0 = 1_790_000_000_000;
const HOUR = 3_600_000;

function ok<T>(outcome: Result<T>): T {
  if (!outcome.ok) {
    throw new Error(`refused: ${outcome.code}`);
  }
  return outcome;
}

/** A phone's flow, as the release build runs it though this is the test build: a new account, a session's keys sealed to your Sylo's activation (in an instance of
 * its own, as your Sylo's object holds one), what your Sylo sealed read back on the phone, and the calls a phone refuses. Each step that passes counts once. */
export function runFlow(): Report {
  const phone = createSyloCrypto({ environment: "staging", allowTestInputs: true });
  const device = phone.createDevDevice();
  const epochs = ["conversation", "core"].map((scope) => ({ scope, epoch: 1, from: T0 }));
  const { head } = ok(device.genesis({ at: T0, epochs }));
  const { chain, account } = ok(phone.openChain({ heads: [head], pinned: null }));

  const sylo = createSyloCrypto({ environment: "staging", allowTestInputs: true });
  const activation = sylo.createActivation();
  const syloChain = ok(sylo.openChain({ heads: [head], pinned: null })).chain;
  const scopes = [{ scope: "conversation", epoch: 1 }];
  const members = { kind: "session", account, bundle: chain.last().head, scopes, nbf: T0, exp: T0 + HOUR, reads: 10, aud: activation.id };
  const intent = ok(device.sign("intent", members, "background")).signed;
  const sealed = ok(device.sealIntentKeys({ activationKey: activation.keyObject, intent })).sealed;
  const released = ok(activation.openIntentKeys({ chain: syloChain, intent, now: T0 + 1, sealed })).released;

  const ctx = { use: "record", scope: "conversation", kind: "message", id: "m1", version: 1 };
  const plaintext = new TextEncoder().encode("see you at 7");
  const envelope = ok(activation.seal({ chain: syloChain, scope: "conversation", ctx, plaintext, now: T0 + 2 })).envelope;
  const opened = ok(device.open({ chain, scope: "conversation", ctx, envelope, authenticated: true }));

  const steps: [string, boolean][] = [
    ["released", released.length === 1 && released[0]?.scope === "conversation"],
    ["opened", same(opened.plaintext, plaintext) && opened.authenticated],
    // A phone's device keys are the platform's: a dev device's file never leaves the core on a phone.
    ["file-refused", refused(() => device.export())],
    ["service-key-refused", refused(() => phone.createServiceKey())],
    // Nor does a person's server's identity key ever live on a phone (crypto objects rule 368).
    ["server-key-refused", refused(() => phone.createServerKey())],
  ];
  return { passed: steps.filter(([, passed]) => passed).length, failed: steps.filter(([, passed]) => !passed).map(([name]) => `flow/${name}`) };
}

/** Whether `run` throws: a phone's instance refuses the calls that would hand a service's secret to JavaScript. */
function refused(run: () => unknown): boolean {
  try {
    run();
    return false;
  } catch {
    return true;
  }
}
