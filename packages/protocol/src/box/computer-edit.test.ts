// An edit the box makes in a file of ~/Sylo itself (the browser-box spec, rule 212): what it takes, from which minor, and its answer.
import { describe, expect, it } from "vitest";
import { BOX_MINOR } from "./frames.ts";
import {
  COMPUTER_EDIT_MINOR,
  COMPUTER_KEPT_PUT_MINOR,
  COMPUTER_STAGED_PREFIX,
  checkBoxArgs,
  MAX_COMPUTER_EDIT_TEXT,
  readBoxComputerEdit,
  readBoxComputerPutKept,
} from "./ops.ts";

const check = (args: Record<string, unknown>, minor = COMPUTER_EDIT_MINOR) =>
  checkBoxArgs("computer_put", { name: "app/a.txt", before: "a", after: "b", ...args }, minor);

describe("computer_put as an edit (rule 212)", () => {
  it("is of minor 50, and no arguments a box before it takes", () => {
    expect(BOX_MINOR).toBeGreaterThanOrEqual(COMPUTER_EDIT_MINOR);
    expect(check({})).toEqual({ ok: true });
    expect(check({}, COMPUTER_EDIT_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
  });

  it("takes text of any lines up to its most on both sides at once, an empty text only as what takes the place", () => {
    const most = "\n".repeat(MAX_COMPUTER_EDIT_TEXT);
    expect(check({ before: most, after: most })).toEqual({ ok: true });
    expect(check({ after: "" })).toEqual({ ok: true });
    expect(check({ before: "" }).ok).toBe(false);
    expect(check({ after: `${most}x` }).ok).toBe(false);
  });

  it("has both its texts and none of a put's parts, and a put without them still has all of its own", () => {
    expect(check({ after: undefined }).ok).toBe(false);
    expect(check({ part: 1, parts: 1, size: 0 }).ok).toBe(false);
    for (const args of [{ name: "a" }, { name: "a", before: "x" }, { name: "a", after: "x" }, { name: "a", part: 1, parts: 1 }]) {
      expect(checkBoxArgs("computer_put", args, COMPUTER_EDIT_MINOR).ok).toBe(false);
    }
  });

  it("names a file of ~/Sylo, never a way out of it or a staged name", () => {
    for (const name of ["../x", "/x", "a//b", `app/${COMPUTER_STAGED_PREFIX}1-2`]) {
      expect(check({ name }).ok, name).toBe(false);
    }
  });

  it("is told apart from a file written whole, whose answer says how many hidden keys stayed in it from minor 51 and nothing of them before", () => {
    expect(BOX_MINOR).toBeGreaterThanOrEqual(COMPUTER_KEPT_PUT_MINOR);
    expect(readBoxComputerPutKept('{"put":12,"kept":2}')).toBe(2);
    for (const text of ['{"put":12}', '{"put":12,"kept":-1}', '{"put":12,"kept":"2"}', "{}", "nope"]) {
      expect(readBoxComputerPutKept(text), text).toBe(0);
    }
  });

  it("answers how many times the text was there, and nothing else", () => {
    expect(readBoxComputerEdit('{"found":2}')).toBe(2);
    for (const text of ['{"found":-1}', '{"found":1,"text":"x"}', "{}", "nope"]) {
      expect(readBoxComputerEdit(text), text).toBeUndefined();
    }
  });
});
