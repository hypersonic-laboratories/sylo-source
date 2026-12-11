import { describe, expect, it } from "vitest";
import { filePathOf } from "../../test-support/file-path";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };
const source = fs.readFileSync(filePathOf(new URL("./DetailSheet.tsx", import.meta.url)), "utf8");

describe("DetailSheet's frame after the keyboard goes down", () => {
  it("on Android pads by the measured room and drops it at keyboardDidHide, never leaving it to the keyboard library's avoiding view (it kept the room in a modal)", () => {
    expect(source).toMatch(/"keyboardDidHide", hide/);
    expect(source).toMatch(/paddingBottom: room/);
    expect(source).toMatch(/<KeyboardAvoidingView behavior="padding" style=\{style\}/);
    expect(source).not.toMatch(/enabled=\{keyboardUp\}/);
  });
});
