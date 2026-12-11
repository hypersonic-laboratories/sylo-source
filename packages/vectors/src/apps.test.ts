// Runs the apps spec's vectors (`check_record`, `place_added`) against @sylo/protocol/client/apps, the code the app and the server share.
import { readFileSync } from "node:fs";
import { type AppEntry, checkRecord, InvalidRecord, placeAdded } from "@sylo/protocol/client/apps";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("apps", 1), repoRoot), "utf8"), "apps", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "apps record (TypeScript)";

describe(`apps ${file.version.major}.${file.version.minor}`, () => {
  test.for(file.cases)("$id", (vector) => {
    check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(file.cases.map((vector) => vector.id));
  });
});

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(plain) : value;
}

// The entries of an `apps` array as the vector writes them; the operation itself refuses an unknown place, as the vectors expect.
function entriesOf(inputs: VectorFields): AppEntry[] {
  return plain(inputs.get("apps")) as AppEntry[];
}

function run(vector: VectorCase): unknown {
  const { inputs } = vector;
  switch (vector.operation) {
    case "check_record":
      checkRecord(
        entriesOf(inputs),
        inputs.array("builtins").map((value) => String(value)),
      );
      return { accepted: true };
    case "place_added":
      return { apps: placeAdded(entriesOf(inputs), inputs.text("app")) };
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

function check(vector: VectorCase): void {
  if ("error" in vector) {
    let code: string | undefined;
    try {
      run(vector);
    } catch (error) {
      code = error instanceof InvalidRecord ? error.code : undefined;
    }
    expect(code).toBe(vector.error);
    return;
  }
  const result = run(vector) as { readonly accepted?: boolean; readonly apps?: readonly AppEntry[] };
  for (const name of vector.expected.names()) {
    if (name === "accepted") {
      expect(result.accepted).toBe(vector.expected.boolean(name));
    } else {
      expect(result.apps).toEqual(plain(vector.expected.get(name)));
    }
  }
}
