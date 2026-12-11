// "Let Sylo enhance this": a button hands the picture's look to their Sylo. These hold the two halves the
// device owns: what leaves it (measurements and one small copy to look at, nothing else) and what it takes back (a recipe read by the rules, then held
// to the floors like a finger's values), and the button's patience (a budget, a cancel, a plain word for what happened).
import { describe, expect, it, vi } from "vitest";

import { scenePixels } from "@/dev/backdrop-scenes";
import { LIGHT_CAP, liftOf, MAX_DIM, MAX_GRAIN, MAX_TINT, passes } from "./derive";
import { edited, suggested, type Wants } from "./edit";
import { askForRecipe, BUDGET_MS, Unavailable } from "./enhance";
import { measure, type Pixels } from "./measure";
import { MATTE, MOST_BLUR } from "./plan";
import { type Brief, briefOf, RECIPE_VERSION, readRecipe } from "./recipe";
import { lifted, softened, tinted, veil } from "./treat";

const scene = (name: string): Pixels => {
  const made = scenePixels(name, 32);
  if (made === null) throw new Error(`no scene ${name}`);
  return made;
};

const brief = (name = "sunset"): Brief => {
  const px = scene(name);
  const wants = suggested();
  return briefOf({ width: 1290, height: 2580 }, px, edited(px, wants), wants, { highlight: "#2A70B8", shape: "phone" });
};

describe("what Sylo is sent", () => {
  it("is numbers, colours and one small copy to look at: no file, no address, nothing else of the picture", () => {
    const b = brief();
    expect(b.v).toBe(RECIPE_VERSION);
    expect(b.picture.startsWith("data:image/png;base64,")).toBe(true);
    // the copy the floors are planned on: 32 by 64 here, a few kilobytes
    expect(b.picture.length).toBeLessThan(20_000);
    const text = JSON.stringify(b);
    for (const never of ["file:", "blob:", "content:", "http", "surround", "original", "thumb", "id"]) expect(text.includes(`"${never}`)).toBe(false);
    expect(Object.keys(b).sort()).toEqual(["highlight", "measured", "now", "picture", "ranges", "shape", "size", "v"]);
    expect(b.ranges.dark[0]).toBeGreaterThan(0);
    expect(b.ranges.dark[1]).toBe(MAX_DIM);
    expect(b.measured.colors.length).toBeLessThanOrEqual(4);
    // the copy to look at is the platform's (a data address); anything else handed in is not sent
    const px = scene("sunset");
    const wants = suggested();
    const look = "data:image/jpeg;base64,AAAA";
    expect(briefOf({ width: 10, height: 20 }, px, edited(px, wants), wants, { highlight: "#2A70B8", shape: "wide", picture: look }).picture).toBe(look);
    const file = briefOf({ width: 10, height: 20 }, px, edited(px, wants), wants, { highlight: "#2A70B8", shape: "wide", picture: "file:///kept.jpg" });
    expect(file.picture.startsWith("data:image/png;base64,")).toBe(true);
    // a picture with no light look says so
    expect(brief("night").ranges.light).toBeNull();
  });
});

