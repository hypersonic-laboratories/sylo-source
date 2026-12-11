// The home spec's cases the relay's code runs (docs/specs/home/v1.vectors.json): relay frames of each direction and phase, data messages at
// their edges, the online state through sleeps, updates, quiet tunnels and five failed starts, and each gateway role's body with every member
// it lists and with one the gateway sets itself. Fragments run in packages/vectors, against the codec the apps' channel client and the runtime
// share.
import coverage from "@sylo/vectors/coverage.json" with { type: "json" };
import { claimedCases, parseVectorFile, type VectorCase, VectorFields, type VectorValue } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import home from "../../../../docs/specs/home/v1.vectors.json?raw";
import { checkDataMessage, checkRelayFrame, type Direction, type TunnelPhase } from "./frames.ts";
import { checkGatewayBody } from "./gateway-body.ts";
import { type StateEvent, stateAfter } from "./state.ts";

const file = parseVectorFile(home, "home", 1);
/** This runner's name in packages/vectors/coverage.json. */
const RUNNER = "relay (apps/edge)";

function event(value: VectorValue): StateEvent {
  if (!(value instanceof VectorFields)) {
    throw new Error("an event is an object");
  }
  const names = value.names();
  const at = value.integer("at");
  if (names.includes("tunnel")) {
    const state = value.text("state");
    if (state !== "starting" && state !== "ready") {
      throw new Error("a hello's state is starting or ready");
    }
    return { tunnel: "open", state, at };
  }
  if (names.includes("say")) {
    const say = value.text("say");
    if (say !== "starting" && say !== "ready" && say !== "asleep" && say !== "updating" && say !== "leaving") {
      throw new Error("a home_state_set names one of its five words");
    }
    return { say, at };
  }
  return names.includes("quiet") ? { quiet: true, at } : { close: true, at };
}

function checkFrame(vector: VectorCase): void {
  const { inputs } = vector;
  const direction = inputs.text("direction") as Direction;
  const phase = direction === "to_relay" ? (inputs.text("phase") as TunnelPhase) : undefined;
  const checked = checkRelayFrame(direction, inputs.integer("minor"), inputs.text("text"), phase);
  expect(checked.ok ? { type: checked.frame.type } : { error: checked.code }).toEqual(
    "error" in vector ? { error: vector.error } : { type: vector.expected.text("type") },
  );
}

function checkData(vector: VectorCase): void {
  const checked = checkDataMessage(vector.inputs.bytes("bytes"));
  const expected =
    "error" in vector
      ? { error: vector.error }
      : { kind: vector.expected.integer("kind"), number: vector.expected.integer("number"), size: vector.expected.integer("size") };
  expect(checked.ok ? { kind: checked.kind, number: checked.number, size: checked.payload.length } : { error: checked.code }).toEqual(expected);
}

function checkState(vector: VectorCase): void {
  if ("error" in vector) {
    throw new Error("a state case expects a state");
  }
  const after = stateAfter(vector.inputs.array("events").map(event), vector.inputs.integer("now"));
  expect(after).toEqual({ state: vector.expected.text("state"), since: vector.expected.integer("since") });
}

function checkBody(vector: VectorCase): void {
  const { inputs } = vector;
  const names = inputs.names();
  const fields = inputs.object("params");
  const params = Object.fromEntries(fields.names().map((name) => [name, fields.text(name)]));
  // A case of a role or member a later minor brought names the tunnel's minor; the rest are read at the gateway's completing minor.
  const minor = names.includes("minor") ? inputs.integer("minor") : undefined;
  const checked = checkGatewayBody(inputs.text("role"), params, names.includes("body") ? inputs.text("body") : undefined, minor);
  expect(checked.ok ? { ok: true } : { error: checked.code }).toEqual("error" in vector ? { error: vector.error } : { ok: true });
}

const RUNS: Readonly<Record<string, (vector: VectorCase) => void>> = {
  check_relay_frame: checkFrame,
  check_data_message: checkData,
  relay_state: checkState,
  check_gateway_body: checkBody,
};
const cases = file.cases.filter((vector) => Object.hasOwn(RUNS, vector.operation));

describe(`home ${file.version.major}.${file.version.minor}, the relay's operations`, () => {
  test.for(cases)("$id", (vector) => {
    const run = RUNS[vector.operation];
    if (run === undefined) {
      throw new Error(`not this runner's operation: ${vector.operation}`);
    }
    run(vector);
  });

  test("claims exactly the cases it runs", () => {
    expect(cases.length).toBeGreaterThan(0);
    expect(claimedCases(coverage, RUNNER, file)).toEqual(cases.map((vector) => vector.id));
  });
});
