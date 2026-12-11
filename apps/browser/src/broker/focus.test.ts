// Which focused elements take the person's typing (the browser-box spec, rule 127).
import { describe, expect, it } from "vitest";
import { takesText } from "./browser.ts";

const node = (nodeName: string, ...attributes: string[]) => ({ backendNodeId: 1, nodeName, attributes });

describe("an element that takes typed text", () => {
  it("is a text area, an input of a kind that types, or an editable element", () => {
    expect(takesText(node("TEXTAREA"))).toBe(true);
    expect(takesText(node("INPUT"))).toBe(true);
    expect(takesText(node("INPUT", "type", "email"))).toBe(true);
    expect(takesText(node("INPUT", "type", "PASSWORD"))).toBe(true);
    // An element Chrome takes as editable: an editing host, a child of one, or the body of a document in design mode, whatever its attributes.
    expect(takesText(node("DIV", "contenteditable", "true"), true)).toBe(true);
    expect(takesText(node("B"), true)).toBe(true);
    expect(takesText(node("BODY"), true)).toBe(true);
  });

  it("is not a button, a box to tick, a slider, a read-only or disabled field, or an ordinary element", () => {
    for (const type of ["button", "checkbox", "radio", "range", "submit", "file", "color", "image", "hidden", "reset"]) {
      expect(takesText(node("INPUT", "type", type))).toBe(false);
    }
    expect(takesText(node("INPUT", "readonly", ""))).toBe(false);
    expect(takesText(node("TEXTAREA", "disabled", ""))).toBe(false);
    expect(takesText(node("TEXTAREA", "readonly", ""))).toBe(false);
    // The attribute alone doesn't make an element editable (Chrome says whether it is), and an editable input or text area is still told by its own.
    expect(takesText(node("DIV", "contenteditable", "true"))).toBe(false);
    expect(takesText(node("DIV", "contenteditable", "false"))).toBe(false);
    expect(takesText(node("INPUT", "readonly", ""), true)).toBe(false);
    expect(takesText(node("BODY"))).toBe(false);
    expect(takesText(node("SELECT"))).toBe(false);
    expect(takesText(node("A", "href", "/x"))).toBe(false);
  });
});
