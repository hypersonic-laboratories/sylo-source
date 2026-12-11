import { describe, expect, test } from "vitest";
import { isExtractSelector, parseExtractField, parseExtractFields, readBoxExtract } from "./extract.ts";
import { BOX_MINOR } from "./frames.ts";
import { boxCallBudgetMs, boxLineOf, boxOps, checkBoxArgs, classifyBoxOp, EXTRACT_MINOR, observingOps } from "./ops.ts";

const ok = { ok: true };
const invalid = { ok: false, code: "invalid_args" };
const base = { rows: "li.item", fields: ["title=a.t@text"] };

describe("extract (rule 198)", () => {
  test("is minor 39, a see op of the window's line, and a box lists it from that minor", () => {
    expect(EXTRACT_MINOR).toBe(39);
    expect(BOX_MINOR).toBeGreaterThanOrEqual(EXTRACT_MINOR);
    expect(classifyBoxOp("extract")).toEqual({ class: "see", own: false, budgetMs: 10_000 });
    expect(boxCallBudgetMs("extract", base)).toBe(10_000);
    expect(boxOps).toContain("extract");
    expect(boxLineOf("extract")).toBeUndefined();
    // It answers with rows, not an observation, so it takes no layout.
    expect(observingOps.has("extract")).toBe(false);
  });

  test("is unsupported on a connection below minor 39 and accepted from it", () => {
    expect(checkBoxArgs("extract", base, EXTRACT_MINOR - 1)).toEqual({ ok: false, code: "unsupported" });
    expect(checkBoxArgs("extract", base, EXTRACT_MINOR)).toEqual(ok);
    expect(checkBoxArgs("extract", { ...base, window: "w2", skip: 10_000, limit: 200 }, EXTRACT_MINOR)).toEqual(ok);
  });

  test("bounds every argument", () => {
    for (const bad of [
      { fields: base.fields },
      { rows: base.rows },
      { ...base, rows: "x".repeat(201) },
      { ...base, rows: "" },
      { ...base, fields: [] },
      { ...base, fields: Array.from({ length: 13 }, (_, at) => `f${at}=@text`) },
      { ...base, fields: ["a=@text", "a=.x@href"] },
      { ...base, fields: ["A=@text"] },
      { ...base, fields: [`${"n".repeat(33)}=@text`] },
      { ...base, fields: ["a=@value"] },
      { ...base, fields: ["a@text"] },
      { ...base, fields: "a=@text" },
      { ...base, skip: -1 },
      { ...base, skip: 10_001 },
      { ...base, skip: 1.5 },
      { ...base, limit: 0 },
      { ...base, limit: 201 },
      { ...base, layout: "rich" },
      { ...base, frames: "top" },
      { ...base, extra: 1 },
    ]) {
      expect(checkBoxArgs("extract", bad, EXTRACT_MINOR), JSON.stringify(bad)).toEqual(invalid);
    }
    expect(checkBoxArgs("extract", { ...base, fields: Array.from({ length: 12 }, (_, at) => `f${at}=@text`) }, EXTRACT_MINOR)).toEqual(ok);
  });
});

describe("a field's text", () => {
  test("reads name, selector and read, the selector optional, splitting at the first = and the last @", () => {
    expect(parseExtractField("price=.price@text")).toEqual({ name: "price", at: ".price", read: "text" });
    // biome-ignore lint/security/noSecrets: a selector or an example address, not a secret
    expect(parseExtractField("link=a[href^=https]@href")).toEqual({ name: "link", at: "a[href^=https]", read: "href" });
    expect(parseExtractField("row=@label")).toEqual({ name: "row", at: undefined, read: "label" });
    for (const read of ["text", "href", "src", "alt", "title", "label", "datetime"]) {
      expect(parseExtractField(`a=@${read}`)?.read).toBe(read);
    }
    for (const bad of ["", "=@text", "a=text", "a=x@", "a=x@other", "A=x@text", "a b=x@text", "a=x@y@text", 7, undefined]) {
      expect(parseExtractField(bad), String(bad)).toBeUndefined();
    }
    expect(parseExtractFields(["a=@text", "b=@href"])?.map((each) => each.name)).toEqual(["a", "b"]);
    expect(parseExtractFields(["a=@text", "a=@href"])).toBeUndefined();
  });
});

describe("a selector", () => {
  test("takes names, combinators, attribute forms and tree-shape pseudo-classes", () => {
    for (const good of [
      "li.item",
      "table > tbody > tr",
      "ul li:nth-child(2n+1)",
      "div.card:not(.ad)",
      "li:has(a.badge)",
      // biome-ignore lint/security/noSecrets: a selector or an example address, not a secret
      "a[href^='https']",
      "tr:first-child, tr:last-child",
      "[data-row-id]",
      ".título",
      "*",
    ]) {
      expect(isExtractSelector(good), good).toBe(true);
    }
  });

  test("refuses what could read a control's value one yes or no at a time, an escape, a line break, and what is too long", () => {
    for (const bad of [
      "",
      "   ",
      // biome-ignore lint/security/noSecrets: a selector or an example address, not a secret
      "input[value^='a'] ~ div",
      "input[ VALUE ='a'] + div",
      // biome-ignore lint/security/noSecrets: a selector or an example address, not a secret
      "div:has(input[value])",
      "input:valid ~ div",
      "input:checked + span",
      "input:placeholder-shown + span",
      "div:focus",
      "p::before",
      "a:hover",
      "a\\76alue",
      "div\n.x",
      "a{b}",
      "x".repeat(201),
      "a:nth-child(2)::after",
    ]) {
      expect(isExtractSelector(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("the result", () => {
  test("reads rows of texts or nulls and a count, and nothing else", () => {
    expect(readBoxExtract('{"rows":[["a",null],["b","c"]],"more":3}')).toEqual({
      rows: [
        ["a", null],
        ["b", "c"],
      ],
      more: 3,
    });
    expect(readBoxExtract('{"rows":[],"more":0}')).toEqual({ rows: [], more: 0 });
    for (const bad of [
      "",
      "[]",
      '{"rows":[]}',
      '{"rows":[[1]],"more":0}',
      '{"rows":[[]],"more":0}',
      '{"rows":[["a"]],"more":-1}',
      '{"rows":[["a"]],"more":0,"x":1}',
      '{"rows":"a","more":0}',
    ]) {
      expect(readBoxExtract(bad), bad).toBeUndefined();
    }
  });
});
