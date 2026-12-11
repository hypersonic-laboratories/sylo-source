/** CSV and TSV into rows (pure; tested): RFC 4180 quoting, a delimiter guessed from the first line, bounded. */

export const MAX_ROWS = 5000;
export const MAX_COLS = 80;

/** The delimiter a file uses: a tab for .tsv, else whichever of `, ; tab` the first line has most of. */
export function guessDelimiter(text: string, name = ""): string {
  if (/\.tsv$/i.test(name)) return "\t";
  const first = text.slice(0, text.search(/\r?\n/) === -1 ? text.length : text.search(/\r?\n/));
  let best = ",";
  let n = 0;
  for (const d of [",", ";", "\t", "|"]) {
    const c = first.split(d).length - 1;
    if (c > n) {
      n = c;
      best = d;
    }
  }
  return best;
}

export type Table = { rows: string[][]; truncated: boolean; columns: number };

export function parseCsv(text: string, delimiter = ","): Table {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let truncated = false;
  const endRow = () => {
    row.push(cell);
    cell = "";
    if (row.length > 1 || row[0] !== "") rows.push(row.slice(0, MAX_COLS));
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow();
      if (rows.length >= MAX_ROWS) {
        truncated = i < src.length - 1;
        break;
      }
    } else cell += ch;
  }
  if (rows.length < MAX_ROWS && (cell !== "" || row.length)) endRow();
  const columns = rows.reduce((m, r) => Math.max(m, r.length), 0);
  return { rows, truncated, columns };
}

/** A column's width in characters, from what it holds (the first few hundred rows), between 6 and 40. */
export function columnWidths(rows: string[][], columns: number): number[] {
  const out: number[] = [];
  for (let c = 0; c < columns; c++) {
    let w = 6;
    // the header is bold and a little wider per character: give it room, so a name is never cut to "amou"
    for (let r = 0; r < Math.min(rows.length, 300); r++)
      w = Math.max(w, Math.min(40, Math.ceil((rows[r][c] ?? "").length * (r === 0 ? 1.25 : 1)) + (r === 0 ? 1 : 0)));
    out.push(w);
  }
  return out;
}
