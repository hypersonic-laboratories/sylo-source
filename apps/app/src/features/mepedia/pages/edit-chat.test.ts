import { describe, expect, it } from "vitest";

import { YOU } from "../types";
import { addDraft, changeDraft, editChoices, valueDraft, whose } from "./edit-chat";

const ana = { id: "s-ana", name: "Ana Souza" };
const you = { id: YOU, name: "You" };

describe("what the Edit sheet drafts in Chat", () => {
  it("names the page it is about, in the person's words for it", () => {
    expect(whose(ana)).toBe("Ana Souza’s page");
    expect(whose(you)).toBe("your page");
    expect(changeDraft(ana)).toBe("On Ana Souza’s page: change ");
    expect(addDraft(you)).toBe("On your page: add ");
  });

  it("offers changing and adding, and no picture row that says pictures are coming: the box's own picture control does that", () => {
    const choices = editChoices(ana);
    expect(choices.map((choice) => choice.label)).toEqual(["Change a detail", "Add something"]);
    expect(choices.map((choice) => choice.draft)).toEqual([changeDraft(ana), addDraft(ana)]);
    expect(JSON.stringify(choices)).not.toMatch(/picture|photo|soon/i);
  });

  it("drafts a change to one box row with what it says now, and leaves its citations out", () => {
    const row = { label: "Lives in", runs: [{ text: "Porto" }, { text: " [1]", cite: 1 }] };
    expect(valueDraft(ana, row)).toBe("On Ana Souza’s page: change “Lives in” (now Porto) to ");
  });

  it("leaves the end open for the person to finish", () => {
    for (const draft of [changeDraft(ana), addDraft(ana), valueDraft(ana, { label: "Role", runs: [{ text: "Designer" }] })]) {
      expect(draft.endsWith(" ")).toBe(true);
    }
  });
});
