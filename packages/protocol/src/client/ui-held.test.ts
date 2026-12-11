// The map code draws from a search it held (client protocol, rule 1102): one Map with its anchor and every spot pinned, the spots the reply names in the order it names them, a table that repeats the
// map dropped, a model's own Map pinned from the held places with no lookup, and nothing changed where nothing is held. Coordinates are code's alone (rule 1098).
// biome-ignore-all lint/security/noSecrets: addresses written out, which only look random.
import { describe, expect, it } from "vitest";
import { findUiBlocks, type UiHeld, type UiNode, uiMapPinned, uiMapPlaces, uiWithHeldPlaces, uiWithoutPins, uiWithTableMap, validateUiBlock } from "./ui.ts";

const HELD: UiHeld = {
  places: [
    { name: "Bodega Wine Bar", address: "700 Columbus Ave, San Francisco, CA", at: [37.8, -122.41], meta: "Bar" },
    { name: "ENO Wine Bar", address: "335 Powell St, San Francisco, CA", at: [37.788, -122.408] },
    { name: "Ora Wine Bar", address: "1519 Polk St, San Francisco, CA", at: [37.79, -122.42], phone: "+1 415 555 0100" },
  ],
  anchor: { name: "775 Filbert St", address: "775 Filbert St, San Francisco, CA", at: [37.8, -122.409] },
  title: "Wine bars",
};

function mapsOf(text: string): UiNode[] {
  const blocks = findUiBlocks(text, true);
  const first = blocks[0];
  const reading = first === undefined ? undefined : validateUiBlock(first.body);
  return reading?.kind === "ui" ? reading.root.children.filter((child) => child.type === "Map") : [];
}

function tablesOf(text: string): UiNode[] {
  const first = findUiBlocks(text, true)[0];
  const reading = first === undefined ? undefined : validateUiBlock(first.body);
  return reading?.kind === "ui" ? reading.root.children.filter((child) => child.type === "Table") : [];
}