describe("what the device takes back", () => {
  it("reads a recipe from an object or from a model's text, fenced or not", () => {
    const want = { v: 1, dark: 0.7, grain: 0.05, tint: { color: "#3366CC", strength: 0.2 }, focal: { x: 0.4, y: 0.6 }, note: "Cooler, a touch of grain." };
    expect(readRecipe(want)).toEqual(want);
    expect(readRecipe(JSON.stringify(want))).toEqual(want);
    expect(readRecipe(`Here you go:\n\`\`\`json\n${JSON.stringify(want)}\n\`\`\`\nEnjoy.`)).toEqual(want);
  });

  it("brings every number inside the most there is, and drops what is not a value", () => {
    const read = readRecipe({
      blur: 9,
      dark: -4,
      light: 2,
      grain: 1,
      dither: 7,
      tint: { color: "#abcdef", strength: 5 },
      focal: { x: -2, y: 3 },
      note: "  <b>bold</b>\nand a second line that goes on and on ".repeat(8),
      extra: { anything: true },
    });
    expect(read).toMatchObject({ blur: MOST_BLUR, dark: 0, light: LIGHT_CAP, grain: MAX_GRAIN, dither: 1, focal: { x: 0, y: 1 } });
    expect(read?.tint).toEqual({ color: "#ABCDEF", strength: MAX_TINT });
    expect(read?.note?.length).toBeLessThanOrEqual(120);
    expect(read?.note).not.toMatch(/[<>\n]/);
    expect(read && "extra" in read).toBe(false);
    expect(readRecipe({ tint: { color: "url(javascript:1)", strength: 0.2 }, dark: 0.5 })).toEqual({ v: 1, dark: 0.5 });
    expect(readRecipe({ tint: null })).toEqual({ v: 1, tint: null });
    expect(readRecipe({ dark: Number.NaN, blur: "0.02" })).toBeNull();
  });

  it("is nothing at all where the answer is not a recipe", () => {
    for (const not of [null, undefined, 3, "", "I could not do that.", [], {}, { v: 2, dark: 0.5 }, "{ not json", { note: "   " }])
      expect(readRecipe(not)).toBeNull();
  });

  it("whatever a recipe asks, the picture still reads: it goes through the same floors as a finger's values", () => {
    for (const name of ["sunset", "snow", "stripes", "forest"]) {
      const px = scene(name);
      for (const answer of [
        { dark: 0, light: 0, blur: 0 },
        { dark: 0, grain: 1, dither: 1, tint: { color: "#FFFFFF", strength: 1 } },
        { tint: { color: "#FFFF00", strength: 0.35 }, dark: 0.1 },
      ]) {
        const recipe = readRecipe(answer);
        if (recipe === null) throw new Error("not read");
        const wants: Wants = {
          ...suggested(),
          blur: recipe.blur ?? null,
          dim: { dark: recipe.dark ?? null, light: recipe.light ?? null },
          grain: recipe.grain ?? 0,
          dither: recipe.dither ?? 0,
          tint: recipe.tint ?? null,
        };
        const got = edited(px, wants);
        const drawn = veil(lifted(softened(tinted(px, wants.tint), got.dark.blur), liftOf(wants.grain, wants.dither), "dark"), got.dark.dim, "dark");
        expect(passes(measure(drawn, MATTE.dark), "dark"), `${name} ${JSON.stringify(answer)}`).toBe(true);
      }
    }
  });
});

describe("the button's patience", () => {
  it("gives the recipe when it comes in time", async () => {
    const asked = askForRecipe(async () => ({ dark: 0.7 }), brief());
    expect(await asked.result).toEqual({ ok: true, recipe: { v: 1, dark: 0.7 } });
  });

  it("gives up at the budget, and tells what was still on its way to stop", async () => {
    vi.useFakeTimers();
    let stopped = false;
    const asked = askForRecipe(
      (_b, signal) =>
        new Promise(() => {
          signal.addEventListener("abort", () => {
            stopped = true;
          });
        }),
      brief(),
    );
    await vi.advanceTimersByTimeAsync(BUDGET_MS - 1);
    expect(stopped).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await asked.result).toEqual({ ok: false, why: "timeout" });
    expect(stopped).toBe(true);
    vi.useRealTimers();
  });

  it("can be cancelled, and an answer that comes after is not used", async () => {
    let answer: (v: unknown) => void = () => undefined;
    const asked = askForRecipe(() => new Promise((resolve) => (answer = resolve)), brief());
    asked.cancel();
    answer({ dark: 0.9 });
    expect(await asked.result).toEqual({ ok: false, why: "cancelled" });
  });

  it("says in a word what went wrong: no Sylo to ask, or an answer that is no recipe", async () => {
    expect(await askForRecipe(() => Promise.reject(new Unavailable("offline")), brief()).result).toEqual({ ok: false, why: "unavailable" });
    expect(await askForRecipe(() => Promise.reject(new Error("boom")), brief()).result).toEqual({ ok: false, why: "invalid" });
    expect(await askForRecipe(async () => "Sorry, I can't.", brief()).result).toEqual({ ok: false, why: "invalid" });
    expect(
      await askForRecipe(() => {
        throw new Error("thrown at once");
      }, brief()).result,
    ).toEqual({ ok: false, why: "invalid" });
  });
});
