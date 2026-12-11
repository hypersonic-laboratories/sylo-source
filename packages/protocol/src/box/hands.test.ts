// Acting on a page as a person's hands do (rule 200, change `whole-page-and-hands`): the other mouse button and a double click, a pointer brought over a node, forward
// and reload beside back, and a text of several lines. Each is of minor 42, and the press a call carries for the judge is never less than a click's.
import { describe, expect, it } from "vitest";
import { browserCall } from "./checkout.ts";
import { boxCommandCode, boxOps, checkBoxArgs, classifyBoxOp, observingOps, pageActingOps, usesWholePage, WHOLE_PAGE_MINOR } from "./ops.ts";

const node = { ref: "e1", role: "button", name: "Delete" };
const field = { ref: "e2", role: "textbox", name: "Message" };
const known = [node, field, { ref: "e3", role: "tab", name: "Files" }];

describe("the box's ops for a person's hands", () => {
  it("lists hover, forward and reload from minor 42, each acting on the page and answering with an observation", () => {
    for (const op of ["hover", "forward", "reload"]) {
      expect(boxOps.includes(op) && pageActingOps.has(op) && observingOps.has(op), op).toBe(true);
      expect(classifyBoxOp(op), op).toMatchObject({ class: "change", own: false });
      const args = op === "hover" ? node : {};
      expect(checkBoxArgs(op, args, WHOLE_PAGE_MINOR - 1), op).toEqual({ ok: false, code: "unsupported" });
      expect(checkBoxArgs(op, { ...args, window: "w2", frames: "top", layout: "rich" }, WHOLE_PAGE_MINOR), op).toEqual({ ok: true });
      expect(usesWholePage(op, args), op).toBe(true);
    }
    expect(checkBoxArgs("hover", {}, WHOLE_PAGE_MINOR)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("reload", { resend: true })).toEqual({ ok: true });
    expect(checkBoxArgs("reload", { resend: false })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("forward", { resend: true })).toEqual({ ok: false, code: "invalid_args" });
  });

  it("takes the right button or a count of two on a click by ref, from minor 42, and never both", () => {
    for (const more of [{ button: "right" }, { count: 2 }]) {
      expect(checkBoxArgs("click", { ...node, ...more }, WHOLE_PAGE_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
      expect(checkBoxArgs("click", { ...node, ...more }, WHOLE_PAGE_MINOR)).toEqual({ ok: true });
    }
    for (const more of [{ button: "left" }, { button: "middle" }, { count: 1 }, { count: 3 }, { button: "right", count: 2 }]) {
      expect(checkBoxArgs("click", { ...node, ...more }), JSON.stringify(more)).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkBoxArgs("click_at", { x: 1, y: 1, count: 2 })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click", node, WHOLE_PAGE_MINOR - 1)).toEqual({ ok: true });
  });

  it("takes a text with line breaks only with multiline, which an earlier minor does not list, and one line as ever", () => {
    const text = "Dear Ana,\n\nThank you.";
    expect(checkBoxArgs("type", { ...field, text })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("type", { ...field, text, multiline: true })).toEqual({ ok: true });
    expect(checkBoxArgs("type", { ...field, text, multiline: true }, WHOLE_PAGE_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("type", { ...field, text: "one line" }, WHOLE_PAGE_MINOR - 1)).toEqual({ ok: true });
    expect(checkBoxArgs("type", { ...field, text: "one line", multiline: true })).toEqual({ ok: true });
    // Only the line feed: no other control character, no separator that would show another text than the one sent.
    for (const bad of ["a\rb", "a\tb", "a b", "a‮b", "a\u0000b"]) {
      expect(checkBoxArgs("type", { ...field, text: bad, multiline: true }), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkBoxArgs("select", { ref: "e2", role: "combobox", option: "a\nb" })).toEqual({ ok: false, code: "invalid_args" });
  });

  it("lets back take the layout an observing op takes, from minor 42", () => {
    expect(checkBoxArgs("back", { layout: "rich" }, WHOLE_PAGE_MINOR)).toEqual({ ok: true });
    expect(checkBoxArgs("back", { layout: "rich" }, WHOLE_PAGE_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("back", {}, 1)).toEqual({ ok: true });
  });

  it("says a reload or a forward that failed part way may have acted, and one with nothing to go to was not found", () => {
    expect(boxCommandCode("reload", "failed", "failed")).toBe("interrupted");
    expect(boxCommandCode("forward", "refused", "not_found")).toBe("not_found");
    expect(boxCommandCode("reload", "refused", "wrong_kind")).toBe("invalid_flag_value");
    expect(boxCommandCode("hover", "refused", "obscured")).toBe("page_changed");
  });
});

describe("the calls sylo browser makes for a person's hands", () => {
  it("a double click and a right click on a control are the press a click on it is, judged before they go", () => {
    expect(browserCall("click", { ref: "e1", double: true }, known, [])).toEqual({
      ok: true,
      op: "click",
      args: { ...node, count: 2 },
      press: { control: { role: "button", name: "Delete" } },
    });
    expect(browserCall("click", { ref: "e1", right: true }, known, [])).toEqual({
      ok: true,
      op: "click",
      args: { ...node, button: "right" },
      press: { control: { role: "button", name: "Delete" } },
    });
    expect(browserCall("click", { ref: "e3", double: true }, known, [])).toEqual({
      ok: true,
      op: "click",
      args: { ref: "e3", role: "tab", name: "Files", count: 2 },
    });
  });

  it("refuses both at once, and either with a point", () => {
    expect(browserCall("click", { ref: "e1", double: true, right: true }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
    expect(browserCall("click", { x: 4, y: 5, double: true }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
    expect(browserCall("click", { x: 4, y: 5, right: true }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
  });

  it("a press held down is a point's: its seconds go as `hold`, and with a ref they are refused", () => {
    expect(browserCall("click", { x: 4, y: 5, hold: 10 }, known, [])).toEqual({ ok: true, op: "click_at", args: { x: 4, y: 5, hold: 10 } });
    expect(browserCall("click", { ref: "e1", hold: 10 }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
    expect(browserCall("click", { x: 4, hold: 10 }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
  });

  it("a hover names its node and presses nothing", () => {
    expect(browserCall("hover", { ref: "e1" }, known, [])).toEqual({ ok: true, op: "hover", args: node });
    expect(browserCall("hover", {}, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
    expect(browserCall("hover", { ref: "e9" }, known, [])).toEqual({ ok: false, code: "page_changed" });
  });

  it("forward and a plain reload press nothing; a reload that sends a form again is the press Enter in the form is", () => {
    expect(browserCall("forward", {}, known, [])).toEqual({ ok: true, op: "forward", args: {} });
    expect(browserCall("reload", {}, known, [])).toEqual({ ok: true, op: "reload", args: {} });
    expect(browserCall("reload", { resend: true }, known, [])).toEqual({ ok: true, op: "reload", args: { resend: true }, press: { key: "enter" } });
  });

  it("a text with line breaks says multiline, with every kind of line break made a line feed; one line says nothing new", () => {
    expect(browserCall("type", { ref: "e2", text: "a\r\nb\rc\nd" }, known, [])).toEqual({
      ok: true,
      op: "type",
      args: { ...field, text: "a\nb\nc\nd", multiline: true },
    });
    expect(browserCall("type", { ref: "e2", text: "one line", clear: true }, known, [])).toEqual({
      ok: true,
      op: "type",
      args: { ...field, text: "one line", clear: true },
    });
  });
});

describe("waiting on a condition (rule 201)", () => {
  const base = { seconds: 5 };

  it("takes gone, or a node with what it is waited for, from minor 42 alone", () => {
    for (const more of [{ gone: "Loading" }, { ref: "e1", role: "button", name: "Delete", until: "enabled" }]) {
      expect(checkBoxArgs("wait", { ...base, ...more }, WHOLE_PAGE_MINOR - 1), JSON.stringify(more)).toEqual({ ok: false, code: "invalid_args" });
      expect(checkBoxArgs("wait", { ...base, ...more }, WHOLE_PAGE_MINOR), JSON.stringify(more)).toEqual({ ok: true });
      expect(usesWholePage("wait", { ...base, ...more })).toBe(true);
    }
    expect(usesWholePage("wait", { ...base, text: "Results" })).toBe(false);
    for (const until of ["enabled", "gone", "visible"]) {
      expect(checkBoxArgs("wait", { ...base, ref: "e1", role: "button", until })).toEqual({ ok: true });
    }
  });

  it("waits for one thing, a node comes with its role and its until, and the seconds stay within the cap", () => {
    for (const bad of [
      { text: "a", gone: "b" },
      { gone: "b", ref: "e1", role: "button", until: "gone" },
      { ref: "e1", role: "button" },
      { ref: "e1", until: "gone" },
      { until: "gone" },
      { ref: "e1", role: "button", until: "hidden" },
      { ref: "e1", role: "heading", until: "gone" },
      { gone: "" },
      { gone: "x".repeat(101) },
    ]) {
      expect(checkBoxArgs("wait", { ...base, ...bad }), JSON.stringify(bad)).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkBoxArgs("wait", { seconds: 31, gone: "x" })).toEqual({ ok: false, code: "invalid_args" });
  });

  it("the call sylo browser wait makes names the node by what the run last read, and judges nothing", () => {
    expect(browserCall("wait", { gone: "Loading", seconds: 10 }, known, [])).toEqual({ ok: true, op: "wait", args: { seconds: 10, gone: "Loading" } });
    expect(browserCall("wait", { ref: "e1", until: "enabled" }, known, [])).toEqual({ ok: true, op: "wait", args: { seconds: 5, ...node, until: "enabled" } });
    expect(browserCall("wait", { ref: "e1" }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
    expect(browserCall("wait", { until: "gone" }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
    expect(browserCall("wait", { ref: "e9", until: "gone" }, known, [])).toEqual({ ok: false, code: "page_changed" });
    expect(browserCall("wait", { text: "a", gone: "b" }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
  });
});

describe("answering a page's own dialog (rule 202)", () => {
  it("click takes dialog, accept or dismiss, from minor 42 alone, and no other op does", () => {
    for (const dialog of ["accept", "dismiss"]) {
      expect(checkBoxArgs("click", { ...node, dialog }, WHOLE_PAGE_MINOR - 1)).toEqual({ ok: false, code: "invalid_args" });
      expect(checkBoxArgs("click", { ...node, dialog }, WHOLE_PAGE_MINOR)).toEqual({ ok: true });
    }
    for (const dialog of ["ok", "", true, "Accept"]) {
      expect(checkBoxArgs("click", { ...node, dialog }), String(dialog)).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(checkBoxArgs("click", { ...node, dialog: "accept", count: 2 })).toEqual({ ok: true });
    // The question an accept is for comes with it, and with nothing else.
    expect(checkBoxArgs("click", { ...node, dialog: "accept", asked: "Delete this item?" })).toEqual({ ok: true });
    expect(checkBoxArgs("click", { ...node, dialog: "dismiss", asked: "Delete this item?" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click", { ...node, asked: "Delete this item?" })).toEqual({ ok: false, code: "invalid_args" });
    expect(checkBoxArgs("click", { ...node, dialog: "accept", asked: "a\nb" })).toEqual({ ok: false, code: "invalid_args" });
    for (const [op, args] of [
      ["press", { keys: "enter" }],
      ["click_at", { x: 1, y: 1 }],
      ["hover", node],
      ["type", { ...field, text: "x" }],
    ] as const) {
      expect(checkBoxArgs(op, { ...args, dialog: "accept" }), op).toEqual({ ok: false, code: "invalid_args" });
    }
    expect(usesWholePage("click", { ...node, dialog: "dismiss" })).toBe(true);
  });

  it("a click that answers OK is a press whatever it is on, so it is always judged; one that answers Cancel is the click it was", () => {
    expect(browserCall("click", { ref: "e3", dialog: "accept" }, known, [])).toEqual({
      ok: true,
      op: "click",
      args: { ref: "e3", role: "tab", name: "Files", dialog: "accept" },
      press: { control: { role: "tab", name: "Files" } },
    });
    expect(browserCall("click", { ref: "e3", dialog: "dismiss" }, known, [])).toEqual({
      ok: true,
      op: "click",
      args: { ref: "e3", role: "tab", name: "Files", dialog: "dismiss" },
    });
    expect(
      browserCall("click", { ref: "e1", dialog: "accept" }, known, []).ok && browserCall("click", { ref: "e1", dialog: "accept" }, known, []),
    ).toMatchObject({
      press: { control: { role: "button", name: "Delete" } },
    });
  });

  it("is a click by ref's: a point takes none, and no other word than accept or dismiss", () => {
    expect(browserCall("click", { x: 4, y: 5, dialog: "accept" }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
    expect(browserCall("click", { ref: "e1", dialog: "yes" }, known, [])).toEqual({ ok: false, code: "invalid_flag_value" });
  });
});
