// Runs the device-host spec's vectors against @sylo/protocol/host/ops, which your Sylo checks its calls with. Whether a call runs is decided on
// the host, natively, so the decide cases belong to the desktop app's host and none of them runs here; nor do the cases of what a preview hands out
// (`preview_content`, `preview_inside`), which read a file's bytes and paths on the device, nor those of a session's name (`session_title`) and of the words a session's line carries (`sessions_line`), which the programs on the Mac compute.
import { readFileSync } from "node:fs";
import { checkArgs, classify, deviceHostOps, summarize } from "@sylo/protocol/host/ops";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("device-host", 1), repoRoot), "utf8"), "device-host", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "device-host ops (TypeScript)";
const OPERATIONS = ["check_args", "classify", "summarize"];
const ours = file.cases.filter((vector) => OPERATIONS.includes(vector.operation));

describe(`device-host ${file.version.major}.${file.version.minor}`, () => {
  test.for(ours)("$id", (vector) => {
    check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(ours.map((vector) => vector.id));
  });

  test("leaves only the host's own operations to hosts", () => {
    expect(new Set(file.cases.map((vector) => vector.operation))).toEqual(
      new Set([...OPERATIONS, "decide", "preview_content", "preview_inside", "session_title", "sessions_line"]),
    );
  });

  // So an op can't be added to the module, or to the spec's table, without the other.
  test("classifies, accepts and summarizes every op the module defines, and no other", () => {
    for (const operation of OPERATIONS) {
      const ops = file.cases.filter((vector) => vector.operation === operation && "expected" in vector).map((vector) => vector.inputs.text("op"));
      expect(new Set(ops), operation).toEqual(new Set(deviceHostOps));
    }
  });
});

function check(vector: VectorCase): void {
  switch (vector.operation) {
    case "check_args":
      checkArgsCase(vector);
      return;
    case "classify":
      classifyCase(vector);
      return;
    case "summarize":
      summarizeCase(vector);
      return;
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

function checkArgsCase(vector: VectorCase): void {
  const checked = checkArgs(vector.inputs.text("op"), plain(vector.inputs.get("args")));
  if ("error" in vector) {
    expect(checked).toEqual({ ok: false, code: vector.error });
  } else {
    expect(vector.expected.boolean("accepted")).toBe(true);
    expect(checked).toEqual({ ok: true });
  }
}

function classifyCase(vector: VectorCase): void {
  const traits = classify(vector.inputs.text("op"));
  if ("error" in vector) {
    expect(vector.error).toBe("unsupported");
    expect(traits).toBeUndefined();
  } else {
    expect(traits).toEqual(plain(vector.expected));
  }
}

function summarizeCase(vector: VectorCase): void {
  const summarized = summarize(vector.inputs.text("op"), plain(vector.inputs.get("args")));
  if ("error" in vector) {
    expect(summarized).toEqual({ ok: false, code: vector.error });
  } else {
    expect(summarized).toEqual({ ok: true, summary: { kind: vector.expected.get("kind"), fields: plain(vector.expected.get("fields")) } });
  }
}

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  if (value instanceof Uint8Array) {
    throw new Error("calls hold no bytes");
  }
  return Array.isArray(value) ? value.map(plain) : value;
}
