/**
 * Reads back what `PdfCanvas` wrote, from the bytes, the way a viewer would: the objects, each page's content stream, and every string set with its font,
 * size, colour and position. Independent of the canvas's own ops, so a test that compares them finds a writer bug as well as a layout one.
 */
export type PdfText = { text: string; font: string; size: number; x: number; y: number; color: string };
export type PdfPageRead = { text: PdfText[]; links: string[]; background: string | undefined; width: number; height: number };
export type PdfRead = { pages: PdfPageRead[]; title: string; wellFormed: boolean };

const FONT_NAMES: Record<string, string> = {
  F1: "Helvetica",
  F2: "Helvetica-Bold",
  F3: "Helvetica-Oblique",
  F4: "Helvetica-BoldOblique",
  F5: "Times-Roman",
  F6: "Times-Italic",
  F7: "Courier",
  F8: "Courier-Bold",
};
/** A fallback font's resource name (FB1, FB2): what a string set in one reads as. */
const FALLBACK = /^FB\d+$/;
// the Windows-1252 codes above ASCII the writer uses, back to their characters
const WIN = new Map<number, string>([
  [0x80, "€"],
  [0x85, "…"],
  [0x91, "‘"],
  [0x92, "’"],
  [0x93, "“"],
  [0x94, "”"],
  [0x95, "•"],
  [0x96, "–"],
  [0x97, "\u2014"],
  [0x99, "™"],
]);

function decodeString(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i] as string;
    if (ch !== "\\") out += ch;
    else {
      const octal = /^[0-7]{3}/.exec(raw.slice(i + 1));
      if (octal) {
        const code = Number.parseInt(octal[0], 8);
        out += WIN.get(code) ?? String.fromCharCode(code);
        i += 3;
      } else {
        out += raw[i + 1];
        i += 1;
      }
    }
  }
  return out;
}

const hex = (rgb: string) =>
  `#${rgb
    .split(" ")
    .map((v) =>
      Math.round(Number(v) * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`.toUpperCase();

/** Each fallback font's glyph numbers back to characters, from its ToUnicode map: resource name to (glyph number to text). */
function fallbackMaps(file: string): Map<string, Map<number, string>> {
  const maps = new Map<string, Map<number, string>>();
  for (const font of file.matchAll(/\/Type \/Font \/Subtype \/Type0[^\n]*\/ToUnicode (\d+) 0 R/g)) {
    const name = /\/BaseFont \/\S+Fallback(\d+)/.exec(font[0])?.[1];
    const stream = new RegExp(`\\n${font[1]} 0 obj\\n<< /Length \\d+ >>\\nstream\\n([\\s\\S]*?)endstream`).exec(file)?.[1] ?? "";
    const map = new Map<number, string>();
    for (const m of stream.matchAll(/<([0-9a-f]{4})> <([0-9a-f]+)>/g)) {
      const units = (m[2] as string).match(/.{4}/g) ?? [];
      map.set(Number.parseInt(m[1] as string, 16), String.fromCharCode(...units.map((u) => Number.parseInt(u, 16))));
    }
    maps.set(`FB${name}`, map);
  }
  return maps;
}

export function readPdf(bytes: Uint8Array): PdfRead {
  let file = "";
  for (let i = 0; i < bytes.length; i += 8192) file += String.fromCharCode(...bytes.subarray(i, i + 8192));
  // every object is where the cross-reference table says, and the table is where startxref says
  const start = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(file)?.[1] ?? -1);
  let wellFormed = file.startsWith("%PDF-1.4\n") && file.slice(start, start + 4) === "xref";
  const maps = fallbackMaps(file);
  const entries = [...file.slice(start).matchAll(/^(\d{10}) 00000 n $/gm)];
  entries.forEach((m, i) => {
    if (!file.slice(Number(m[1])).startsWith(`${i + 1} 0 obj\n`)) wellFormed = false;
  });
  const hexTitle = /\/Title <feff([0-9a-f]*)> \/Producer/.exec(file)?.[1];
  const title =
    hexTitle !== undefined
      ? String.fromCharCode(...(hexTitle.match(/.{4}/g) ?? []).map((u) => Number.parseInt(u, 16)))
      : decodeString(/\/Title \((.*?)\) \/Producer/.exec(file)?.[1] ?? "");
  const pages: PdfPageRead[] = [];
  for (const page of file.matchAll(/\/Type \/Page \/Parent[^\n]*\/MediaBox \[0 0 (\d+) (\d+)\][^\n]*\/Contents (\d+) 0 R(?: \/Annots \[([^\]]*)\])?/g)) {
    const [width, height] = [Number(page[1]), Number(page[2])];
    const content = new RegExp(`\\n${page[3]} 0 obj\\n<< /Length \\d+ >>\\nstream\\n([\\s\\S]*?)endstream`).exec(file)?.[1] ?? "";
    const text: PdfText[] = [];
    for (const m of content.matchAll(/^BT (\S+ \S+ \S+) rg \/(F\w+) (\S+) Tf \S+ Tc 1 0 0 1 (\S+) (\S+) Tm (.*) ET$/gm)) {
      // the strings of the text object, each in the face the last Tf named: a fallback font's are glyph numbers, read back through its map
      let face = m[2] as string;
      let stroked = false;
      let said = "";
      let font: string | undefined;
      const named = () => (FALLBACK.test(face) ? (stroked ? "Fallback-Bold" : "Fallback") : (FONT_NAMES[face] ?? "?"));
      for (const part of (m[6] as string).matchAll(/\/(F\w+) \S+ Tf|(\d) Tr|\((?:[^()\\]|\\.)*\) Tj|<([0-9a-f]*)> Tj/g)) {
        if (part[1]) face = part[1];
        else if (part[2] !== undefined) stroked = part[2] === "2";
        else if (part[3] !== undefined) {
          font ??= named();
          const map = maps.get(face);
          said += (part[3].match(/.{4}/g) ?? []).map((g) => map?.get(Number.parseInt(g, 16)) ?? "\ufffd").join("");
        } else {
          font ??= named();
          said += decodeString(part[0].slice(1, part[0].lastIndexOf(")")));
        }
      }
      text.push({
        text: said,
        font: font ?? named(),
        size: Number(m[3]),
        x: Number(m[4]),
        y: height - Number(m[5]),
        color: hex(m[1] as string),
      });
    }
    const links = (page[4] ?? "")
      .split(/ 0 R ?/)
      .filter(Boolean)
      .map((ref) => /\/URI \((.*?)\) >>/.exec(file.slice(file.indexOf(`\n${ref} 0 obj\n`)))?.[1] ?? "")
      .map(decodeString);
    const background = new RegExp(`^(\\S+ \\S+ \\S+) rg 0 0 ${width} ${height} re f$`, "m").exec(content)?.[1];
    pages.push({ text, links, background: background === undefined ? undefined : hex(background), width, height });
  }
  return { pages, title, wellFormed };
}
