import { describe, expect, it } from "vitest";

import { isEditableHubItem, NOT_EDITABLE_LINE } from "./hub-item.ts";

describe("what a person may do with a Hub item", () => {
  it("edits what the Hub holds whole: a skill and a soul, as text", () => {
    expect(isEditableHubItem({ kind: "skill" })).toBe(true);
    expect(isEditableHubItem({ kind: "soul" })).toBe(true);
  });

  it("edits an app that runs from a bundle the Hub holds, which is open source like a skill", () => {
    expect(isEditableHubItem({ kind: "app", runtime: "isolate" })).toBe(true);
  });

  it("never edits an app built into Sylo: it has no source in the Hub to copy", () => {
    expect(isEditableHubItem({ kind: "app" })).toBe(false);
    expect(isEditableHubItem({ kind: "app", runtime: undefined })).toBe(false);
  });

  it("says so in plain words, and of an app built into Sylo, not of every app", () => {
    expect(NOT_EDITABLE_LINE).toContain("an app built into Sylo");
    expect(NOT_EDITABLE_LINE).not.toMatch(/\b(agent|assistant|bot)\b|\u2014/iu);
  });
});