describe("the map code draws from a held search", () => {
  it("adds exactly one Map with the anchor and every spot pinned when the reply wrote none", () => {
    const text = uiWithHeldPlaces("Try Ora Wine Bar first, then ENO Wine Bar.", HELD);
    const maps = mapsOf(text);
    expect(maps).toHaveLength(1);
    const map = maps[0];
    expect(map?.type === "Map" && map.anchor?.at).toEqual([37.8, -122.409]);
    expect(map?.type === "Map" && map.spots.map((spot) => [spot.name, spot.at])).toEqual([
      ["Ora Wine Bar", [37.79, -122.42]],
      ["ENO Wine Bar", [37.788, -122.408]],
    ]);
    expect(findUiBlocks(text, true)).toHaveLength(1);
    expect(text.startsWith("Try Ora Wine Bar first")).toBe(true);
  });

  it("follows the order the reply names the spots, and maps the one it names alone", () => {
    const named = mapsOf(uiWithHeldPlaces("ENO Wine Bar is cosy, Bodega is loud.", HELD))[0];
    expect(named?.type === "Map" && named.spots.map((spot) => spot.name)).toEqual(["ENO Wine Bar", "Bodega Wine Bar"]);
    const one = mapsOf(uiWithHeldPlaces("Only Ora Wine Bar is open late.", HELD))[0];
    expect(one?.type === "Map" && one.spots.map((spot) => spot.name)).toEqual(["Ora Wine Bar"]);
  });

  it("draws no map of the held places when the reply names none of them, so its own places are drawn instead", () => {
    const reply = "Book Atlantis Steakhouse or Lulou's; both have tables at 8.";
    expect(uiWithHeldPlaces(reply, HELD)).toBe(reply);
    const tabled = [
      "| Restaurant | Address |",
      "| --- | --- |",
      "| Atlantis Steakhouse | 3800 S Virginia St, Reno, NV |",
      "| Lulou's | 1470 S Virginia St, Reno, NV |",
    ].join("\n");
    const own = mapsOf(uiWithTableMap(uiWithHeldPlaces(tabled, HELD)))[0];
    expect(own?.type === "Map" && own.spots.map((spot) => spot.name)).toEqual(["Atlantis Steakhouse", "Lulou's"]);
  });

  it("makes a result at the anchor's own street line the anchor, under its own name, and not also a spot", () => {
    const held: UiHeld = {
      ...HELD,
      places: [{ name: "Chez Brando", address: "775 Filbert St, San Francisco, CA", at: [37.8, -122.409] }, ...HELD.places],
    };
    const map = mapsOf(uiWithHeldPlaces("Chez Brando is next door; try ENO Wine Bar or Ora.", held))[0];
    expect(map?.type === "Map" && map.anchor?.name).toBe("Chez Brando");
    expect(map?.type === "Map" && map.spots.map((spot) => spot.name)).not.toContain("Chez Brando");
  });

  it("drops a table that repeats the mapped spots and keeps the other blocks", () => {
    const written = [
      "Three picks:",
      "```sylo-ui",
      "root = Stack([t, b])",
      't = Table([["Bar", "Where"], ["Bodega Wine Bar", "Columbus"], ["ENO Wine Bar", "Powell"], ["Ora Wine Bar", "Polk"]])',
      'b = Buttons([Button("More")])',
      "```",
    ].join("\n");
    const text = uiWithHeldPlaces(written, HELD);
    expect(tablesOf(text)).toHaveLength(0);
    expect(mapsOf(text)).toHaveLength(1);
    expect(text).toContain('Button("More")');
    // a table that is not the spots stays
    const other = written.replace("Bodega Wine Bar", "A pharmacy").replace("ENO Wine Bar", "Another").replace("Ora Wine Bar", "A third");
    expect(tablesOf(uiWithHeldPlaces(other, HELD))).toHaveLength(1);
  });

  it("pins a Map the model wrote from the held places by name, and leaves a spot nothing held for unpinned", () => {
    const written = [
      "```sylo-ui",
      "root = Stack([m])",
      'm = Map([Spot("ENO Wine Bar", "335 Powell"), Spot("Somewhere Else", "North Beach")], "Bars")',
      "```",
    ].join("\n");
    const text = uiWithHeldPlaces(written, HELD);
    const map = mapsOf(text)[0];
    expect(mapsOf(text)).toHaveLength(1);
    expect(map?.type === "Map" && map.spots.map((spot) => spot.at)).toEqual([[37.788, -122.408], undefined]);
    expect(map?.type === "Map" && map.anchor?.at).toEqual([37.8, -122.409]);
    expect(uiMapPinned(text)).toEqual({ anchor: true, spots: [true, false] });
    expect(uiMapPlaces(text)?.names).toEqual(["ENO Wine Bar", "Somewhere Else"]);
  });

  it("changes nothing when nothing useful is held, a message is still open, or a map was already drawn", () => {
    expect(uiWithHeldPlaces("Hello.", { places: [] })).toBe("Hello.");
    expect(uiWithHeldPlaces("Hello.", { places: [HELD.places[0] ?? { name: "x", address: "y", at: [1, 2] }] })).toBe("Hello.");
    const open = "Words\n```sylo-ui\nroot = Stack([m])\nm = Map([Spot(";
    expect(uiWithHeldPlaces(open, HELD)).toBe(open);
    expect(uiWithHeldPlaces("Later words.", { ...HELD, drawn: true })).toBe("Later words.");
  });

  it("pins a spot only from a place the search held: the commit drops the model's own coordinate first, and a name nothing held stays unpinned", () => {
    const written = [
      "```sylo-ui",
      "root = Stack([m])",
      'm = Map([Spot("Nowhere Inc", "1 Main St, Town", null, null, null, null, null, null, null, [1, 2])])',
      "```",
    ].join("\n");
    const map = mapsOf(uiWithHeldPlaces(uiWithoutPins(written), HELD))[0];
    expect(map?.type === "Map" && map.spots.map((spot) => spot.at)).toEqual([undefined]);
  });
});
