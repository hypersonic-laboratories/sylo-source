// Runs the connectors spec's record vectors against @sylo/protocol/connectors/record, which your Sylo and the apps read connections with. A
// provider's definition, the level it grants, the consent URL, a connector's entry and its backend belong to the connector framework, and the
// device's check of that URL to the app: none of those runs here.
import { readFileSync } from "node:fs";
import { decodeCustomRecord, decodeCustomToolsRecord } from "@sylo/protocol/connectors/custom-record";
import { decodeConnectionRecord, recordErrorCodes } from "@sylo/protocol/connectors/record";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("connectors", 1), repoRoot), "utf8"), "connectors", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "connection records (TypeScript)";
const OPERATIONS = ["decode_record", "decode_custom", "decode_custom_tools"];
const ours = file.cases.filter((vector) => OPERATIONS.includes(vector.operation));

describe(`connectors ${file.version.major}.${file.version.minor}`, () => {
  test.for(ours)("$id", (vector) => {
    check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(ours.map((vector) => vector.id));
  });

  test("leaves the framework's and the app's operations to them", () => {
    expect(new Set(file.cases.map((vector) => vector.operation))).toEqual(
      new Set([
        ...OPERATIONS,
        "check_provider",
        "granted_level",
        "consent_url",
        "check_consent",
        "check_connect_link",
        "strip_mail",
        "mail_code",
        "check_connector",
        "choose_backend",
        "allowed_classes",
        "change_permissions",
        "check_permissions_action",
        "check_custom_origin",
        "check_custom_consent",
        "generic_entry",
        "check_catalogue",
      ]),
    );
  });

  test("covers every code decoding a record reports", () => {
    const codes = ours.flatMap((vector) => ("error" in vector ? [vector.error] : []));
    expect(new Set(codes)).toEqual(new Set(recordErrorCodes));
  });
});

function check(vector: VectorCase): void {
  const decoded = decode(vector);
  if ("error" in vector) {
    expect(decoded).toEqual({ ok: false, code: vector.error });
  } else {
    expect(decoded).toEqual({ ok: true, record: plain(vector.expected.get("record")) });
  }
}

function decode(vector: VectorCase) {
  switch (vector.operation) {
    case "decode_record":
      return decodeConnectionRecord(vector.inputs.text("text"), vector.inputs.text("connection"));
    case "decode_custom":
      return decodeCustomRecord(vector.inputs.text("text"), vector.inputs.text("connection"));
    case "decode_custom_tools":
      return decodeCustomToolsRecord(vector.inputs.text("text"));
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  if (value instanceof Uint8Array) {
    throw new Error("records hold no bytes");
  }
  return Array.isArray(value) ? value.map(plain) : value;
}
