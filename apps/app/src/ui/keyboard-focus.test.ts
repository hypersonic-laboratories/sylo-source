import { describe, expect, it } from "vitest";
import { type KeyInput, type Modality, modalityAfter, ringOnFocus } from "./keyboard-focus.ts";

const plain: KeyInput = { metaKey: false, ctrlKey: false, altKey: false };
const key = (k: Partial<KeyInput> = {}) => ({ kind: "key" as const, key: { ...plain, ...k } });
const pointer = { kind: "pointer" as const };

describe("the keyboard ring", () => {
  it("doesn't show for the focus a screen takes as it opens, before the person has done anything", () => {
    expect(ringOnFocus("none")).toBe(false);
  });

  it("shows for a focus reached by the keyboard (Tab, Shift-Tab)", () => {
    expect(ringOnFocus(modalityAfter("none", key()))).toBe(true);
    expect(ringOnFocus(modalityAfter("pointer", key()))).toBe(true);
  });

  it("doesn't show for a tap or a click, or the focus a script gives back after one (a send)", () => {
    expect(ringOnFocus(modalityAfter("keyboard", pointer))).toBe(false);
    expect(ringOnFocus(modalityAfter("none", pointer))).toBe(false);
  });

  it("is not brought by a shortcut (⌘K to Ask): it leaves what came before", () => {
    for (const shortcut of [key({ metaKey: true }), key({ ctrlKey: true }), key({ altKey: true })]) {
      expect(modalityAfter("pointer", shortcut)).toBe<Modality>("pointer");
      expect(modalityAfter("none", shortcut)).toBe<Modality>("none");
      expect(modalityAfter("keyboard", shortcut)).toBe<Modality>("keyboard");
    }
  });
});
