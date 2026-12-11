// The argument `code` of `type` and `press` (change `typed-one-time-code`): taken from minor 40, only as `true`, on no other op.
import { describe, expect, it } from "vitest";
import { BOX_MINOR } from "./frames.ts";
import { checkBoxArgs, ONE_TIME_CODE_MINOR } from "./ops.ts";

const type = { ref: "e1", role: "textbox", text: "482913" };
const press = { keys: "4" };

describe("the argument code", () => {
  it("is minor 40, and the box speaks it", () => {
    expect(ONE_TIME_CODE_MINOR).toBe(40);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(ONE_TIME_CODE_MINOR);
  });

  it("is taken by type and press from minor 40 only, and only as true", () => {
    for (const [op, args] of [
      ["type", type],
      ["press", press],
    ] as const) {
      expect(checkBoxArgs(op, { ...args, code: true }, ONE_TIME_CODE_MINOR - 1), op).toEqual({ ok: false, code: "invalid_args" });
      expect(checkBoxArgs(op, { ...args, code: true }, ONE_TIME_CODE_MINOR), op).toEqual({ ok: true });
      expect(checkBoxArgs(op, { ...args, code: false }, ONE_TIME_CODE_MINOR), op).toEqual({ ok: false, code: "invalid_args" });
      expect(checkBoxArgs(op, { ...args, code: "true" }, ONE_TIME_CODE_MINOR), op).toEqual({ ok: false, code: "invalid_args" });
      expect(checkBoxArgs(op, args, ONE_TIME_CODE_MINOR - 1), op).toEqual({ ok: true });
    }
  });

  it("is taken by no other op", () => {
    expect(checkBoxArgs("click", { ref: "e1", role: "button", code: true }, ONE_TIME_CODE_MINOR)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("select", { ref: "e1", role: "combobox", option: "a", code: true }, ONE_TIME_CODE_MINOR)).toEqual({ ok: false, code: "invalid_args" });
  });
});
