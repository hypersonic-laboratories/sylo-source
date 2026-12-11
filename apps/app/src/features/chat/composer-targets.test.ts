import ts from "typescript";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { HIT_TARGET } from "../../ui/hit-area";
import { DISC, DISC_INSET, PRESS_BOX } from "./composer-targets";

/** TypeScript's own reader: the app's tests have no Node types. */
const read = (file: string) => {
  const text = ts.sys.readFile(filePathOf(new URL(file, import.meta.url)));
  if (text === undefined) throw new Error(`can't read ${file}`);
  return text;
};

describe("the composer's + and Send are HIT_TARGET to press, each way, as laid out (the web ignores hitSlop)", () => {
  test("the press box is the app's 44, with the 34 pt disc centred in it", () => {
    expect(HIT_TARGET).toBe(44);
    expect(PRESS_BOX.width).toBeGreaterThanOrEqual(HIT_TARGET);
    expect(PRESS_BOX.height).toBeGreaterThanOrEqual(HIT_TARGET);
    expect(DISC).toBe(34);
    expect(DISC + 2 * DISC_INSET).toBe(PRESS_BOX.height);
  });

  test("the box is no taller than the capsule's one-line row, so the composer does not grow", () => {
    const composer = read("./Composer.tsx");
    expect(composer).toMatch(/const FIELD_MIN = layout\.hit;/);
    expect(PRESS_BOX.height).toBe(HIT_TARGET);
  });

  test.each([
    ["Send", "./Trailing.tsx"],
    ["the +", "./attachments/AddAttachment.tsx"],
  ])("%s is pressed through the box, never a margin around a 34 pt press area or a hitSlop", (_name, file) => {
    const source = read(file);
    expect(source).toMatch(/containerStyle=\{PRESS_BOX\}/);
    expect(source).not.toMatch(/hitSlop=\{[1-9]/);
    expect(source).not.toMatch(/margin: \(\w+ - SLOT\) \/ 2/);
    // one disc size, taken from the one place
    expect(source).toMatch(/const SLOT = DISC;/);
    expect(source).not.toMatch(/const SLOT = \d/);
  });
});
