// `keep` (the browser-box spec, rules 191 and 192): its arguments, its minor, its class, its line, and the answer that names a key and never holds it.
import { describe, expect, it } from "vitest";
import { BOX_MINOR } from "./frames.ts";
import { boxCommandCode, boxWindowLine, checkBoxArgs, classifyBoxOp, KEEP_MINOR, KEPT_NAME, readBoxKept } from "./ops.ts";

const answer = (changes: Record<string, unknown> = {}): string =>
  JSON.stringify({ kept: "stripe", origin: "https://dashboard.stripe.com", length: 32, replaced: false, ...changes });

describe("keeping a value a page shows", () => {
  it("comes with a minor the box module lists, as an op that only looks", () => {
    expect(KEEP_MINOR).toBe(31);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(KEEP_MINOR);
    expect(classifyBoxOp("keep")).toEqual({ class: "see", own: false, budgetMs: 10_000 });
  });

  it("works in a window's own line beside the other windows' calls", () => {
    expect(boxWindowLine("keep", { ref: "e1", role: "textbox", as: "stripe" })).toBe("window:w1");
    expect(boxWindowLine("keep", { ref: "e1", role: "textbox", as: "stripe", window: "w2" })).toBe("window:w2");
  });

  it("takes a node and a name of lower-case letters, digits, - and _, from a letter, up to 32 characters", () => {
    expect(checkBoxArgs("keep", { ref: "e12", role: "textbox", as: "stripe" })).toEqual({ ok: true });
    expect(checkBoxArgs("keep", { ref: "e12", role: "textbox", name: "Secret key", as: "stripe-test_1", window: "w2" })).toEqual({ ok: true });
    for (const as of ["", "Stripe", "1stripe", "a b", "a".repeat(33), "../x", "x/y"]) {
      expect(checkBoxArgs("keep", { ref: "e12", role: "textbox", as }), as).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkBoxArgs("keep", { ref: "e12", as: "stripe" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("keep", { role: "textbox", as: "stripe" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("keep", { ref: "e12", role: "textbox" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("keep", { ref: "e12", role: "textbox", as: "stripe", value: "sk_test_x" })).toEqual({ ok: false, code: "invalid_args" });
  });

  it("is unsupported on a connection before the minor", () => {
    const args = { ref: "e12", role: "textbox", as: "stripe" };
    expect(checkBoxArgs("keep", args, KEEP_MINOR - 1)).toEqual({ ok: false, code: "unsupported" });
    expect(checkBoxArgs("keep", args, KEEP_MINOR)).toEqual({ ok: true });
  });

  it("ends a refusal in the command codes of a click's, and a lost call as a look's", () => {
    expect(boxCommandCode("keep", "refused", "secret_field")).toBe("hand_over");
    expect(boxCommandCode("keep", "refused", "stale_ref")).toBe("page_changed");
    expect(boxCommandCode("keep", "lost")).toBe("browser_unreachable");
  });

  it("has a name that rule 191's pattern admits and no other", () => {
    expect(KEPT_NAME.test("stripe")).toBe(true);
    expect(KEPT_NAME.test("Stripe")).toBe(false);
    expect(KEPT_NAME.test("a\n")).toBe(false);
  });
});

describe("readBoxKept", () => {
  it("reads the name, the origin, the length and whether it replaced a key", () => {
    expect(readBoxKept(answer())).toEqual({ name: "stripe", origin: "https://dashboard.stripe.com", length: 32, replaced: false });
    expect(readBoxKept(answer({ replaced: true }))?.replaced).toBe(true);
  });

  it("reads none from an answer with a member more or less, or of another kind", () => {
    expect(readBoxKept(answer({ value: "sk_test_x" }))).toBeUndefined();
    expect(readBoxKept(JSON.stringify({ kept: "stripe", origin: "https://a.example", length: 3 }))).toBeUndefined();
    expect(readBoxKept(answer({ kept: "Bad Name" }))).toBeUndefined();
    expect(readBoxKept(answer({ length: "32" }))).toBeUndefined();
    expect(readBoxKept(answer({ length: -1 }))).toBeUndefined();
    expect(readBoxKept(answer({ replaced: "no" }))).toBeUndefined();
    expect(readBoxKept("not json")).toBeUndefined();
  });
});
