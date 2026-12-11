/** The backdrop's size on the web: a phone browser's keyboard does not shorten it, a turn or a real resize does. */
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Dimensions: { addEventListener: () => ({ remove: () => undefined }) } }));

import { sizeAfter } from "./backdrop-size.web";

describe("the size the backdrop is drawn for", () => {
  const tall = { width: 390, height: 760 };
  it("keeps its height while a field is in focus and only the height shrinks (the keyboard)", () => {
    expect(sizeAfter(tall, { width: 390, height: 420 }, true)).toBe(tall);
  });
  it("follows a turn of the phone, even while typing", () => {
    expect(sizeAfter(tall, { width: 760, height: 300 }, true)).toEqual({ width: 760, height: 300 });
  });
  it("follows the window when nothing is being typed, and keeps the same object for the same size", () => {
    expect(sizeAfter(tall, { width: 390, height: 600 }, false)).toEqual({ width: 390, height: 600 });
    expect(sizeAfter(tall, { width: 390, height: 760 }, false)).toBe(tall);
    expect(sizeAfter(tall, { width: 390, height: 900 }, true)).toEqual({ width: 390, height: 900 });
  });
});
