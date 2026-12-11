// biome-ignore-all lint/security/noSecrets: passwords the rules refuse, and none is anyone's.
import { describe, expect, it } from "vitest";
import { checkLockPassword, isCommonPassword, LOCK_PASSWORD_MAX, normalizeLockPassword } from "./lock-password.ts";

describe("the Locked folder's password rules", () => {
  it("count characters after normalization, in scalar values, from 12 to 256", () => {
    expect(checkLockPassword("a-b-c-d-e-f")).toBe("short");
    expect(checkLockPassword("a-b-c-d-e-f-")).toBe("ok");
    // Twelve letters written as one scalar value each, and as two each (e + combining acute), are the same twelve characters once normalized.
    expect(checkLockPassword("é".repeat(11))).toBe("short");
    expect(checkLockPassword("é".repeat(12))).toBe("common");
    expect(normalizeLockPassword("é")).toBe("é");
    expect(checkLockPassword("😀a1😀b2😀c3😀d4")).toBe("ok");
    expect(checkLockPassword(`${"q7!Zx".repeat(52)}`)).toBe("long");
    expect(checkLockPassword("r".repeat(1) + "y2$Lm".repeat(51))).toBe("ok");
    expect(LOCK_PASSWORD_MAX).toBe(256);
  });

  it("refuses a common password however it is dressed, and no composition rule", () => {
    for (const common of [
      "Password-1234",
      "qwertyuiop12",
      "PASSWORD123456",
      "iloveyou 1234",
      "1q2w3e4r5t6y",
      "correct horse battery staple".replace(/ /g, ""),
      "passwordpassword",
    ]) {
      expect(isCommonPassword(common)).toBe(true);
      expect(checkLockPassword(common)).toBe("common");
    }
    // A word with digits after it, a repeated chunk, and a count of digits.
    expect(checkLockPassword("football99999999")).toBe("common");
    expect(checkLockPassword("abababababababab")).toBe("common");
    expect(checkLockPassword("123456789012345")).toBe("common");
    // All lowercase words with spaces are fine: no composition rule.
    expect(checkLockPassword("blue lamp on a quiet river")).toBe("ok");
    expect(checkLockPassword("correct horse battery staple")).toBe("common");
  });
});
