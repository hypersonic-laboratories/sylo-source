// The sRGB profile the sandbox builds: a well-formed file. That it converts as it should is in the shared suite, which reads the colours that come out.
import { describe, expect, it } from "vitest";
import { srgbProfile } from "./srgb.ts";

const be32 = (bytes: Uint8Array, at: number): number => new DataView(bytes.buffer, bytes.byteOffset).getUint32(at);
const ascii = (bytes: Uint8Array, at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));

describe("the sRGB profile", () => {
  const profile = srgbProfile();

  it("says its own length and what it is", () => {
    expect(be32(profile, 0)).toBe(profile.length);
    expect(ascii(profile, 12)).toBe("mntr");
    expect(ascii(profile, 16)).toBe("RGB ");
    expect(ascii(profile, 20)).toBe("XYZ ");
    expect(ascii(profile, 36)).toBe("acsp");
  });

  it("has each tag a matrix profile needs, inside the file on a four-byte boundary", () => {
    const count = be32(profile, 128);
    const names: string[] = [];
    for (let index = 0; index < count; index++) {
      const entry = 132 + index * 12;
      const [offset, size] = [be32(profile, entry + 4), be32(profile, entry + 8)];
      names.push(ascii(profile, entry));
      expect(offset % 4).toBe(0);
      expect(offset + size).toBeLessThanOrEqual(profile.length);
    }
    expect(names).toEqual(["desc", "cprt", "wtpt", "rXYZ", "gXYZ", "bXYZ", "rTRC", "gTRC", "bTRC"]);
  });

  it("is the sRGB curve: 2.4 and the straight part below 0.04045", () => {
    const entry = 132 + 6 * 12;
    const offset = be32(profile, entry + 4);
    expect(ascii(profile, offset)).toBe("para");
    const fixed = (at: number): number => be32(profile, offset + at) / 65_536;
    expect(fixed(12)).toBeCloseTo(2.4, 4);
    expect(fixed(24)).toBeCloseTo(1 / 12.92, 4);
    expect(fixed(28)).toBeCloseTo(0.04045, 4);
  });
});
