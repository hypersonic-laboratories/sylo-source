// The line over a note from another chat: its first line, read from the message id, never a bubble of the person's.
import { crossNoteId, crossNoteOf, crossNoteText } from "@sylo/protocol/cross-note";
import { describe, expect, it } from "vitest";

describe("a note from another chat or task", () => {
  it("is told by its id: the sender's line and the words", () => {
    expect(crossNoteOf(crossNoteId("1"), crossNoteText("from main", "Ask about the window seat"))).toEqual({
      from: "from main",
      words: "Ask about the window seat",
    });
    expect(crossNoteOf("m-1", "from main\nwords")).toBeUndefined();
  });

  it("needs a first line: a note with none is no note", () => {
    expect(crossNoteOf("note-2", "no break")).toBeUndefined();
    expect(crossNoteOf("note-2", "\nwords")).toBeUndefined();
  });
});
