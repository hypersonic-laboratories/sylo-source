import { describe, expect, it } from "vitest";

import { droppedPasteText, insertAt, isEditable, shouldAutofocus, strayPasteText } from "./composerCatch";

const base = { types: ["text/plain"], text: "words from a dictation tool", composerReady: true } as const;

describe("strayPasteText", () => {
  it("takes a text paste that lands on the page body", () => {
    expect(strayPasteText({ ...base, target: { tagName: "BODY" } })).toBe("words from a dictation tool");
  });
  it("takes one that lands on a button or a div (focus left on the session list)", () => {
    expect(strayPasteText({ ...base, target: { tagName: "BUTTON" } })).toBe("words from a dictation tool");
    expect(strayPasteText({ ...base, target: { tagName: "DIV" } })).toBe("words from a dictation tool");
  });
  it("leaves a paste into any field alone (the composer itself, the rename box)", () => {
    expect(strayPasteText({ ...base, target: { tagName: "TEXTAREA" } })).toBeNull();
    expect(strayPasteText({ ...base, target: { tagName: "INPUT" } })).toBeNull();
    expect(strayPasteText({ ...base, target: { tagName: "DIV", isContentEditable: true } })).toBeNull();
  });
  it("leaves a paste inside a sheet to the sheet", () => {
    expect(strayPasteText({ ...base, target: { tagName: "DIV", inDialog: true } })).toBeNull();
  });
  it("leaves files and pictures to the file handler", () => {
    expect(strayPasteText({ ...base, types: ["Files"], target: { tagName: "BODY" } })).toBeNull();
    expect(strayPasteText({ ...base, types: ["text/plain", "Files"], target: { tagName: "BODY" } })).toBeNull();
  });
  it("does nothing when there is no composer to take it, or the page already used the paste", () => {
    expect(strayPasteText({ ...base, composerReady: false, target: { tagName: "BODY" } })).toBeNull();
    expect(strayPasteText({ ...base, defaultPrevented: true, target: { tagName: "BODY" } })).toBeNull();
  });
  it("ignores an empty paste", () => {
    expect(strayPasteText({ ...base, text: "", target: { tagName: "BODY" } })).toBeNull();
  });
});

describe("shouldAutofocus", () => {
  it("focuses the composer on a keyboard-and-mouse device when nothing else holds focus", () => {
    expect(shouldAutofocus({ finePointer: true, composerReady: true, active: { tagName: "BODY" } })).toBe(true);
    expect(shouldAutofocus({ finePointer: true, composerReady: true, active: { tagName: "BUTTON" } })).toBe(true);
    expect(shouldAutofocus({ finePointer: true, composerReady: true, active: null })).toBe(true);
  });
  it("never on a phone's browser (the keyboard would jump up)", () => {
    expect(shouldAutofocus({ finePointer: false, composerReady: true, active: { tagName: "BODY" } })).toBe(false);
  });
  it("never over a field that has the focus, or a dialog", () => {
    expect(shouldAutofocus({ finePointer: true, composerReady: true, active: { tagName: "INPUT" } })).toBe(false);
    expect(shouldAutofocus({ finePointer: true, composerReady: true, active: { tagName: "BUTTON", inDialog: true } })).toBe(false);
  });
  it("waits until the composer takes words", () => {
    expect(shouldAutofocus({ finePointer: true, composerReady: false, active: { tagName: "BODY" } })).toBe(false);
  });
});

describe("isEditable", () => {
  it("knows fields from everything else", () => {
    expect(isEditable({ tagName: "textarea" })).toBe(true);
    expect(isEditable({ tagName: "A" })).toBe(false);
    expect(isEditable(null)).toBe(false);
  });
});

// Chrome on macOS before M157 drops a paste whose clipboard changed just before Cmd+V: the paste event carries the text, beforeinput says
// insertFromPaste with no data and no input follows (crbug.com/568453825). A dictation tool that pastes at once hits it.
describe("droppedPasteText", () => {
  const w = { text: "dictated words", prevented: false, inserted: false, before: "a draft ", after: "a draft " } as const;
  it("puts back a text paste the browser accepted and then inserted nothing", () => {
    expect(droppedPasteText(w)).toBe("dictated words");
    expect(droppedPasteText({ ...w, before: "", after: "" })).toBe("dictated words");
  });
  it("leaves a paste the browser inserted alone", () => {
    expect(droppedPasteText({ ...w, inserted: true, after: "a draft dictated words" })).toBeNull();
    // a browser that inserts without saying insertFromPaste still changes the field
    expect(droppedPasteText({ ...w, after: "a draft dictated words" })).toBeNull();
  });
  it("leaves a paste the page took (files, a stray paste the composer already caught)", () => {
    expect(droppedPasteText({ ...w, prevented: true })).toBeNull();
  });
  it("ignores an empty paste", () => {
    expect(droppedPasteText({ ...w, text: "" })).toBeNull();
  });
});

describe("insertAt", () => {
  it("replaces the selection the paste was aimed at and puts the caret after the words", () => {
    expect(insertAt("IO link is genuine, ", 20, 20, "test it")).toEqual({ value: "IO link is genuine, test it", caret: 27 });
    expect(insertAt("one TWO three", 4, 7, "2")).toEqual({ value: "one 2 three", caret: 5 });
  });
  it("clamps a selection the field no longer has", () => {
    expect(insertAt("abc", 9, 12, "d")).toEqual({ value: "abcd", caret: 4 });
    expect(insertAt("abc", 2, 1, "X")).toEqual({ value: "abXc", caret: 3 });
  });
});
