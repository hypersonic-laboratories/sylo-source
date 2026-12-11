// Runs the browser-box spec's vectors against @sylo/protocol/box, which your Sylo checks its calls with, reads and writes the box's frames
// with, and reads the box's observations with. The broker in the box runs them too once it exists.
import { readFileSync } from "node:fs";
import { downloadType } from "@sylo/protocol/box/downloads";
import {
  BoxFrameError,
  type BoxPhase,
  type BoxWireMessage,
  decodeFromBox,
  decodeFromSylo,
  encodeFromBox,
  encodeFromSylo,
  fromBoxFrameSchema,
  fromBoxFrameTypes,
  fromSyloFrameSchema,
  fromSyloFrameTypes,
  receiveBoxFrame,
} from "@sylo/protocol/box/frames";
import { readObservation } from "@sylo/protocol/box/observation";
import { boxCodes, boxCommandCode, CALL_DEADLINE_CODE, checkBoxArgs, classifyBoxOp, definedBoxOps } from "@sylo/protocol/box/ops";
import { readTotalText } from "@sylo/protocol/box/totals";
import { describe, expect, test } from "vitest";
import coverage from "../coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue, vectorFilePath } from "./vectors.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("browser-box", 1), repoRoot), "utf8"), "browser-box", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "browser box (TypeScript)";
const OPERATIONS = ["check_args", "classify", "command_code", "decode", "round_trip", "receive", "read_observation", "read_total", "download_type"];

describe(`browser-box ${file.version.major}.${file.version.minor}`, () => {
  test.for(file.cases)("$id", (vector) => {
    check(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(claimedCases(coverage, RUNNER, file)).toEqual(file.cases.map((vector) => vector.id));
  });

  test("runs every operation the file has", () => {
    expect(new Set(file.cases.map((vector) => vector.operation))).toEqual(new Set(OPERATIONS));
  });

  // So an op can't be added to the module, or to the spec's table, without the other.
  test("accepts and classifies every op the module defines, and no other", () => {
    for (const operation of ["check_args", "classify"]) {
      const ops = file.cases.filter((vector) => vector.operation === operation && "expected" in vector).map((vector) => vector.inputs.text("op"));
      expect(new Set(ops), operation).toEqual(new Set(definedBoxOps));
    }
  });

  test("round-trips every frame type of both directions", () => {
    const covered = file.cases
      .filter((vector) => vector.operation === "round_trip" && "expected" in vector)
      .map((vector) => `${vector.inputs.text("from")} ${vector.inputs.object("frame").text("type")}`);
    const types = [...fromBoxFrameTypes.map((type) => `box ${type}`), ...fromSyloFrameTypes.map((type) => `sylo ${type}`)];
    expect(new Set(covered)).toEqual(new Set(types));
  });

  test("gives a command code for every code of the box's, and for your Sylo's own past a call's deadline", () => {
    const codes = file.cases.filter((vector) => vector.operation === "command_code" && "expected" in vector && vector.inputs.names().includes("code"));
    // `on_fire` is a code no version defines; `CALL_DEADLINE_CODE` is your Sylo's own refusal of a call it stopped waiting for, no code of the box's (rule 63).
    expect(new Set(codes.map((vector) => vector.inputs.text("code")))).toEqual(new Set([...boxCodes, "on_fire", CALL_DEADLINE_CODE]));
  });
});

function check(vector: VectorCase): void {
  switch (vector.operation) {
    case "check_args": {
      const checked = checkBoxArgs(vector.inputs.text("op"), plain(vector.inputs.get("args")));
      if ("error" in vector) {
        expect(checked).toEqual({ ok: false, code: vector.error });
      } else {
        expect(vector.expected.boolean("accepted")).toBe(true);
        expect(checked).toEqual({ ok: true });
      }
      return;
    }
    case "classify": {
      const traits = classifyBoxOp(vector.inputs.text("op"));
      expect(traits).toEqual("error" in vector ? undefined : plain(vector.expected));
      return;
    }
    case "command_code":
      checkCommandCode(vector);
      return;
    case "decode":
      checkDecode(vector);
      return;
    case "round_trip":
      checkRoundTrip(vector);
      return;
    case "receive":
      checkReceive(vector);
      return;
    case "read_observation": {
      const read = readObservation(vector.inputs.text("text"));
      expect(read).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true, observation: plain(vector.expected) });
      return;
    }
    case "read_total": {
      const read = readTotalText(vector.inputs.text("text"), vector.inputs.text("ref"), vector.inputs.text("host"));
      if ("error" in vector) {
        expect(read).toEqual({ ok: false, code: vector.error });
      } else {
        const names = vector.expected.names();
        const row = {
          ...(names.includes("from") ? { from: oneOf(vector.expected.text("from"), ["charge"]) } : {}),
          ...(names.includes("unsure") ? { unsure: oneOf(vector.expected.text("unsure"), ["charge"]) } : {}),
        };
        expect(read).toEqual({ ok: true, amount: vector.expected.integer("amount"), currency: vector.expected.text("currency"), ...row });
      }
      return;
    }
    case "download_type": {
      const type = downloadType(vector.inputs.text("name"), vector.inputs.bytes("bytes"));
      expect(type).toEqual("error" in vector ? undefined : vector.expected.text("type"));
      if ("error" in vector) {
        expect(vector.error).toBe("not_allowed_type");
      }
      return;
    }
    default:
      throw new Error(`no check for \`${vector.operation}\``);
  }
}

