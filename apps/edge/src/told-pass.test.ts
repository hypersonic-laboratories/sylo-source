// The told writer (`writeTold`): what it keeps of the told pass's items, through the step's told add.
import type { Note, NoteOrigin } from "@sylo/loop/store";
import { describe, expect, it } from "vitest";
import { writeTold } from "./told-pass.ts";

function adds(): { readonly addTold: (text: string, at: number, origin: NoteOrigin) => Promise<Note>; readonly kept: string[] } {
  const kept: string[] = [];
  return {
    kept,
    addTold: async (text, at, given) => {
      kept.push(text);
      return { id: kept.length, at, by: given.by ?? "sylo", text, version: 1, ...(given.told === undefined ? {} : { told: given.told }) };
    },
  };
}

const origin = () => ({ sourceOrigin: { kind: "import", batch: "b", from: "chatgpt" } as const, outside: true });

describe("the told writer", () => {
  it("writes no told note that names a topic the person leaves out, as no fact naming one is written", async () => {
    // Break: told notes about a left-out topic kept and only hidden on read, so they come back the day the topic is taken off the list.
    const notes = adds();
    const items = [
      { n: 1, kind: "suggested" as const, text: "Suggested a ceramic mug as a gift for Marco", quote: "a ceramic mug" },
      { n: 2, kind: "suggested" as const, text: "Suggested Roscioli for dinner in Rome", quote: "Roscioli" },
    ];
    const added = await writeTold(notes, [], items, origin, { by: "import", from: "chatgpt", now: 1, leaveOut: ["Marco"] });
    expect(added).toBe(1);
    expect(notes.kept).toEqual(["Suggested Roscioli for dinner in Rome"]);
  });

  it("writes no told note that says what one kept already says", async () => {
    const notes = adds();
    const held: Note = { id: 4, at: 0, by: "import", text: "Suggested Roscioli for dinner in Rome", version: 1, told: "suggested" };
    const added = await writeTold(notes, [held], [{ n: 1, kind: "suggested", text: "suggested roscioli for dinner in rome.", quote: "Roscioli" }], origin, {
      by: "import",
      now: 1,
      leaveOut: [],
    });
    expect(added).toBe(0);
  });
});
