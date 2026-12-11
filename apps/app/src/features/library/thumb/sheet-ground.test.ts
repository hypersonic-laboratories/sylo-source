import { describe, expect, it } from "vitest";
import { textOnPaper } from "./sheet-ground";

describe("a text file's face", () => {
  it("is paper for plain words and tables, and the theme's own sheet for code and JSON", () => {
    expect(textOnPaper("text")).toBe(true);
    expect(textOnPaper("csv")).toBe(true);
    expect(textOnPaper("json")).toBe(false);
    expect(textOnPaper("other")).toBe(false);
  });
});
