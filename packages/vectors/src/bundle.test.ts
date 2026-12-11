// Runs the bundle spec's vectors (`check_bundle`, `check_glyph`) against @sylo/bundle, the checker the pod, the app and the tools share.
import { readFileSync } from "node:fs";
import { checkBundle } from "@sylo/bundle/check";
import { checkGlyph, type GlyphState } from "@sylo/bundle/glyph";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("bundle", 1), repoRoot), "utf8"), "bundle", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "bundle (TypeScript)";

describe(`bundle ${file.version.major}.${file.version.minor}`, () => {
  test.for(file.cases)("$id", async (vector) => {
    await check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(file.cases.map((vector) => vector.id));
  });
});

function filesOf(value: VectorValue): Record<string, Uint8Array> {
  if (!(value instanceof VectorFields)) {
    throw new Error("files should be an object");
  }
  return Object.fromEntries(
    value.names().map((name) => {
      const entry = value.get(name);
      return [name, typeof entry === "string" ? new TextEncoder().encode(entry) : (entry as Uint8Array)];
    }),
  );
}

const distinct = (rules: readonly number[]): number[] => [...new Set(rules)].sort((a, b) => a - b);

async function check(vector: VectorCase): Promise<void> {
  if (!("expected" in vector)) {
    throw new Error("the bundle spec has no error cases");
  }
  const { inputs, expected } = vector;
  let valid: boolean;
  let rules: number[];
  let kind: string | undefined;
  if (vector.operation === "check_bundle") {
    const result = await checkBundle(filesOf(inputs.get("files")));
    valid = result.ok;
    rules = result.ok ? [] : distinct(result.problems.map((problem) => problem.rule));
    kind = result.ok ? result.manifest.kind : undefined;
  } else if (vector.operation === "check_glyph") {
    const result = checkGlyph(inputs.text("svg"), inputs.text("state") as GlyphState);
    valid = result.ok;
    rules = result.ok ? [] : distinct(result.problems.map((problem) => problem.rule));
  } else {
    throw new Error(`no check for \`${vector.operation}\``);
  }
  expect(valid).toBe(expected.boolean("valid"));
  expect(rules).toEqual(expected.array("rules"));
  if (kind !== undefined) {
    expect(kind).toBe(expected.text("kind"));
  }
}
