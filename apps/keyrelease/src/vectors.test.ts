// Runs the key release spec's `inactivity` and `redeem_check` vectors through the per-person object's own rules (src/rules.ts), in workerd:
// the inactivity rule over stamps and listed devices, and rule 30's order over each step's result, a web intent's proof among them.

import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import keyRelease from "../../../docs/specs/key-release/v1.vectors.json?raw";
import { active, type RedeemSteps, redeemCheck } from "./rules.ts";

const file = parseVectorFile(keyRelease, "key-release", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "key-release Worker (apps/keyrelease)";
const OPERATIONS = ["inactivity", "redeem_check"];
const ours = file.cases.filter((vector) => OPERATIONS.includes(vector.operation));

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(plain) : value;
}

function bytesOf(value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) {
    throw new Error("not bytes");
  }
  return value;
}

/** Each step's result as the case gives it, asked for only in rule 30's order. */
function stepsOf(inputs: VectorFields): RedeemSteps {
  const text = (name: string) => inputs.text(name);
  const kind = text("kind");
  if (kind !== "routine" && kind !== "task" && kind !== "web") {
    throw new Error(`no kind ${kind}`);
  }
  const occurrence = inputs.get("occurrence");
  // Absent in every case of version 1.1, which carries no proof.
  const proof = inputs.names().includes("proof") ? inputs.get("proof") : null;
  return {
    activation: () => text("activation"),
    chain: () => Promise.resolve(text("chain")),
    intent: () => Promise.resolve(text("intent")),
    kind: () => kind,
    occurrence: typeof occurrence === "number" ? occurrence : null,
    due: () => text("due"),
    proofSent: proof !== null,
    proof: () => {
      if (typeof proof !== "string") {
        throw new Error("a proof's check read without a proof");
      }
      return proof;
    },
    active: () => inputs.boolean("active"),
    kept: () => inputs.boolean("kept"),
    known: () => inputs.boolean("known"),
    served: () => inputs.integer("served"),
    releases: () => inputs.integer("releases"),
    made: () => inputs.integer("made"),
    deposit: () => Promise.resolve(text("deposit")),
    left: () => inputs.integer("left"),
    // From version 1.12: absent in every earlier case, which no rotation touched.
    ...(inputs.names().includes("rotated") ? { rotated: () => inputs.boolean("rotated") } : {}),
    covered: () => inputs.boolean("covered"),
  };
}

async function check(vector: VectorCase): Promise<void> {
  const { inputs } = vector;
  if (vector.operation === "inactivity") {
    const stamps = (plain(inputs.get("stamps")) as { device: unknown; seen: number }[]).map((stamp) => ({ device: bytesOf(stamp.device), seen: stamp.seen }));
    const listed = (plain(inputs.get("listed")) as unknown[]).map(bytesOf);
    const result = active(stamps, listed, inputs.integer("now")) ? { active: true } : { error: "inactive" };
    expect(result).toEqual("error" in vector ? { error: vector.error } : plain(vector.expected));
    return;
  }
  if (vector.operation === "redeem_check") {
    const decision = await redeemCheck(stepsOf(inputs));
    expect(decision.ok ? { outcome: decision.outcome } : { error: decision.code }).toEqual(
      "error" in vector ? { error: vector.error } : plain(vector.expected),
    );
    return;
  }
  throw new Error(`no operation ${vector.operation}`);
}

describe(`key-release ${file.version.major}.${file.version.minor}, the Worker's rules`, () => {
  test.for(ours)("$id", async (vector) => {
    await check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(ours.map((vector) => vector.id));
  });
});
