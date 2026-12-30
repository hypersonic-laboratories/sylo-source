// Runs the chats spec's `check_page`, `cut_for` and `may_seal` vectors through the app's engine, on the crypto core a phone has. The file holds each case as
// bytes; test-cases.ts makes the same ones, so a case can be read, and `WRITE_VECTORS=1` writes them into the file after one was changed there.
import type { SyloCrypto } from "@sylo/crypto";
import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import { type DeviceCase, deviceCases } from "./test-cases.ts";
import { type CutInputs, type PageInputs, runCut, runPage, runSeal, type SealInputs } from "./test-steps.ts";

interface Node {
  readonly env: Readonly<Record<string, string | undefined>>;
  getBuiltinModule(id: string): { readFileSync(path: URL, as: "utf8"): string; writeFileSync(path: URL, data: string): void };
}

const node = Reflect.get(globalThis, "process") as unknown as Node;
const { readFileSync, writeFileSync } = node.getBuiltinModule("node:fs");
const FILE = new URL("../../../../../docs/specs/chats/v1.vectors.json", import.meta.url);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "chat engine (apps/app)";
const OPERATIONS: readonly string[] = ["check_page", "cut_for", "may_seal"] satisfies readonly DeviceCase["operation"][];

/** A value as the file writes it: bytes in hex. */
const written = (_: string, value: unknown): unknown =>
  value instanceof Uint8Array ? { hex: Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("") } : value;

/** A case's value as plain members. */
function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(plain) : value;
}

function run(core: SyloCrypto, { operation, inputs }: VectorCase, restarts: boolean): Promise<unknown> {
  const given = plain(inputs);
  switch (operation) {
    case "check_page":
      return runPage(core, given as PageInputs, restarts);
    case "cut_for":
      return runCut(core, given as CutInputs, restarts);
    case "may_seal":
      return runSeal(core, given as SealInputs, restarts);
    default:
      throw new Error(`no operation ${operation} here`);
  }
}

describe.skipIf(noPhoneCore)("chats, as a device decides them", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  const made = core === undefined ? [] : deviceCases(core);
  if (node.env.WRITE_VECTORS === "1") {
    const file = JSON.parse(readFileSync(FILE, "utf8")) as { readonly cases: readonly { readonly operation: string }[] };
    const others = file.cases.filter(({ operation }) => !OPERATIONS.includes(operation));
    writeFileSync(FILE, `${JSON.stringify({ ...file, cases: [...others, ...made] }, written)}\n`);
  }
  const file = parseVectorFile(readFileSync(FILE, "utf8"), "chats", 1);
  const ours = file.cases.filter(({ operation }) => OPERATIONS.includes(operation));

  test("the file holds the cases that test-cases.ts makes", () => {
    const held = ours.map((each) => ({
      id: each.id,
      description: each.description,
      operation: each.operation,
      inputs: plain(each.inputs),
      expected: "expected" in each ? plain(each.expected) : undefined,
    }));
    expect(held).toEqual(made);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(ours.map(({ id }) => id));
  });

  // each case twice: by one that goes on, and by one that is stopped after every step and goes on from what it stored
  test.for(ours)("$id", async (vector) => {
    const expected = "expected" in vector ? plain(vector.expected) : undefined;
    for (const restarts of [false, true]) {
      expect(core && (await run(core, vector, restarts))).toEqual(expected);
    }
  });
});
