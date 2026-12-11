import { describe, expect, it } from "vitest";
import { keyEvent, keysForChar } from "./keys.ts";

describe("the key that types a character", () => {
  it("is, for every printable ASCII character, one whose key event types that very character", () => {
    for (let code = 0x20; code < 0x7f; code++) {
      const character = String.fromCharCode(code);
      const keys = keysForChar(character);
      expect(keys, JSON.stringify(character)).toBeDefined();
      expect(keyEvent(String(keys)).text, JSON.stringify(character)).toBe(character);
    }
  });

  it("names Shift for a capital and for a shifted symbol, and no modifier for the rest", () => {
    expect(keysForChar("A")).toBe("shift+a");
    expect(keysForChar("@")).toBe("shift+2");
    expect(keysForChar("_")).toBe("shift+-");
    expect(keysForChar("a")).toBe("a");
    expect(keysForChar("7")).toBe("7");
    expect(keysForChar(" ")).toBe("space");
    expect(keysForChar(".")).toBe(".");
  });

  it("is nothing for a character no key of a US keyboard types, or a control character", () => {
    for (const character of ["é", "ñ", "日", "😀", "\n", "\t", "\u0000", "\u007f", "constructor", ""]) {
      expect(keysForChar(character), JSON.stringify(character)).toBeUndefined();
    }
  });
});
