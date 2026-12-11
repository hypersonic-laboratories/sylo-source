import { describe, expect, it } from "vitest";
import { codeEntry, countdown } from "./code-entry.ts";

describe("codeEntry", () => {
  it("reads a pasted code whole, whatever surrounds or splits it", () => {
    expect(codeEntry(" 123456", "").digits).toBe("123456");
    expect(codeEntry("123 456", "").digits).toBe("123456");
    expect(codeEntry("123-456\n", "").digits).toBe("123456");
  });

  it("keeps at most six digits", () => {
    expect(codeEntry("1234567", "").digits).toBe("123456");
  });

  it("sends a whole code as it arrives, and not before", () => {
    expect(codeEntry("12345", "1234").isNew).toBe(false);
    expect(codeEntry("123456", "12345").isNew).toBe(true);
    expect(codeEntry("123456", "").isNew).toBe(true);
  });

  it("never sends the same six digits twice (a seventh keystroke)", () => {
    expect(codeEntry("1234567", "123456")).toEqual({ digits: "123456", isNew: false });
  });

  it("sends a different whole code (a second paste)", () => {
    expect(codeEntry("654321", "123456").isNew).toBe(true);
  });
});

describe("countdown", () => {
  it("reads minutes and two-digit seconds", () => {
    expect(countdown(30)).toBe("0:30");
    expect(countdown(5)).toBe("0:05");
    expect(countdown(90)).toBe("1:30");
  });

  it("never reads below zero", () => {
    expect(countdown(0)).toBe("0:00");
    expect(countdown(-3)).toBe("0:00");
  });
});
