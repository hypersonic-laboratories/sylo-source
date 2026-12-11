// The chat's import card asks for the sources itself (D2): the store's marker, which a read of one source needs, comes with the sources list, and Mepedia's screens
// were the only ones that asked for it, so after the app was reopened every card read from a source nobody had loaded. Read as text: the card is a screen component.
import { describe, expect, test } from "vitest";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string | URL, encoding: "utf8"): string };
const readFileSync = fs.readFileSync;

const card = readFileSync(new URL("./SourceBubble.tsx", import.meta.url), "utf8");

describe("SourceBubble", () => {
  test("watches the sources list while a card is on screen, and wants its own source", () => {
    expect(card).toContain("useWatchSources(liveSources);");
    expect(card).toContain("importReadings.want(source)");
  });

  test("says its first line from the way its source is held, never a guessed one", () => {
    expect(card).toContain("const way = reading === undefined ? undefined : wayOf(reading);");
    expect(card).toContain("bubbleText(item.text, way)");
  });

  test("draws the second line from the server's status alone, no counting of its own (C1)", () => {
    expect(card).toContain("readingLine(reading)");
    expect(card).not.toMatch(/importResult|bubbleWay|heldLines/u);
  });
});
