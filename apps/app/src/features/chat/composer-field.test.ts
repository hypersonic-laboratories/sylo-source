import { describe, expect, it } from "vitest";

import { buttonLift, fieldBox, fieldMaxHeight, HINT_LINES, oneLineRow } from "./composer-field";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, enc: "utf8"): string };
const composer = fs.readFileSync(new URL("./Composer.tsx", import.meta.url), "utf8");
const voiceRow = fs.readFileSync(new URL("../voice/VoiceRow.tsx", import.meta.url), "utf8");

describe("the composer field's box", () => {
  it("is the capsule's row for one line, whatever the line height", () => {
    for (const lineHeight of [24, 21, 22, 26]) {
      const box = fieldBox(44, lineHeight);
      expect(box.paddingVertical * 2 + box.lineHeight).toBe(box.minHeight);
      expect(box.minHeight).toBe(44);
    }
  });

  it("sets its own line height, so the platform's font metrics never decide where the words sit", () => {
    expect(fieldBox(44, 24).lineHeight).toBe(24);
  });

  it("draws its hint on one line, by the composer: the platform's own wraps a long one", () => {
    expect(HINT_LINES).toBe(1);
    const field = composer.slice(composer.indexOf("<TextInput"), composer.indexOf("/>", composer.indexOf("<TextInput")));
    expect(field).not.toMatch(/\bplaceholder=/);
    expect(composer).toMatch(/numberOfLines=\{HINT_LINES\}/);
    expect(composer).toMatch(/\.\.\.fieldBox\(FIELD_MIN, lh\)/);
    expect(composer).toMatch(/textAlignVertical: "center"/);
  });
});

describe("the buttons beside the field", () => {
  it("sit on the field's one-line box: lifted by half of what the row is taller than the buttons, never lowered", () => {
    expect(buttonLift(44, 44)).toBe(0);
    expect(buttonLift(54, 44)).toBe(5);
    expect(buttonLift(61, 44)).toBe(8.5);
    expect(buttonLift(40, 44)).toBe(0);
  });

  it("are all lifted by the row the one-line probe measured: the plus, the send circle and the mic", () => {
    expect(composer).toMatch(/buttonLift\(row, FIELD_MIN\)/);
    expect(composer).toMatch(/lift=\{lift\}/);
    expect(composer.match(/marginBottom: lift/g)).toHaveLength(2);
    expect(voiceRow).toMatch(/bottom: lift,/);
  });
});

describe("the one-line row", () => {
  it("is the probe's line and the field's padding, at least the 44 pt hit height", () => {
    // 100% text: a 22 pt line in the 44 pt row (10 pt padding each side)
    expect(oneLineRow(22, 44, 22)).toBe(44);
    // 200% text: the probe's line doubled, the padding the field's own
    expect(oneLineRow(44, 44, 22)).toBe(66);
    expect(buttonLift(oneLineRow(44, 44, 22), 44)).toBe(11);
    // a probe shorter than the line (a font that takes less) never makes the row smaller than the hit height
    expect(oneLineRow(18, 44, 22)).toBe(44);
  });

  it("depends on the probe alone: a field laid out tall in the render that clears it leaves the lift at its one-line value", () => {
    // the field's box (a 6 line field at 22 pt lines, still reported for a layout pass after it is cleared) is not an input to the row
    const tall = 6 * 22 + 22;
    expect(oneLineRow(22, 44, 22)).toBe(44);
    expect(buttonLift(oneLineRow(22, 44, 22), 44)).toBe(0);
    expect(buttonLift(tall, 44)).toBeGreaterThan(0); // what the field's own box would have lifted them by
    // and the composer never reads the field's box: its row is set from the probe's layout alone
    expect(composer.match(/setRow\(/g)).toHaveLength(1);
    const probe = composer.slice(composer.indexOf("<RNText"), composer.indexOf("</RNText>"));
    expect(probe).toMatch(/setRow\(oneLineRow\(e\.nativeEvent\.layout\.height, FIELD_MIN, lh\)\)/);
    expect(probe).toMatch(/numberOfLines=\{1\}/);
    expect(composer).toMatch(/probe: \{ position: "absolute", top: 0, opacity: 0/);
    const box = composer.slice(composer.indexOf("<View style={styles.inputBox}"), composer.indexOf("<RNText"));
    expect(box).not.toMatch(/onLayout/);
  });
});

describe("fieldMaxHeight", () => {
  it("changes with each clear, and by an amount no one sees, so the layout measures the field again", () => {
    const a = fieldMaxHeight(6, 24, 44, 0);
    const b = fieldMaxHeight(6, 24, 44, 1);
    expect(a).toBe(24 * 6 + 20);
    expect(b).not.toBe(a);
    expect(b - a).toBeLessThan(1);
    expect(fieldMaxHeight(6, 24, 44, 2)).toBe(a);
  });
});
