// What your Sylo is asked about a person's background picture, and how its answer is read (client protocol rule 1116).
import { lookBriefSchema, lookRecipeResultFrameSchema } from "@sylo/protocol/client/look-recipe";
import { describe, expect, it } from "vitest";
import { lookRecipeQuestion, MAX_LOOK_ANSWER, readLookRecipe } from "./look-recipe.ts";

const band = { mean: 310, lo: 20, hi: 840, color: "#7A5A6E" };
const brief = lookBriefSchema.parse({
  v: 1,
  shape: "phone",
  size: { width: 1290, height: 2580 },
  measured: { whole: band, top: band, middle: band, bottom: band, busy: 31, colors: ["#E08A4A", "#4A3A78"] },
  ranges: { blur: [4, 44], dark: [585, 940], light: null, grain: [0, 140], dither: [0, 1000], tint: [0, 350] },
  now: { blur: 4, dark: 585, light: null, grain: 0, dither: 0, tint: null, focal: { x: 500, y: 500 } },
  highlight: "#2A70B8",
});

describe("the question", () => {
  it("carries the device's measurements and ranges as they came, and asks for one JSON object", () => {
    const question = lookRecipeQuestion(brief);
    expect(question).toContain(JSON.stringify(brief));
    expect(question).toContain('"dark":[585,940]');
    expect(question).toMatch(/one JSON object and nothing else/u);
    // nothing of the person but the picture's own figures: no name, no account, no words of theirs
    expect(question).not.toMatch(/account|email|name:/iu);
  });

  it("shows the answer's shape with no numbers of its own to hand back", () => {
    // Asked with an example that said "dark":640, a real model answered "dark":620 for three pictures of five, a tint and grain for all five, and
    // dimmed every one past what it needed. With letters for the numbers, the same pictures kept their own least dim unless they were glaring.
    const shape = lookRecipeQuestion(brief).split("Answer with one JSON object")[1] ?? "";
    expect(shape).toContain('"dark":D');
    expect(shape).not.toMatch(/"(blur|dark|light|grain|dither|strength|x|y)":\s*\d/u);
    // and it says where the least is the best
    expect(lookRecipeQuestion(brief)).toMatch(/Go past the least only/u);
    expect(lookRecipeQuestion(brief)).toMatch(/Most pictures are best with none/u);
  });
});

describe("the answer", () => {
  it("is read from plain JSON, a fenced block, or JSON with words round it", () => {
    const want = { v: 1, dark: 640, grain: 30, tint: { color: "#C8793E", strength: 120 }, focal: { x: 520, y: 380 }, note: "Warmer, with a little grain." };
    const text = JSON.stringify(want);
    expect(readLookRecipe(text)).toEqual(want);
    expect(readLookRecipe(`\`\`\`json\n${text}\n\`\`\``)).toEqual(want);
    expect(readLookRecipe(`Here is the recipe: ${text} Hope that helps.`)).toEqual(want);
  });

  it("takes only the known fields, each inside the wire's bounds, and always fits the frame", () => {
    const read = readLookRecipe(
      JSON.stringify({
        blur: 12.6,
        dark: 5000,
        light: -3,
        grain: "30",
        dither: null,
        tint: { color: "#c8793e", strength: 2000 },
        focal: { x: 2000, y: -5 },
        note: `  a note\nwith a second line ${"x".repeat(300)}`,
        run: "rm -rf",
        picture: "data:image/png;base64,AAAA",
      }),
    );
    expect(read).toMatchObject({ v: 1, blur: 13, dark: 1000, light: 0, tint: { color: "#C8793E", strength: 1000 }, focal: { x: 1000, y: 0 } });
    expect(read && "grain" in read).toBe(false);
    expect(read && "dither" in read).toBe(false);
    expect(read && "run" in read).toBe(false);
    expect([...(read?.note ?? "")].length).toBeLessThanOrEqual(120);
    expect(read?.note).not.toMatch(/\n/u);
    expect(lookRecipeResultFrameSchema.safeParse({ type: "look_recipe_result", ask: "a1", ok: true, recipe: read }).success).toBe(true);
    expect(readLookRecipe('{"tint":null}')).toEqual({ v: 1, tint: null });
    expect(readLookRecipe('{"tint":{"color":"red","strength":100},"dark":700}')).toEqual({ v: 1, dark: 700 });
    expect(readLookRecipe('{"focal":{"x":400}}')).toBeUndefined();
  });

  it("reads an answer written as shares of one as what it means, and one in thousandths as it is", () => {
    // every number 0 to 1 and one of them not whole: shares, whatever was asked
    expect(readLookRecipe('{"dark":0.64,"grain":0.03,"tint":{"color":"#C8793E","strength":0.12},"focal":{"x":0.5,"y":0.4}}')).toEqual({
      v: 1,
      dark: 640,
      grain: 30,
      tint: { color: "#C8793E", strength: 120 },
      focal: { x: 500, y: 400 },
    });
    // whole numbers are thousandths, a 1 and a 0 among them too
    expect(readLookRecipe('{"dark":640,"dither":0,"grain":1}')).toEqual({ v: 1, dark: 640, dither: 0, grain: 1 });
    expect(readLookRecipe('{"dither":0,"grain":1}')).toEqual({ v: 1, dither: 0, grain: 1 });
    // a part number beside one past 1 is thousandths, rounded
    expect(readLookRecipe('{"dark":640.4,"grain":0.6}')).toEqual({ v: 1, dark: 640, grain: 1 });
  });

  it("takes the marks that turn or hide in a line out of a note", () => {
    expect(readLookRecipe('{"dark":600,"note":"Warmer\u202E, with\u200B a little\u2066 grain.\uFEFF"}')).toEqual({
      v: 1,
      dark: 600,
      note: "Warmer, with a little grain.",
    });
  });

  it("is nothing where no recipe can be read", () => {
    for (const text of [
      "",
      "I would rather not.",
      "{",
      "[1,2]",
      "{}",
      '{"v":1}',
      '{"note":"   "}',
      '{"dark":"dim it"}',
      `{"dark":600${" ".repeat(MAX_LOOK_ANSWER)}}`,
    ]) {
      expect(readLookRecipe(text), text.slice(0, 30)).toBeUndefined();
    }
  });
});
