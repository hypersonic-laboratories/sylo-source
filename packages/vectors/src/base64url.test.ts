// Runs the base64url spec's vectors against a small implementation written from the spec text.
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, vectorFilePath } from "./vectors.ts";

// biome-ignore lint/security/noSecrets: the base64url alphabet, which only looks random.
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("base64url", 1), repoRoot), "utf8"), "base64url", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "base64url (TypeScript)";

describe(`base64url ${file.version.major}.${file.version.minor}`, () => {
  test.for(file.cases)("$id", (vector) => {
    check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(file.cases.map((vector) => vector.id));
  });
});

function check(vector: VectorCase): void {
  switch (vector.operation) {
    case "encode":
      if ("error" in vector) {
        throw new Error("encode never fails");
      }
      expect(encode(vector.inputs.bytes("bytes"))).toBe(vector.expected.text("text"));
      return;
    case "decode":
      if ("error" in vector) {
        expect(refusal(vector.inputs.text("text"))).toBe(vector.error);
      } else {
        expect(decode(vector.inputs.text("text"))).toEqual(vector.expected.bytes("bytes"));
      }
      return;
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

class DecodeError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

function encode(bytes: Uint8Array): string {
  let text = "";
  for (let start = 0; start < bytes.length; start += 3) {
    const group = bytes.subarray(start, start + 3);
    const bits = ((group[0] ?? 0) << 16) | ((group[1] ?? 0) << 8) | (group[2] ?? 0);
    for (let index = 0; index <= group.length; index++) {
      text += ALPHABET.charAt((bits >> (18 - 6 * index)) & 0x3f);
    }
  }
  return text;
}

function decode(text: string): Uint8Array {
  const values = Array.from(text, (character) => ALPHABET.indexOf(character));
  if (values.includes(-1)) {
    throw new DecodeError("invalid_character");
  }
  if (values.length % 4 === 1) {
    throw new DecodeError("invalid_length");
  }
  const bytes: number[] = [];
  let pending = 0;
  let bits = 0;
  for (const value of values) {
    pending = (pending << 6) | value;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push(pending >> bits);
      pending &= (1 << bits) - 1;
    }
  }
  if (pending !== 0) {
    throw new DecodeError("non_canonical");
  }
  return Uint8Array.from(bytes);
}

function refusal(text: string): string {
  try {
    return `decoded to ${decode(text).toString()}`;
  } catch (error) {
    if (error instanceof DecodeError) {
      return error.code;
    }
    throw error;
  }
}
