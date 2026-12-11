// A locked toggle's note belongs to the chat it was said in: it never shows over another chat, and switching away lets go of it.
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { keptIn, noteIn, type SaidNote } from "./note-in-chat";

const said: SaidNote = { thread: "side-a", line: "Set for this chat: it stays Uncensored." };

describe("a note said in one chat", () => {
  test("shows in that chat only, never in another side chat or the main chat", () => {
    expect(noteIn(said, "side-a")).toBe(said.line);
    expect(noteIn(said, "side-b")).toBeNull();
    expect(noteIn(said, null)).toBeNull();
    expect(noteIn({ thread: null, line: "x" }, null)).toBe("x");
    expect(noteIn(null, "side-a")).toBeNull();
  });

  test("is let go once another chat opens, so going back doesn't bring it back", () => {
    expect(keptIn(said, "side-a")).toBe(said);
    expect(keptIn(said, "side-b")).toBeNull();
    expect(noteIn(keptIn(said, "side-b"), "side-a")).toBeNull();
  });
});

describe("the chat screen's locked-toggle note", () => {
  const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
  const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
  test("is kept per chat, and the toggle's press takes the setter of the chat on screen", () => {
    const screen = fs.readFileSync(filePathOf(new URL("../../app/(app)/chat/index.tsx", import.meta.url)), "utf8");
    expect(screen).toContain("const [lockedNote, setLockedNote] = useNoteInChat(thread);");
    expect(screen).toMatch(/\[side !== null, toggleShown, toggleOn, toggleChoice, setLockedNote\]/);
  });
});
