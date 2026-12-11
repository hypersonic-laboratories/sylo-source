import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string): string => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

/** The numbers of "a fact is not a page" in a file: how many notes each kind needs, and how much one note must matter. */
function rules(source: string): { needs: Record<string, number>; weighty: number } {
  const block = [...source.matchAll(/export const NOTES_FOR_PAGE[^=]*=\s*\{([^}]*)\}/g)][0]?.[1] ?? "";
  const needs = Object.fromEntries([...block.matchAll(/(\w+):\s*(\d+)/g)].map((each) => [each[1] as string, Number(each[2])]));
  const weighty = [...source.matchAll(/(?:ARTICLE_WEIGHTY_IMPORTANCE|WEIGHTY) = ([\d.]+)/g)][0]?.[1];
  return { needs, weighty: Number(weighty) > 1 ? Number(weighty) / 100 : Number(weighty) };
}

describe("a fact is not a page", () => {
  it("is held to the same numbers on the edge, which writes the articles, and in the app, which draws the pages from the notes", () => {
    const edge = rules(read("packages/loop/src/page-articles.ts"));
    const app = rules(read("apps/app/src/features/mepedia/pages/worthy.ts"));
    expect(Object.keys(edge.needs)).toHaveLength(10);
    expect(app).toEqual(edge);
  });
});
