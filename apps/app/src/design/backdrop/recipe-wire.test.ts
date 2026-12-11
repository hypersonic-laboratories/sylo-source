// The brief and the recipe as they cross the wire (client protocol rule 1116): whole thousandths, the frame's own schema, and back.
import { LOOK_PICTURE_MAX_BYTES, lookRecipeAskFrameSchema, lookRecipeSchema } from "@sylo/protocol/client/look-recipe";
import { describe, expect, it } from "vitest";

import { scenePixels } from "@/dev/backdrop-scenes";

import { edited, suggested } from "./edit";
import { briefOf, readRecipe } from "./recipe";
import { fromWire, toWire, wirePicture } from "./recipe-wire";

const brief = (name: string, picture?: string) => {
  const px = scenePixels(name, 32);
  if (px === null) throw new Error("no scene");
  const wants = { ...suggested(), tint: { color: "#3366cc", strength: 0.2 }, grain: 0.05 };
  return briefOf({ width: 1290, height: 2580 }, px, edited(px, wants), wants, { highlight: "#2a70b8", shape: "phone", ...(picture ? { picture } : {}) });
};

describe("a brief on the wire", () => {
  it("fits the frame's schema for every test scene: whole thousandths, plain hex colours, the copy as base64url", () => {
    for (const name of ["sunset", "night", "snow", "forest", "stripes"]) {
      const wire = toWire(brief(name));
      expect(wire, name).not.toBeNull();
      if (wire === null) continue;
      const frame = { type: "look_recipe_ask", ask: "a1", brief: wire.brief, picture: wire.picture };
      const parsed = lookRecipeAskFrameSchema.safeParse(frame);
      expect(parsed.success, `${name}: ${parsed.success ? "" : JSON.stringify(parsed.error.issues[0])}`).toBe(true);
      expect(wire.picture.data).toMatch(/^[A-Za-z0-9_-]+$/);
      expect(wire.brief.now.tint).toEqual({ color: "#3366CC", strength: 200 });
      expect(wire.brief.now.grain).toBe(50);
      expect(wire.brief.highlight).toBe("#2A70B8");
    }
  });

  it("is not sent with a copy the wire does not take: too large, or not a picture's data address", () => {
    const large = `data:image/jpeg;base64,${"A".repeat(Math.ceil(((LOOK_PICTURE_MAX_BYTES + 3) * 4) / 3))}`;
    expect(wirePicture(large)).toBeNull();
    expect(wirePicture("file:///kept.jpg")).toBeNull();
    expect(wirePicture("data:image/gif;base64,AAAA")).toBeNull();
    expect(wirePicture("data:image/jpeg;base64,/9j+AA==")).toEqual({ mime: "image/jpeg", data: "_9j-AA" });
  });
});

describe("a recipe off the wire", () => {
  it("is shares again, and reads by the device's rules like any answer", () => {
    const wire = lookRecipeSchema.parse({ v: 1, dark: 640, grain: 30, tint: { color: "#C8793E", strength: 120 }, focal: { x: 520, y: 380 }, note: "Warmer." });
    expect(readRecipe(fromWire(wire))).toEqual({
      v: 1,
      dark: 0.64,
      grain: 0.03,
      tint: { color: "#C8793E", strength: 0.12 },
      focal: { x: 0.52, y: 0.38 },
      note: "Warmer.",
    });
    expect(readRecipe(fromWire(lookRecipeSchema.parse({ v: 1, tint: null })))).toEqual({ v: 1, tint: null });
    // the wire lets a share be anything to 1000: the device's own most still holds
    expect(readRecipe(fromWire(lookRecipeSchema.parse({ v: 1, blur: 1000, grain: 1000 })))).toMatchObject({ blur: 0.044, grain: 0.14 });
  });
});
