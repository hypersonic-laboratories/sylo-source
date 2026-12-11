// The note a screen shows when its control moved to another screen: whole words in a band of its own, never the header's one cut line. The words are tested in
// live/waiting.test.ts (`takeoverNote`); the screen is a React Native component the node tests do not render, so this reads its source: every layout draws the one
// note (the wide panel's, the phone's portrait header, the landscape column), and no layout puts the note in the header's single line again.
import { describe, expect, it } from "vitest";

// the app's tests have no Node types: the few calls this one makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const url = node.getBuiltinModule("node:url") as { fileURLToPath(url: URL): string };
const read = (name: string) =>
  fs
    .readFileSync(url.fileURLToPath(new URL(name, import.meta.url)), "utf8")
    .split("\n")
    .filter((line: string) => !line.trim().startsWith("//"))
    .join("\n");
const screen = read("TakeoverScreen.tsx");
const panel = read("TakeoverPanel.tsx");

describe("the takeover's note that control moved to another screen", () => {
  it("is one note from `takeoverNote`, not the header's line", () => {
    expect(screen).toContain("const note = takeoverNote({");
    expect(screen).not.toMatch(/const sub =[^;]*movedAway/);
    expect(screen).not.toContain("CONTROL_MOVED_TEXT");
  });

  it("is drawn whole, wrapped, in the wide panel, the phone's header and the landscape column", () => {
    expect(screen.match(/<HoldNote /g)).toHaveLength(2);
    expect(panel.match(/<HoldNote /g)).toHaveLength(1);
    expect(screen).toContain("note={note}");
  });

  it("is never cut to a single line", () => {
    const note = read("HoldNote.tsx");
    expect(note).not.toContain("numberOfLines");
  });
});
