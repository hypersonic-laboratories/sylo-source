// Runs the connectors spec's strip_mail vectors against the `mail` namespace's strip in @sylo/cli, which every mail action's subjects, snippets
// and texts pass through before the model reads them.
import { readFileSync } from "node:fs";
import { stripMail } from "@sylo/cli/mail-strip";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("connectors", 1), repoRoot), "utf8"), "connectors", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "mail strip (packages/cli)";
const ours = file.cases.filter((vector) => vector.operation === "strip_mail");

describe(`connectors ${file.version.major}.${file.version.minor}, strip_mail`, () => {
  test.for(ours)("$id", (vector) => {
    if ("error" in vector) {
      throw new Error("strip_mail never fails");
    }
    const stripped = stripMail(vector.inputs.text("subject"), vector.inputs.text("text"));
    expect(stripped).toEqual({ subject: vector.expected.text("subject"), text: vector.expected.text("text") });
  });

  test("claims exactly the cases it runs", () => {
    expect(ours.length).toBeGreaterThan(0);
    expect(claimedCases(coverage, RUNNER, file)).toEqual(ours.map((vector) => vector.id));
  });
});
