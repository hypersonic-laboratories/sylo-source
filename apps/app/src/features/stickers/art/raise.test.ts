// How a sticker sits on the page: earned ones raised by two shadows (lighter on dark, lifted while pressed), locked ones a flat ink
// silhouette at the book's locked strength.
import { describe, expect, it } from "vitest";

import { cssStickerShadow, lockedOpacity, silhouetteColor, skiaBlur, stickerShadows } from "./raise";

describe("stickerShadows", () => {
  it("is a tight contact shadow and a soft ambient one", () => {
    const { contact, ambient } = stickerShadows("light");
    expect(contact).toEqual({ dy: 1, blur: 1.5, opacity: 0.22 });
    expect(ambient.dy).toBeGreaterThan(contact.dy);
    expect(ambient.blur).toBeGreaterThan(contact.blur);
    expect(ambient.opacity).toBeLessThan(contact.opacity);
  });

  it("is lighter in dark mode", () => {
    const light = stickerShadows("light");
    const dark = stickerShadows("dark");
    expect(dark.contact.opacity).toBeLessThan(light.contact.opacity);
    expect(dark.ambient.opacity).toBeLessThan(light.ambient.opacity);
  });

  it("lifts when pressed: the ambient shadow lower, wider and darker, the contact one unchanged", () => {
    const rest = stickerShadows("light");
    const lifted = stickerShadows("light", true);
    expect(lifted.contact).toEqual(rest.contact);
    expect(lifted.ambient.dy).toBeGreaterThan(rest.ambient.dy);
    expect(lifted.ambient.blur).toBeGreaterThan(rest.ambient.blur);
    expect(lifted.ambient.opacity).toBeGreaterThan(rest.ambient.opacity);
  });

  it("reads as a CSS filter stack, contact first, and as Skia sigmas", () => {
    expect(cssStickerShadow(stickerShadows("light"))).toBe("drop-shadow(0 1px 1.5px rgba(0,0,0,0.22)) drop-shadow(0 4.5px 9px rgba(0,0,0,0.14))");
    expect(skiaBlur(stickerShadows("light").ambient)).toBe(4.5);
  });
});

describe("the locked silhouette", () => {
  it("is the ink at 12% on light and 18% on dark", () => {
    expect(lockedOpacity("light")).toBe(0.12);
    expect(lockedOpacity("dark")).toBe(0.18);
    expect(silhouetteColor("#111217", "light")).toBe("rgba(17,18,23,0.12)");
    expect(silhouetteColor("#F5F5F6", "dark")).toBe("rgba(245,245,246,0.18)");
  });
});
