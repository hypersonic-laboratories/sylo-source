// Runs the base64url spec's vectors against the codec the backend API's schemas use.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { decodeBase64url, encodeBase64url } from "./base64url.ts";

interface Case {
  readonly id: string;
  readonly operation: "encode" | "decode";
  readonly inputs: { readonly bytes?: { readonly hex: string }; readonly text?: string };
  readonly expected?: { readonly text?: string; readonly bytes?: { readonly hex: string } };
  readonly error?: string;
}

const file = JSON.parse(readFileSync(new URL("../../../docs/specs/base64url/v1.vectors.json", import.meta.url), "utf8")) as { cases: Case[] };

test.for(file.cases)("$id", (vector) => {
  if (vector.operation === "encode") {
    expect(encodeBase64url(Uint8Array.from(Buffer.from(vector.inputs.bytes?.hex ?? "", "hex")))).toBe(vector.expected?.text);
  } else if (vector.error === undefined) {
    expect(Buffer.from(decodeBase64url(vector.inputs.text ?? "") ?? []).toString("hex")).toBe(vector.expected?.bytes?.hex);
  } else {
    expect(decodeBase64url(vector.inputs.text ?? "")).toBeUndefined();
  }
});
