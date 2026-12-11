// Runs the key release spec's schedule vectors against @sylo/protocol/keyrelease/schedule, which your Sylo, the key-release Worker and the
// apps share. The Worker runs `inactivity` and `redeem_check` (apps/keyrelease), and the crypto core `derive_keyrelease`: not run here.
import { readFileSync } from "node:fs";
import { checkSchedule, dueCheck, dueErrorCodes, occurrences } from "@sylo/protocol/keyrelease/schedule";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("key-release", 1), repoRoot), "utf8"), "key-release", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "key release schedules (TypeScript)";
const OPERATIONS = ["check_schedule", "occurrences", "due_check"];
const ours = file.cases.filter((vector) => OPERATIONS.includes(vector.operation));

describe(`key-release ${file.version.major}.${file.version.minor}`, () => {
  test.for(ours)("$id", (vector) => {
    check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(ours.map((vector) => vector.id));
  });

  test("leaves the key-release Worker's, the keeper's and the crypto core's operations to them", () => {
    expect(new Set(file.cases.map((vector) => vector.operation))).toEqual(
      new Set([...OPERATIONS, "derive_keyrelease", "inactivity", "redeem_check", "home_release_check"]),
    );
  });

  test("covers every code the due check reports", () => {
    const codes = ours.flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(new Set(codes)).toEqual(new Set(dueErrorCodes));
  });
});

function check(vector: VectorCase): void {
  const inputs = vector.inputs;
  switch (vector.operation) {
    case "check_schedule": {
      const checked = checkSchedule(plain(inputs.get("schedule")));
      expect(checked.ok ? { accepted: true } : { error: checked.code }).toEqual("error" in vector ? { error: vector.error } : plain(vector.expected));
      return;
    }
    case "occurrences": {
      const checked = checkSchedule(plain(inputs.get("schedule")));
      if ("error" in vector) {
        expect(checked).toEqual({ ok: false, code: vector.error });
        return;
      }
      expect(checked.ok).toBe(true);
      const times = checked.ok ? occurrences(checked.schedule, inputs.integer("from"), inputs.integer("count")) : [];
      expect(times).toEqual(plain(vector.expected.get("times")));
      return;
    }
    case "due_check": {
      const result = dueCheck({
        schedule: plain(inputs.get("schedule")),
        nbf: inputs.integer("nbf"),
        since: inputs.integer("since"),
        occurrence: inputs.integer("occurrence"),
        now: inputs.integer("now"),
      });
      if ("error" in vector) {
        expect(result).toEqual({ ok: false, code: vector.error });
      } else {
        expect(result).toEqual({ ok: true, due: vector.expected.integer("due"), until: vector.expected.integer("until") });
      }
      return;
    }
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

/** A vector value as the decoded CBOR it stands for: maps as plain objects, bytes as bytes. */
function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(plain) : value;
}
