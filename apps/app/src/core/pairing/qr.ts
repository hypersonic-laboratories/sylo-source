// The QR a pairing link is shown as (the pairing code spec, rule 11): the link's text in byte mode, the only mode toqr writes, at error
// correction level M; and the drawing of it, one path of the dark modules' runs inside a light margin.
import { toQR } from "toqr";

// toqr numbers its levels as a QR's format bits do (M 0, L 1, H 2, Q 3), under a const enum its types don't export.
const LEVEL_M = 0;
/** The light margin a scanner needs around the modules to find the code, in modules (ISO/IEC 18004 asks for four). */
export const QUIET_ZONE = 4;

/** The modules of a QR, row by row: `size` by `size`, 1 for a dark one. */
export interface QrMatrix {
  readonly size: number;
  readonly modules: Uint8Array;
}

/** The QR of `text`, in byte mode at level M. */
export function qrMatrix(text: string): QrMatrix {
  const modules = toQR(text, LEVEL_M);
  return { size: Math.round(Math.sqrt(modules.length)), modules };
}

/**
 * The drawing of a QR in a square of `side` units, its margin included: an SVG path of the dark modules, a rectangle for each run of them in
 * a row, so the path stays short and the modules meet with no seam.
 */
export function qrPath(matrix: QrMatrix): { readonly side: number; readonly d: string } {
  const { size, modules } = matrix;
  const runs: string[] = [];
  for (let row = 0; row < size; row++) {
    let column = 0;
    while (column < size) {
      if (modules[row * size + column] !== 1) {
        column++;
        continue;
      }
      const start = column;
      while (column < size && modules[row * size + column] === 1) {
        column++;
      }
      runs.push(`M${start + QUIET_ZONE} ${row + QUIET_ZONE}h${column - start}v1h${start - column}z`);
    }
  }
  return { side: size + 2 * QUIET_ZONE, d: runs.join("") };
}
