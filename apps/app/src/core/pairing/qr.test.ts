import { STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { writeCode, writeLink } from "@sylo/protocol/pairing-code";
import { describe, expect, it } from "vitest";
import { type QrMatrix, QUIET_ZONE, qrMatrix, qrPath } from "./qr.ts";

const CODE = "K7MPQ9WX4J";

function link(host: string, code: string): string {
  const written = writeLink("pairing", host, code);
  if (!written.ok) {
    throw new Error(`no link: ${written.code}`);
  }
  return written.url;
}

const at = (matrix: QrMatrix, row: number, column: number): number => matrix.modules[row * matrix.size + column] ?? 0;

// ISO/IEC 18004: the format bits beside the top-left finder, most significant first, under their fixed mask; the level's two bits lead
// (M 00, L 01, H 10, Q 11), then the data mask's three.
function format(matrix: QrMatrix): { readonly level: string; readonly mask: number } {
  const cells: readonly (readonly [number, number])[] = [
    [8, 0],
    [8, 1],
    [8, 2],
    [8, 3],
    [8, 4],
    [8, 5],
    [8, 7],
    [8, 8],
    [7, 8],
    [5, 8],
    [4, 8],
    [3, 8],
    [2, 8],
    [1, 8],
    [0, 8],
  ];
  const value = cells.reduce((bits, [row, column]) => (bits << 1) | at(matrix, row, column), 0) ^ 0b101010000010010;
  return { level: ["M", "L", "H", "Q"][value >> 13] ?? "", mask: (value >> 10) & 7 };
}

const MASKS: readonly ((row: number, column: number) => boolean)[] = [
  (i, j) => (i + j) % 2 === 0,
  (i) => i % 2 === 0,
  (_i, j) => j % 3 === 0,
  (i, j) => (i + j) % 3 === 0,
  (i, j) => (Math.floor(i / 2) + Math.floor(j / 3)) % 2 === 0,
  (i, j) => ((i * j) % 2) + ((i * j) % 3) === 0,
  (i, j) => (((i * j) % 2) + ((i * j) % 3)) % 2 === 0,
  (i, j) => (((i + j) % 2) + ((i * j) % 3)) % 2 === 0,
];

// The first data bits, unmasked: they fill the rightmost two columns upwards from the bottom corner, the right one first, and up to row 9
// nothing else sits there in a code below version 7.
function firstBits(matrix: QrMatrix): number[] {
  const mask = MASKS[format(matrix).mask] ?? (() => false);
  const bits: number[] = [];
  for (let row = matrix.size - 1; row >= 9; row--) {
    for (const column of [matrix.size - 1, matrix.size - 2]) {
      bits.push(at(matrix, row, column) ^ (mask(row, column) ? 1 : 0));
    }
  }
  return bits;
}

const number = (bits: readonly number[]): number => bits.reduce((value, bit) => value * 2 + bit, 0);

describe("a pairing link's QR", () => {
  it("holds a staging link's text in byte mode at level M, as a version 3 code", () => {
    const text = link(STAGING_LINK_HOST, CODE);
    const matrix = qrMatrix(text);
    expect(matrix.size).toBe(29);
    expect(format(matrix).level).toBe("M");
    const bits = firstBits(matrix);
    expect(bits.slice(0, 4)).toEqual([0, 1, 0, 0]);
    expect(number(bits.slice(4, 12))).toBe(text.length);
    const bytes = [0, 1, 2].map((index) => number(bits.slice(12 + 8 * index, 20 + 8 * index)));
    expect(String.fromCharCode(...bytes)).toBe("htt");
  });

  it("holds a production link the same way", () => {
    const text = link("link.sylo.im", CODE);
    const matrix = qrMatrix(text);
    expect(matrix.size).toBe(29);
    expect(format(matrix).level).toBe("M");
    const bits = firstBits(matrix);
    expect(bits.slice(0, 4)).toEqual([0, 1, 0, 0]);
    expect(number(bits.slice(4, 12))).toBe(text.length);
  });

  it("changes with the code", () => {
    const other = writeCode("ABCD", "EFGHJ");
    if (!other.ok) {
      throw new Error("no code");
    }
    const first = qrMatrix(link(STAGING_LINK_HOST, CODE));
    const second = qrMatrix(link(STAGING_LINK_HOST, other.code));
    expect(second.modules).not.toEqual(first.modules);
  });
});

describe("its drawing", () => {
  it("covers exactly the dark modules, inside a margin of four", () => {
    const matrix = qrMatrix(link(STAGING_LINK_HOST, CODE));
    const drawn = qrPath(matrix);
    expect(drawn.side).toBe(matrix.size + 2 * QUIET_ZONE);
    expect(drawn.d.replace(/M\d+ \d+h\d+v1h-\d+z/g, "")).toBe("");
    const painted = new Uint8Array(drawn.side * drawn.side);
    for (const run of drawn.d.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)) {
      const [x, y, width, back] = run.slice(1).map(Number) as [number, number, number, number];
      expect(back).toBe(width);
      painted.fill(1, y * drawn.side + x, y * drawn.side + x + width);
    }
    const expected = new Uint8Array(drawn.side * drawn.side);
    for (let row = 0; row < matrix.size; row++) {
      for (let column = 0; column < matrix.size; column++) {
        expected[(row + QUIET_ZONE) * drawn.side + column + QUIET_ZONE] = at(matrix, row, column);
      }
    }
    expect(painted).toEqual(expected);
  });
});
