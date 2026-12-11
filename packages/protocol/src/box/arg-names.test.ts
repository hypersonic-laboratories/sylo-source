// Every op's arguments go to the box in a `host_call` frame (the client protocol), whose argument names are lowercase words joined by hyphens. An argument
// the frame can't carry is one no call can send: `drag`'s end was named `to_x`, `to_y`, `to_role` and `to_name`, and every drag was refused before it left.
import { describe, expect, it } from "vitest";
import { hostCallFrameSchema } from "../client/frames.ts";
import { encodeFromSylo } from "./frames.ts";
import { boxOpArgNames, checkBoxArgs, definedBoxOps } from "./ops.ts";

const frame = (op: string, args: Record<string, unknown>) => ({
  type: "host_call",
  callId: "call-1",
  op,
  args,
  budgetMs: 20_000,
  origin: "task",
  work: "work-1",
});

describe("box argument names", () => {
  it("names every argument of every op as a host_call frame takes it", () => {
    const unsendable = definedBoxOps.flatMap((op) =>
      boxOpArgNames(op)
        .filter((name) => !hostCallFrameSchema.safeParse(frame(op, { [name]: 1 })).success)
        .map((name) => `${op}.${name}`),
    );
    expect(unsendable).toEqual([]);
  });

  it("sends a drag that names a control at each end, as the command line makes it", () => {
    const args = { window: "w1", x: 10, y: 12, "to-x": 300, "to-y": 12, role: "slider", name: "Price", "to-role": "slider", "to-name": "Price" };
    expect(checkBoxArgs("drag", args)).toEqual({ ok: true });
    expect(() => encodeFromSylo(frame("drag", args) as Parameters<typeof encodeFromSylo>[0])).not.toThrow();
  });
});
