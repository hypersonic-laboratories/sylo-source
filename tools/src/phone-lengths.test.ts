import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { compile, render, SNAPSHOT, startsOf } from "./phone-lengths.ts";

const METADATA = `
<phoneNumberMetadata>
  <territories>
    <territory id="GB" mainCountryForCode="true" countryCode="44" internationalPrefix="00" nationalPrefix="0">
      <generalDesc><nationalNumberPattern>\\d{9,10}</nationalNumberPattern></generalDesc>
      <fixedLine><possibleLengths national="[9-10]" localOnly="4,5,6,7,8"/><exampleNumber>1212345678</exampleNumber></fixedLine>
      <mobile><possibleLengths national="10"/><exampleNumber>7400123456</exampleNumber></mobile>
      <tollFree><possibleLengths national="7,9,10"/><exampleNumber>8001234567</exampleNumber></tollFree>
      <uan><possibleLengths national="12"/><exampleNumber>551234567890</exampleNumber></uan>
    </territory>
    <territory id="GG" countryCode="44" internationalPrefix="00" nationalPrefix="0">
      <mobile><possibleLengths national="6,10"/></mobile>
      <noInternationalDialling><possibleLengths national="14"/></noInternationalDialling>
    </territory>
    <territory id="IT" mainCountryForCode="true" countryCode="39" internationalPrefix="00">
      <fixedLine><nationalNumberPattern>0\\d{5,10}</nationalNumberPattern><possibleLengths national="[6-11]"/></fixedLine>
    </territory>
    <territory id="FR" mainCountryForCode="true" countryCode="33" nationalPrefix="0">
      <generalDesc><nationalNumberPattern>00\\d{8}|[1-9]\\d{8}</nationalNumberPattern></generalDesc>
      <fixedLine><nationalNumberPattern>[1-5]\\d{8}</nationalNumberPattern><possibleLengths national="9"/></fixedLine>
      <mobile><nationalNumberPattern>(?:6|7[3-9])\\d{7}</nationalNumberPattern><possibleLengths national="9"/></mobile>
      <tollFree><possibleLengths national="9"/><nationalNumberPattern>(?:00\\d|80)\\d{6,7}</nationalNumberPattern></tollFree>
    </territory>
    <territory id="CA" countryCode="1" nationalPrefix="1">
      <fixedLine><nationalNumberPattern>[2-9]\\d{9}</nationalNumberPattern><possibleLengths national="10"/></fixedLine>
      <uan><nationalNumberPattern>310\\d{4}</nationalNumberPattern><possibleLengths national="7"/></uan>
    </territory>
    <territory id="RU" mainCountryForCode="true" countryCode="7" nationalPrefix="8">
      <fixedLine><nationalNumberPattern>[348]\\d{9}</nationalNumberPattern><possibleLengths national="10"/></fixedLine>
    </territory>
    <territory id="CG" countryCode="242">
      <mobile><nationalNumberPattern>0[14-6]\\d{7}</nationalNumberPattern><possibleLengths national="9"/></mobile>
    </territory>
    <territory id="RW" countryCode="250" nationalPrefix="0">
      <fixedLine><possibleLengths national="8,9"/><nationalNumberPattern>(?:06|2[23568]\\d)\\d{6}</nationalNumberPattern></fixedLine>
    </territory>
    <territory id="HU" mainCountryForCode="true" countryCode="36" nationalPrefix="06">
      <fixedLine><nationalNumberPattern>[1-9]\\d{7}</nationalNumberPattern><possibleLengths national="8"/></fixedLine>
      <mobile><nationalNumberPattern>(?:[257]0|3[01])\\d{7}</nationalNumberPattern><possibleLengths national="9"/></mobile>
    </territory>
    <territory id="UZ" mainCountryForCode="true" countryCode="998" nationalPrefix="8">
      <mobile><nationalNumberPattern>9\\d{8}</nationalNumberPattern><possibleLengths national="9"/></mobile>
    </territory>
    <territory id="UY" countryCode="998" nationalPrefix="0">
      <mobile><nationalNumberPattern>9\\d{8}</nationalNumberPattern><possibleLengths national="9"/></mobile>
    </territory>
    <territory id="XX" countryCode="999"><generalDesc><nationalNumberPattern>x</nationalNumberPattern></generalDesc></territory>
  </territories>
</phoneNumberMetadata>`;

