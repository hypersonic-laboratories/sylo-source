// The hands on a page's own widgets (change `hard-widgets`): an upload of several files to one field, and a scroll inside the panel a node is in,
// both from minor 46, and what your Sylo answers itself for an older browser.
import { describe, expect, it } from "vitest";
import { browserCall } from "./checkout.ts";
import { BOX_MINOR } from "./frames.ts";
import { checkBoxArgs, HARD_WIDGETS_MINOR, LISTED_OPTION_ROLES, usesHardWidgets } from "./ops.ts";

const PART = { ref: "e9", role: "button", name: "Add photos", file: "a.jpg", part: 1, parts: 1, size: 3, data: "AAAA" };

describe("the hands on a page's own widgets", () => {
  it("is minor 46, and the box speaks it", () => {
    expect(HARD_WIDGETS_MINOR).toBe(46);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(HARD_WIDGETS_MINOR);
  });

  it("takes an upload part's `several` from minor 46 only, as first, next or last", () => {
    for (const several of ["first", "next", "last"]) {
      expect(checkBoxArgs("upload", { ...PART, several }, HARD_WIDGETS_MINOR), several).toEqual({ ok: true });
      expect(checkBoxArgs("upload", { ...PART, several }, HARD_WIDGETS_MINOR - 1), several).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkBoxArgs("upload", { ...PART, several: "all" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("upload", PART, HARD_WIDGETS_MINOR - 1)).toEqual({ ok: true });
  });

  it("takes a scroll with a ref and a direction together, and still none with neither or an amount without a direction", () => {
    const node = { ref: "e4", role: "button", name: "Slot 2" };
    expect(checkBoxArgs("scroll", { ...node, direction: "down", amount: 2 })).toEqual({ ok: true });
    expect(checkBoxArgs("scroll", node)).toEqual({ ok: true });
    expect(checkBoxArgs("scroll", { direction: "up" })).toEqual({ ok: true });
    expect(checkBoxArgs("scroll", {})).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("scroll", { ...node, amount: 2 })).toEqual({ ok: false, code: "invalid_args" });
  });

  it("picks from options alone in a list the page draws, the one set the box and the command line both read", () => {
    expect(LISTED_OPTION_ROLES).toEqual(["option"]);
  });

  it("names the calls an older browser can't take, and no other", () => {
    expect(usesHardWidgets("scroll", { ref: "e4", direction: "down" })).toBe(true);
    expect(usesHardWidgets("upload", { ...PART, several: "first" })).toBe(true);
    expect(usesHardWidgets("scroll", { ref: "e4" })).toBe(false);
    expect(usesHardWidgets("scroll", { direction: "down" })).toBe(false);
    expect(usesHardWidgets("upload", PART)).toBe(false);
  });

  it("makes a scroll of the ref's panel from --ref and --direction, and refuses --screens with a ref alone", () => {
    const known = [{ ref: "e4", role: "button", name: "Slot 2" }];
    expect(browserCall("scroll", { ref: "e4", direction: "down", screens: 2 }, known, [])).toMatchObject({
      ok: true,
      op: "scroll",
      args: { direction: "down", ref: "e4", role: "button", name: "Slot 2", amount: 2 },
    });
    expect(browserCall("scroll", { ref: "e4", screens: 2 }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
    expect(browserCall("scroll", {}, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
  });
});
