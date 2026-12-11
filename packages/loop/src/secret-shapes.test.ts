// biome-ignore-all lint/security/noSecrets: the fixtures are made-up keys, which nameLike must tell from names
// What secret-shapes.ts tells a name from a key by. (The prefixes it mirrors from the device host and the browser box are held to them in tools/src/secret-prefixes.test.ts.)
import { describe, expect, it } from "vitest";
import { nameLike } from "./secret-shapes.ts";

describe("nameLike", () => {
  it("takes short words, short mixes and short numbers, and nothing longer", () => {
    expect(nameLike("hub-audit-edit-buttons-v2-layout")).toBe(true);
    expect(nameLike("ii-skincare-products-review")).toBe(true);
    expect(nameLike("proj-A1b2C3d4E5f6G7h8I9j0")).toBe(false);
    expect(nameLike("123e4567-e89b-12d3-a456-426614174000")).toBe(false);
    expect(nameLike("q8Zk2Lm9Xv4Bn7Tc1Rw6Yp3Hd5Sg0Fa")).toBe(false);
  });
});
