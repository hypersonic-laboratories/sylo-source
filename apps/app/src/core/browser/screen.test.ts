// This screen's id: one random value per running copy of the app, kept where a reload or a restart finds it again, never copied by a clone of the page's storage.
import { describe, expect, it } from "vitest";
import { type ScreenShelf, screenFrom } from "./screen.ts";

const shelf = (): ScreenShelf & { readonly kept: Map<string, string> } => {
  const kept = new Map<string, string>();
  return { kept, get: (key) => kept.get(key), set: (key, value) => void kept.set(key, value) };
};

describe("a screen's id", () => {
  it("is 16 random bytes as 22 base64url characters", () => {
    expect(screenFrom(shelf(), () => new Uint8Array(16))).toBe("AAAAAAAAAAAAAAAAAAAAAA");
    expect(screenFrom(shelf(), () => new Uint8Array(16).fill(255))).toBe("_____________________w");
    expect(screenFrom(shelf())).toMatch(/^[A-Za-z0-9_-]{22}$/u);
  });

  it("is made once and then the same: a tab that reloads, an app that starts again", () => {
    const where = shelf();
    const first = screenFrom(where);
    expect(screenFrom(where)).toBe(first);
    expect(screenFrom(where)).toBe(first);
  });

  it("is a different one on a shelf of its own: two tabs, or a clone of a screen's other storage", () => {
    expect(screenFrom(shelf())).not.toBe(screenFrom(shelf()));
  });

  it("is made again where the shelf holds something that is not an id", () => {
    const where = shelf();
    where.set("sylo.screen", "not an id");
    const made = screenFrom(where);
    expect(made).toMatch(/^[A-Za-z0-9_-]{22}$/u);
    expect(where.get("sylo.screen")).toBe(made);
  });
});
