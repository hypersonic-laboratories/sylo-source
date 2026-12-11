// Which groups of Settings draw their hairlines from the page's edge: only the ones with no plate in them at all (plate-group.ts, used by parts.tsx `Group`).
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { hasNoPlate } from "./plate-group.ts";

// stand-ins for parts.tsx's Row and ToggleRow (that file draws with react-native, which this project does not load)
const Row = () => null;
const ToggleRow = () => null;
const icon = { ios: "bell", android: "notifications", web: "notifications" } as const;
const el = (type: unknown, props: object = {}) => ({ type, props: { title: "x", ...props } });
const group = (...children: { type: unknown; props: unknown }[]) => hasNoPlate(children, [Row, ToggleRow]);

describe("a group without plates", () => {
  it("is a group of rows and switches that have no icon", () => {
    expect(group(el(Row), el(Row), el(ToggleRow, { value: true }))).toBe(true);
  });

  it("is not a group with a plated row, a plated switch, or a row with its own leading picture", () => {
    expect(group(el(Row, { icon }))).toBe(false);
    expect(group(el(ToggleRow, { icon, value: true }))).toBe(false);
    expect(group(el(Row, { leading: {} }))).toBe(false);
  });

  it("is not a mixed group: the plate's inset holds for the whole list", () => {
    expect(group(el(Row), el(Row, { icon }))).toBe(false);
  });

  it("is not a group with anything else in it (a field, a wrapper), nor an empty one", () => {
    expect(group(el(Row), el("div"))).toBe(false);
    expect(group()).toBe(false);
  });
});

describe("the Group in parts.tsx", () => {
  const source = ts.sys.readFile(filePathOf(new URL("./parts.tsx", import.meta.url))) ?? "";

  it("starts its hairlines by what `hasNoPlate` says of its Row and ToggleRow children, besides `plain`", () => {
    expect(source).not.toBe("");
    expect(source).toContain("hasNoPlate(rows, [Row, ToggleRow])");
    expect(source).toMatch(/const bare = plain \|\| noPlate;/);
  });
});
