// Runs the home spec's `read_fragments` cases against @sylo/protocol/client/home, the fragments of a home channel's plaintexts that the
// apps' channel client and the computer's runtime both read: frames joined, ended, empty, flagged wrong and begun.
import { readFileSync } from "node:fs";
import { readFragments } from "@sylo/protocol/client/home";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("home", 1), repoRoot), "utf8"), "home", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "home channel fragments (TypeScript)";

const fragmentCases = file.cases.filter((vector) => vector.operation === "read_fragments");

function run(vector: VectorCase): unknown {
  const plaintexts = vector.inputs.array("plaintexts").map((value) => {
    if (!(value instanceof Uint8Array)) {
      throw new Error("a plaintext is bytes");
    }
    return value;
  });
  const read = readFragments(plaintexts);
  return read.ok ? { frames: read.frames, pending: read.pending } : { error: read.code };
}

describe(`home ${file.version.major}.${file.version.minor}`, () => {
  test.for(fragmentCases)("$id", (vector) => {
    const expected = "error" in vector ? { error: vector.error } : { frames: vector.expected.array("frames"), pending: vector.expected.integer("pending") };
    expect(run(vector)).toEqual(expected);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(fragmentCases.map((vector) => vector.id));
  });
});
