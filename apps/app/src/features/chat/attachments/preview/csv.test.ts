import { describe, expect, it } from "vitest";

import { columnWidths, guessDelimiter, MAX_ROWS, parseCsv } from "./csv";

describe("csv", () => {
  it("parses quotes, embedded delimiters, newlines in cells and CRLF", () => {
    const t = parseCsv('a,b,c\r\n1,"x, y","say ""hi"""\r\n"multi\nline",2,3\r\n');
    expect(t.rows).toEqual([
      ["a", "b", "c"],
      ["1", "x, y", 'say "hi"'],
      ["multi\nline", "2", "3"],
    ]);
    expect(t.columns).toBe(3);
  });

  it("drops a byte-order mark, keeps a last row with no newline, skips blank lines", () => {
    expect(parseCsv("﻿a,b\n\n1,2").rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("guesses the delimiter", () => {
    expect(guessDelimiter("a;b;c\n1;2;3")).toBe(";");
    expect(guessDelimiter("a\tb\tc")).toBe("\t");
    expect(guessDelimiter("a,b,c")).toBe(",");
    expect(guessDelimiter("a,b", "x.tsv")).toBe("\t");
  });

  it("bounds the rows and says so", () => {
    const big = Array.from({ length: MAX_ROWS + 50 }, (_, i) => `${i},x`).join("\n");
    const t = parseCsv(big);
    expect(t.rows).toHaveLength(MAX_ROWS);
    expect(t.truncated).toBe(true);
  });

  it("sizes a column to what it holds", () => {
    expect(columnWidths([["a", "a long long long cell"]], 2)).toEqual([6, 28]);
    expect(columnWidths([["amount"], ["1"]], 1)).toEqual([9]);
  });
});