function checkCommandCode(vector: VectorCase): void {
  const outcome = oneOf(vector.inputs.text("outcome"), ["refused", "failed", "lost"]);
  const code = vector.inputs.names().includes("code") ? vector.inputs.text("code") : undefined;
  const given = boxCommandCode(vector.inputs.text("op"), outcome, code);
  if ("error" in vector) {
    expect(vector.error).toBe("unsupported");
    expect(given).toBeUndefined();
  } else {
    expect(given).toBe(vector.expected.text("code"));
  }
}

function checkDecode(vector: VectorCase): void {
  const from = oneOf(vector.inputs.text("from"), ["box", "sylo"]);
  const decoded = from === "box" ? decodeFromBox(wireOf(vector.inputs)) : decodeFromSylo(wireOf(vector.inputs));
  expect(decoded).toEqual("error" in vector ? { ok: false, code: vector.error } : { ok: true, frame: plain(vector.expected.get("frame")) });
}

function checkRoundTrip(vector: VectorCase): void {
  const from = oneOf(vector.inputs.text("from"), ["box", "sylo"]);
  const frame = plain(vector.inputs.get("frame"));
  let text: string;
  try {
    text =
      from === "box"
        ? encodeFromBox(typed(fromBoxFrameTypes, fromBoxFrameSchema, frame))
        : encodeFromSylo(typed(fromSyloFrameTypes, fromSyloFrameSchema, frame));
  } catch (error) {
    if (!(error instanceof BoxFrameError) || !("error" in vector)) {
      throw error;
    }
    expect(error.code).toBe(vector.error);
    return;
  }
  if ("error" in vector) {
    throw new Error(`encoded a frame the case expects refused with \`${vector.error}\``);
  }
  const decoded = from === "box" ? decodeFromBox(text) : decodeFromSylo(text);
  expect(decoded).toEqual({ ok: true, frame: plain(vector.expected.get("frame")) });
}

function checkReceive(vector: VectorCase): void {
  const side = oneOf(vector.inputs.text("side"), ["box", "sylo"]);
  const phase = oneOf<BoxPhase>(vector.inputs.text("phase"), ["hello", "open"]);
  const received = receiveBoxFrame(side, phase, wireOf(vector.inputs));
  if ("error" in vector) {
    expect(received).toMatchObject({ ok: false, code: vector.error });
  } else {
    expect(received.ok ? { phase: received.phase, type: received.frame.type } : received).toEqual(plain(vector.expected));
  }
}

// A frame of the direction's, typed for its encoder: a type the direction doesn't send is unknown, and members its schema refuses invalid,
// as decoding would say.
function typed<Frame>(
  types: readonly string[],
  schema: { safeParse(value: unknown): { success: true; data: Frame } | { success: false } },
  frame: unknown,
): Frame {
  const type: unknown = typeof frame === "object" && frame !== null ? Reflect.get(frame, "type") : undefined;
  if (typeof type !== "string" || !types.includes(type)) {
    throw new BoxFrameError("unknown_frame");
  }
  const parsed = schema.safeParse(frame);
  if (!parsed.success) {
    throw new BoxFrameError("invalid_frame");
  }
  return parsed.data;
}

function oneOf<Value extends string>(value: string, values: readonly Value[]): Value {
  const found = values.find((known) => known === value);
  if (found === undefined) {
    throw new Error(`no \`${value}\` here`);
  }
  return found;
}

function wireOf(inputs: VectorFields): BoxWireMessage {
  const wire = inputs.get("wire");
  const pad = inputs.names().includes("pad") ? inputs.integer("pad") : 0;
  if (wire instanceof Uint8Array) {
    return wire;
  }
  if (typeof wire !== "string") {
    throw new Error("wire is text or bytes");
  }
  return wire + " ".repeat(pad);
}

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  if (value instanceof Uint8Array) {
    throw new Error("these values hold no bytes");
  }
  return Array.isArray(value) ? value.map(plain) : value;
}
