// Capabilities `profile_person` and `step_code`: a profile that holds only the person's name, and a failed step's error code, go only to a connection that speaks them.
import { describe, expect, it } from "vitest";
import { CAPS } from "./caps.ts";
import { encodeServerFrame } from "./codec.ts";
import { CAP_LOWERINGS, PROTOCOL_MINOR, type ServerFrame, stepFrameSchema, syloProfileFrameSchema } from "./frames.ts";

const AT = Date.UTC(2026, 10, 13, 12, 0, 0);
const Person = { minor: PROTOCOL_MINOR, caps: new Set(["profile_person"]) };
const Code = { minor: PROTOCOL_MINOR, caps: new Set(["step_code"]) };
const Not = { minor: PROTOCOL_MINOR, caps: new Set<string>() };
const personOnly = { type: "profile", name: "", character: "", personName: "Mira", at: AT };

describe("profile_person", () => {
  it("is a named capability with a lowering, and no minor", () => {
    expect(CAPS.profile_person).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "profile_person")).toBe(true);
  });

  it("takes an empty name and look together only with the person's name", () => {
    expect(syloProfileFrameSchema.safeParse(personOnly).success).toBe(true);
    expect(syloProfileFrameSchema.safeParse({ ...personOnly, personName: undefined }).success).toBe(false);
    expect(syloProfileFrameSchema.safeParse({ ...personOnly, character: "hedgehog" }).success).toBe(false);
    expect(syloProfileFrameSchema.safeParse({ ...personOnly, name: "Sy", character: "hedgehog" }).success).toBe(true);
  });

  it("is sent to a connection that speaks it and refused for one that does not", () => {
    expect(JSON.parse(encodeServerFrame(personOnly as ServerFrame, Person))).toMatchObject({ name: "", personName: "Mira" });
    expect(() => encodeServerFrame(personOnly as ServerFrame, Not)).toThrow();
    expect(JSON.parse(encodeServerFrame({ ...personOnly, name: "Sy", character: "hedgehog" } as ServerFrame, Not))).toMatchObject({ name: "Sy" });
  });
});

describe("step_code", () => {
  const failed = { type: "step", stepId: "s1", state: "failed", kind: "memory", label: "Noting that down", code: "not_asked" };

  it("is a named capability with a lowering, and no minor", () => {
    expect(CAPS.step_code).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "step_code")).toBe(true);
  });

  it("takes a code on a failed step only", () => {
    expect(stepFrameSchema.safeParse(failed).success).toBe(true);
    expect(stepFrameSchema.safeParse({ ...failed, state: "done" }).success).toBe(false);
    expect(stepFrameSchema.safeParse({ ...failed, code: "Not A Code" }).success).toBe(false);
  });

  it("drops the code for a connection that does not speak it and keeps it for one that does", () => {
    expect(JSON.parse(encodeServerFrame(failed as ServerFrame, Code))).toMatchObject({ code: "not_asked" });
    expect(JSON.parse(encodeServerFrame(failed as ServerFrame, Not))).not.toHaveProperty("code");
  });
});
