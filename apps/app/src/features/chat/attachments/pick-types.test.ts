import { describe, expect, it } from "vitest";

import { isOpaqueName, pickedName } from "./pick-types";

const at = new Date(2026, 10, 3, 14, 22, 7);

describe("a picked picture's name", () => {
  it("is called opaque when it is the picker's number or a random id", () => {
    for (const name of [
      "1000000019.jpg",
      "1000000019.webp",
      "1000000019",
      "3f2a8c1e-91b4-4d3e-8a55-0c1d2e3f4a5b.jpg",
      "a1b2c3d4e5f60718293a.jpeg",
      "",
      null,
      undefined,
    ]) {
      expect(isOpaqueName(name)).toBe(true);
    }
  });

  it("is not opaque when a person could have given it", () => {
    for (const name of ["pearl-6613.jpg", "IMG_4021.HEIC", "Kettle.png", "2024 trip 7.jpg", "PXL_20260101_101010.jpg", "notes.txt"]) {
      expect(isOpaqueName(name)).toBe(false);
    }
  });

  it("keeps a real name as it is", () => {
    expect(pickedName("pearl-6613.jpg", "image/jpeg", at)).toBe("pearl-6613.jpg");
  });

  it("makes a dated, readable name of a number, keeping the type's extension", () => {
    expect(pickedName("1000000019.jpg", "image/jpeg", at)).toBe("Photo 2026-11-03 14.22.07.jpg");
    expect(pickedName("1000000019.webp", "image/webp", at)).toBe("Photo 2026-11-03 14.22.07.webp");
    expect(pickedName(null, "image/png", at)).toBe("Photo 2026-11-03 14.22.07.png");
    expect(pickedName(undefined, undefined, at)).toBe("Photo 2026-11-03 14.22.07.jpg");
  });

  it("numbers the pictures chosen together after the first", () => {
    expect([0, 1, 2].map((n) => pickedName("1000000019.jpg", "image/jpeg", at, n))).toEqual([
      "Photo 2026-11-03 14.22.07.jpg",
      "Photo 2026-11-03 14.22.07 2.jpg",
      "Photo 2026-11-03 14.22.07 3.jpg",
    ]);
  });

  it("makes a name a file can have: no slash, no colon", () => {
    expect(pickedName("1000000019.jpg", "image/jpeg", at)).not.toMatch(/[/:]/u);
  });
});