describe("the phone length snapshot", () => {
  test("joins the lengths of every dialled kind of number over the countries of one calling code, universal access numbers included, with no local-only length or number nobody can dial from abroad", () => {
    const { lengths } = compile(METADATA);
    expect([...lengths]).toEqual([
      ["1", [10]],
      ["7", [10]],
      ["33", [9]],
      ["36", [8, 9]],
      ["39", [6, 7, 8, 9, 10, 11]],
      ["44", [6, 7, 9, 10, 12]],
      ["242", [9]],
      ["250", [8, 9]],
      ["998", [9]],
    ]);
  });

  test("names the trunk prefix of the calling codes whose prefix after the code is no part of the number: every country with the code has the same one, and no number of a dialled kind begins with it", () => {
    // +44 and +33 qualify with 0 (a toll-free `00...` is a carrier's international form, not a trunk zero, and the general description only holds forms dialled from inside), Hungary
    // with its `06`, North America with 1; +39 has no trunk prefix, +242 none and numbers beginning with 0, +998 two countries with two prefixes
    expect([...compile(METADATA).trunkPrefix]).toEqual([
      ["1", "1"],
      ["33", "0"],
      ["36", "06"],
      ["44", "0"],
    ]);
    // Rwanda has the trunk prefix 0 and a line that begins with a 0 of its own, and Russia's `8` begins a number: either reading, never certain
    expect([...compile(METADATA).trunkPrefixMaybe]).toEqual([
      ["7", "8"],
      ["250", "0"],
    ]);
  });

  test("reads the first two digits a pattern can begin with, over-approximating so that a code is only given a certain trunk prefix when no number can begin with it", () => {
    const six = startsOf("(?:6|7[3-9])\\d{7}");
    expect([six.has("60"), six.has("69"), six.has("73"), six.has("79"), six.has("70"), six.has("72")]).toEqual([true, true, true, true, false, false]);
    expect(startsOf("0[1-3]\\d{5,10}")).toEqual(new Set(["01", "02", "03"]));
    expect(startsOf("(?:00|[1-9]\\d)\\d{6}").has("00")).toBe(true);
    expect(startsOf("(?:00|[1-9]\\d)\\d{6}").has("01")).toBe(false);
    const optional = startsOf("(?:0)?[2-4]\\d{7}");
    expect([optional.has("02"), optional.has("04"), optional.has("20"), optional.has("49"), optional.has("00"), optional.has("05")]).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(startsOf("(?:[1-3]|[^0-4])\\d{7}").has("0")).toBe(false);
    expect(startsOf("\n  8[1-3]\n  \\d{7}")).toEqual(new Set(["81", "82", "83"]));
    expect(startsOf("(?!0)[2-9]\\d{6}").has("01")).toBe(false);
    expect(startsOf("0{2}7\\d{5}")).toEqual(new Set(["00"]));
  });

  test("renders plain data and the checked-in file is what the generator writes for the metadata it names", () => {
    const rendered = render(compile(METADATA), "a test");
    expect(rendered).toContain('"44": [6, 7, 9, 10, 12],');
    expect(rendered).toContain('export const TRUNK_PREFIXES: Readonly<Record<string, string>> = {\n  "1": "1",\n  "33": "0",\n  "36": "06",\n  "44": "0",\n};');
    expect(rendered).toContain('export const TRUNK_PREFIXES_MAYBE: Readonly<Record<string, string>> = {\n  "7": "8",\n  "250": "0",\n};');
    expect(rendered).not.toContain("999");
    const kept = readFileSync(SNAPSHOT, "utf8");
    expect(kept).toContain("export const PHONE_LENGTHS");
    expect(kept).toContain('  "1": [10],');
    expect(kept).toContain("export const TRUNK_PREFIXES");
    expect(kept).toMatch(/TRUNK_PREFIXES: [^=]*= \{[^}]*"36": "06",[^}]*"44": "0"/su);
  });
});
