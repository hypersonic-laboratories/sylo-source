// The thread's bones keep the room the real thread's composer takes, from the one number: if they each held a copy they would drift, and the cold start would jump.
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { COMPOSER_CLEAR } from "./composerClear";

function read(relative: string): string {
  return ts.sys.readFile(filePathOf(new URL(relative, import.meta.url))) ?? "";
}

describe("the room under the thread's bones", () => {
  it("is the number it always was (the bones do not move)", () => {
    expect(COMPOSER_CLEAR).toBe(108);
  });

  it("is read by the bones and by Remote's chrome, which adds only the gap above the foot", () => {
    expect(read("./ThreadWait.tsx")).toMatch(/import \{ COMPOSER_CLEAR \} from "\.\/composerClear";/);
    expect(read("./ThreadWait.tsx")).toMatch(/foot === "window" \? insets\.bottom \+ COMPOSER_CLEAR : 0/);
    expect(read("./ThreadWait.tsx")).toMatch(/paddingBottom: clear/);
    expect(read("./ThreadWait.tsx")).not.toMatch(/56 \+ 40/);
    const chrome = read("../../apps/code/chrome.ts");
    expect(chrome).toMatch(/import \{ COMPOSER_CLEAR \} from "@\/features\/chat\/composerClear";/);
    expect(chrome).toMatch(/export const COMPOSER_ROOM = ABOVE_FOOT \+ COMPOSER_CLEAR;/);
    expect(chrome).not.toMatch(/56 \+ 40/);
  });
});
