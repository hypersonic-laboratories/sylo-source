import ts from "typescript";
import { describe, expect, test } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { HIT_TARGET } from "../../ui/hit-area";
import { STEP_BUTTON, STEP_DISC } from "./step-layout";

const read = (file: string) => {
  const text = ts.sys.readFile(filePathOf(new URL(file, import.meta.url)));
  if (text === undefined) throw new Error(`can't read ${file}`);
  return text;
};

describe("a Settings stepper's − and + (every one: Phone calls, Autonomy, Advanced)", () => {
  test("is a laid-out press box of at least 44 each way, the one floor, the 32 pt disc drawn inside it", () => {
    expect(STEP_BUTTON.width).toBe(HIT_TARGET);
    expect(STEP_BUTTON.height).toBe(HIT_TARGET);
    expect(STEP_BUTTON.width).toBeGreaterThanOrEqual(44);
    expect(STEP_BUTTON.height).toBeGreaterThanOrEqual(44);
    expect(STEP_DISC).toBeLessThanOrEqual(STEP_BUTTON.width);
    const source = read("./controls.tsx");
    // the press is the box; the disc is a View inside it and the web ignores hitSlop, so no slop stands in for the box
    expect(source).toMatch(/stepButton: STEP_BUTTON,/);
    expect(source).toMatch(/style=\{\[styles\.stepButton, \{ opacity: off \? 0\.4 : 1 \}\]\}/);
    expect(source).toMatch(/<View style=\{\[styles\.stepDisc, \{ backgroundColor: well \}\]\}>/);
    expect(source).not.toMatch(/stepButton: \{ width: 32/);
    const button = source.slice(source.indexOf("const button = (by: 1 | -1)"), source.indexOf("return (\n    <View\n      style={styles.stepRow}"));
    expect(button).not.toMatch(/hitSlop/);
  });
});
