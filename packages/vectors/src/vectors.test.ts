import { describe, expect, it } from "vitest";
import { claimedCases, parseVectorFile, VectorFields, vectorFilePaths } from "./vectors.ts";

const BACKSLASH = "\\";

// The same sample and edits as the Rust loader's tests, so both loaders accept and refuse the same files.
const VALID = `{
  "$schema": "../vectors.schema.json",
  "spec": "sample",
  "version": "1.2",
  "cases": [
    {
      "id": "every-type",
      "description": "Inputs of every type",
      "operation": "do_it",
      "inputs": { "key": { "hex": "00ff" }, "nested": { "list": [0, -2, 9007199254740991, true, null, "x", { "hex": "" }] } },
      "expected": { "text": "${BACKSLASH}u00e9" }
    },
    { "id": "fails", "description": "A refusal", "operation": "do_it", "inputs": {}, "error": "bad_input" }
  ]
}`;

describe("parseVectorFile", () => {
  it("reads every value type", () => {
    const file = parseVectorFile(VALID, "sample", 1);
    expect(file.version).toEqual({ major: 1, minor: 2 });
    const [first, second] = file.cases;
    expect(first?.inputs.bytes("key")).toEqual(Uint8Array.of(0x00, 0xff));
    const list = first?.inputs.object("nested").array("list");
    expect(list).toEqual([0, -2, 9007199254740991, true, null, "x", new Uint8Array()]);
    expect(first !== undefined && "expected" in first && first.expected.text("text")).toBe(String.fromCodePoint(0xe9));
    expect(second !== undefined && "error" in second && second.error).toBe("bad_input");
  });

  it("names the problem when a check asks for the wrong field", () => {
    const inputs = parseVectorFile(VALID, "sample", 1).cases[0]?.inputs ?? new VectorFields(new Map());
    expect(() => inputs.text("key")).toThrow("field `key` is bytes, not text");
    expect(() => inputs.bytes("absent")).toThrow("field `absent` is missing");
  });

  const edits: [from: string, to: string, problem: string][] = [
    ['"spec": "sample"', '"spec": "other"', "$.spec: should be `sample`"],
    ['"spec": "sample"', '"spec": "Sample"', "$.spec: should be a kebab-case name"],
    ['"version": "1.2"', '"version": "2.0"', "$.version: should be major version 1"],
    ['"version": "1.2"', '"version": "1"', "$.version: should be major.minor"],
    ['"version": "1.2"', '"version": "1.02"', "$.version: should be major.minor"],
    ['"spec": "sample",', '"spec": "sample", "notes": "",', "$.notes: not a member the format defines"],
    ['"id": "fails"', '"id": "every-type"', "$.cases[1].id: another case has this id"],
    ['"id": "fails"', '"id": "Fails_1"', "$.cases[1].id: should be a kebab-case id"],
    ['"description": "A refusal"', '"description": ""', "$.cases[1].description: should be a sentence"],
    ['"operation": "do_it"', '"operation": "do-it"', "$.cases[0].operation: should be a snake_case name"],
    ['"error": "bad_input"', '"error": "bad-input"', "$.cases[1].error: should be a snake_case error code"],
    [', "error": "bad_input"', "", "$.cases[1]: needs exactly one of `expected` and `error`"],
    ['"error": "bad_input"', '"error": "bad_input", "expected": {}', "$.cases[1]: needs exactly one of `expected` and `error`"],
    ['"hex": "00ff"', '"hex": "00FF"', "$.cases[0].inputs.key.hex: should be lowercase hex"],
    ['"hex": "00ff"', '"hex": "0ff"', "$.cases[0].inputs.key.hex: should be lowercase hex"],
    ['{ "hex": "" }', '{ "hex": 0 }', "$.cases[0].inputs.nested.list[6].hex: should be text"],
    ["[0, -2", "[1.0, -2", "integer literals"],
    ["[0, -2", "[1e2, -2", "integer literals"],
    ["[0, -2", "[-0, -2", "integer literals"],
    ["9007199254740991", "9007199254740992", "integer literals"],
  ];

  it.each(edits)("refuses %s changed to %s", (from, to, problem) => {
    const json = VALID.replace(from, to);
    expect(json).not.toBe(VALID);
    expect(() => parseVectorFile(json, "sample", 1)).toThrow(problem);
  });

  it("refuses files without cases or JSON, and text that isn't well-formed", () => {
    expect(() => parseVectorFile('{ "spec": "sample", "version": "1.0", "cases": [] }', "sample", 1)).toThrow("$.cases: no cases");
    expect(() => parseVectorFile(VALID.slice(0, -1), "sample", 1)).toThrow(SyntaxError);
    const loneSurrogate = VALID.replace('"x"', `"${BACKSLASH}ud800"`);
    expect(() => parseVectorFile(loneSurrogate, "sample", 1)).toThrow("isn't well-formed Unicode");
  });

  // A second part with the sample's ids renamed, so the two parts hold four distinct cases.
  const Second = VALID.replace("every-type", "second-part").replace('"id": "fails"', '"id": "fails-too"');

  it("joins a file written in parts in order, and reads one part as the file itself", () => {
    expect(parseVectorFile([VALID, Second], "sample", 1).cases.map((vectorCase) => vectorCase.id)).toEqual(["every-type", "fails", "second-part", "fails-too"]);
    expect(parseVectorFile([VALID], "sample", 1)).toEqual(parseVectorFile(VALID, "sample", 1));
  });

  it("refuses parts that repeat an id, hold another version or break the format, and no parts at all", () => {
    expect(() => parseVectorFile([VALID, VALID], "sample", 1)).toThrow("part 2 repeats a case id");
    expect(() => parseVectorFile([VALID, Second.replace("1.2", "1.3")], "sample", 1)).toThrow("part 2 holds another version");
    expect(() => parseVectorFile([VALID, Second.replace('"spec": "sample"', '"spec": "other"')], "sample", 1)).toThrow("should be `sample`");
    expect(() => parseVectorFile([], "sample", 1)).toThrow("no parts");
  });
});

describe("vectorFilePaths", () => {
  it("gives a file in one part its one path, and a file in parts each part's in order", () => {
    expect(vectorFilePaths("base64url", 1)).toEqual(["docs/specs/base64url/v1.vectors.json"]);
    expect(vectorFilePaths("crypto-objects", 1)).toEqual([
      "docs/specs/crypto-objects/v1.vectors.json",
      "docs/specs/crypto-objects/v1.part2.vectors.json",
      "docs/specs/crypto-objects/v1.part3.vectors.json",
    ]);
  });
});

describe("claimedCases", () => {
  it("gives every case of a claimed operation, or only the cases a claim names", () => {
    const file = parseVectorFile(VALID, "sample", 1);
    const claim = { runner: "backend (apps/api)", where: "apps/api/src/sample.test.ts", spec: "sample", operations: ["do_it"] };
    expect(claimedCases({ claims: [claim] }, "backend (apps/api)", file)).toEqual(["every-type", "fails"]);
    expect(claimedCases({ claims: [{ ...claim, cases: ["fails"] }] }, "backend (apps/api)", file)).toEqual(["fails"]);
    expect(claimedCases({ claims: [claim] }, "edge (apps/edge)", file)).toEqual([]);
    expect(claimedCases({ claims: [{ ...claim, spec: "other" }] }, "backend (apps/api)", file)).toEqual([]);
  });
});
