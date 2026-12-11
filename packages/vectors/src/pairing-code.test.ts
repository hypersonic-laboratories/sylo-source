// Runs the pairing code spec's vectors against @sylo/protocol/pairing-code, the code every app, the web page and the backend share.
import { readFileSync } from "node:fs";
import { newSecret, PAIRING_ALPHABET, type PairingLinkForm, readCode, readLink, writeCode, writeLink } from "@sylo/protocol/pairing-code";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("pairing-code", 1), repoRoot), "utf8"), "pairing-code", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "pairing code (TypeScript)";

describe(`pairing-code ${file.version.major}.${file.version.minor}`, () => {
  test.for(file.cases)("$id", (vector) => {
    check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(file.cases.map((vector) => vector.id));
  });
});

function check(vector: VectorCase): void {
  const { inputs } = vector;
  const result = run(vector);
  if ("error" in vector) {
    expect(result).toEqual({ ok: false, code: vector.error });
    return;
  }
  expect(result.ok).toBe(true);
  for (const name of vector.expected.names()) {
    expect(Reflect.get(result, name), `${inputs.names().join(",")} ${name}`).toBe(vector.expected.text(name));
  }
}

function run(vector: VectorCase): { readonly ok: boolean; readonly code?: string } {
  const { inputs } = vector;
  switch (vector.operation) {
    case "write_code":
      return writeCode(inputs.text("lookup"), inputs.text("secret"));
    case "read_code":
      return readCode(inputs.text("text"));
    case "write_link":
      return writeLink(inputs.text("form") as PairingLinkForm, inputs.text("host"), inputs.text("code"));
    case "read_link":
      return readLink(inputs.text("url"), { link: inputs.text("link_host"), web: inputs.text("web_host") });
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

describe("a new secret", () => {
  test("is 5 symbols of the alphabet, each a byte below 248 modulo 31, drawing again for the rest", () => {
    const bytes = [
      [248, 255, 0, 30, 31],
      [247, 249, 62],
    ];
    const random = (count: number) => Uint8Array.from((bytes.shift() ?? []).slice(0, count));
    expect(newSecret(random)).toBe(`${PAIRING_ALPHABET[0]}${PAIRING_ALPHABET[30]}${PAIRING_ALPHABET[0]}${PAIRING_ALPHABET[30]}${PAIRING_ALPHABET[0]}`);
  });

  test("reads back as a code's secret", () => {
    const secret = newSecret((count) => crypto.getRandomValues(new Uint8Array(count)));
    const written = writeCode("K7MP", secret);
    expect(written.ok && readCode(written.display)).toEqual({ ok: true, code: written.ok ? written.code : "", lookup: "K7MP", secret });
  });
});
