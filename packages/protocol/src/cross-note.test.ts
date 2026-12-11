import { describe, expect, it } from "vitest";
import { CROSS_NOTE_ID_PREFIX, crossNoteId, crossNoteOf, crossNoteText } from "./cross-note.ts";

describe("a note from another chat or task", () => {
  it("is read back from its id and its first line, and no other message is one", () => {
    const id = crossNoteId("abc");
    expect(id.startsWith(CROSS_NOTE_ID_PREFIX)).toBe(true);
    expect(crossNoteOf(id, crossNoteText("from main", "the flight moved"))).toEqual({ from: "from main", words: "the flight moved" });
    expect(crossNoteOf("abc", crossNoteText("from main", "x"))).toBeUndefined();
    expect(crossNoteOf(id, "no sender line")).toBeUndefined();
  });
});
