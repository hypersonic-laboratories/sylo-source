// biome-ignore-all lint/security/noSecrets: blocks and sentences written out, which only look random.
import { describe, expect, test } from "vitest";
import { holdsAnyPicks, holdsPicks, listOwedBy, listOwedNote } from "./picks-owed.ts";

const fares = ["```sylo-ui", "root = Stack([a])", 'a = Fares([Fare("BA", "JFK", "LHR", "6:30pm", "6:40am", "7h", "Nonstop", "$812")])', "```"].join("\n");
const stays = ["```sylo-ui", "root = Stack([a])", 'a = Stays([Stay("The Hoxton", "Shoreditch", "£412")])', "```"].join("\n");

describe("the list a travel skill ends on", () => {
  test("flights end on Fares and stays on Stays, and no other skill ends on a list", () => {
    expect(listOwedBy("book-a-flight")).toBe("Fares");
    expect(listOwedBy("book-a-hotel")).toBe("Stays");
    expect(listOwedBy("cancel-a-subscription")).toBeUndefined();
    expect(listOwedBy(undefined)).toBeUndefined();
  });

  test("a message holds the list when a closed block of it is in it, by structure alone", () => {
    expect(holdsPicks(`I'd take BA.\n\n${fares}`, "Fares")).toBe(true);
    expect(holdsPicks(fares, "Stays")).toBe(false);
    expect(holdsAnyPicks(stays)).toBe(true);
    // the words of an offer, in any language, are not the list
    expect(holdsAnyPicks("I'd take the first one. Tap a fare and send me your name.")).toBe(false);
    expect(holdsAnyPicks("Toca una tarifa y mandame tu nombre.")).toBe(false);
  });

  test("a list laid over several lines counts: the commit repairs it", () => {
    const over = [
      "```sylo-ui",
      "root = Stack([a])",
      "a = Fares([",
      '  Fare("BA", "JFK", "LHR", "6:30pm", "6:40am", "7h", "Nonstop", "$812")',
      "])",
      "```",
    ].join("\n");
    expect(holdsPicks(over, "Fares")).toBe(true);
  });

  test("a block that names the component in a string only is not the list", () => {
    const named = ["```sylo-ui", "root = Stack([a])", 'a = Checklist("Fares(", ["x"])', "```"].join("\n");
    expect(holdsPicks(named, "Fares")).toBe(false);
  });

  test("the note asks for the list, or for an answer that asks for no tap", () => {
    expect(listOwedNote("Fares")).toContain("no Fares block");
    expect(listOwedNote("Stays")).toContain("no Stays block");
    expect(listOwedNote("Fares")).toContain("without asking them to tap or pick anything");
  });
});
