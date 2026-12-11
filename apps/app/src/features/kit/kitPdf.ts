/**
 * The Emergency Kit as a one-page PDF ("Save a copy"): the 24 words numbered in two columns, and a line on keeping it. Written by hand, in the
 * standard fonts every PDF reader has, so no library is needed and nothing is fetched. The page holds the words only: no email, no account id.
 * Letter size; ASCII throughout (the word list is), so a byte is a character.
 */
const PAGE = { width: 612, height: 792 } as const;
const MARGIN = 56;
const COLUMNS = [MARGIN, 330] as const;
const ROWS = 12;
const TOP = 628;
const ROW_HEIGHT = 34;

export const KIT_PDF_NAME = "Sylo Emergency Kit.pdf";

/** A PDF text string: parentheses and backslashes escaped. */
function text(value: string): string {
  return `(${value.replace(/[\\()]/g, "\\$&")})`;
}

function line(font: string, size: number, x: number, y: number, gray: number, value: string): string {
  return `BT /${font} ${size} Tf ${gray} g ${x} ${y} Td ${text(value)} Tj ET`;
}

/** The page's drawing instructions: heading, the numbered words, the keeping line. */
function content(words: readonly string[]): string {
  const out: string[] = [
    line("B", 30, MARGIN, 700, 0, "Emergency Kit"),
    line("F", 13, MARGIN, 676, 0.4, "Your 24 recovery words for Sylo, in order."),
    `0.85 G 0.75 w ${MARGIN} 652 m ${PAGE.width - MARGIN} 652 l S`,
  ];
  words.forEach((word, index) => {
    const column = Math.floor(index / ROWS);
    const x = COLUMNS[column] ?? COLUMNS[1];
    const y = TOP - (index % ROWS) * ROW_HEIGHT;
    out.push(line("M", 13, x, y, 0.5, String(index + 1).padStart(2, " ")));
    out.push(line("MB", 19, x + 34, y - 2, 0, word));
  });
  out.push(
    line("B", 13, MARGIN, 190, 0, "Keep this somewhere safe."),
    line("F", 12, MARGIN, 170, 0.25, "Anyone who has these words can open your Sylo. Don't send them to anyone,"),
    line("F", 12, MARGIN, 154, 0.25, "and don't keep this page where others can read it."),
    line("F", 12, MARGIN, 130, 0.25, "To use them on a new phone: open Sylo, sign in, and enter all 24 words in order."),
  );
  return out.join("\n");
}

/** The Kit's PDF, as bytes. Throws for anything but 24 words: a Kit is never a partial page. */
export function kitPdf(words: readonly string[]): Uint8Array {
  if (words.length !== 24 || words.some((word) => !/^[a-z]+$/.test(word))) {
    throw new Error("a Kit has 24 words");
  }
  const stream = content(words);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Contents 4 0 R /Resources << /Font << /F 5 0 R /B 6 0 R /M 7 0 R /MB 8 0 R >> >> >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold /Encoding /WinAnsiEncoding >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}
