// An sRGB colour profile, built here because the library carries none: what a wide-colour picture's pixels are converted to before its own profile is dropped. Without
// this an iPhone's Display P3 photo keeps its numbers and loses their meaning, and looks duller than the same picture in the cloud, which makes the same conversion.
const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));
const be32 = (value: number): number[] => [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
const fixed = (value: number): number[] => be32(Math.round(value * 65_536));
const xyz = (x: number, y: number, z: number): number[] => [...ascii("XYZ "), 0, 0, 0, 0, ...fixed(x), ...fixed(y), ...fixed(z)];

// One localized string, which is how a version 4 profile says its name and its copyright.
function words(text: string): number[] {
  const wide = [...text].flatMap((char) => [0, char.charCodeAt(0)]);
  return [...ascii("mluc"), 0, 0, 0, 0, ...be32(1), ...be32(12), ...ascii("enUS"), ...be32(wide.length), ...be32(28), ...wide];
}

// IEC 61966-2-1's curve: Y = (aX + b) ^ g from d up, and cX below it.
function curve(): number[] {
  return [...ascii("para"), 0, 0, 0, 0, 0, 3, 0, 0, ...fixed(2.4), ...fixed(1 / 1.055), ...fixed(0.055 / 1.055), ...fixed(1 / 12.92), ...fixed(0.04045)];
}

/** The profile's bytes: matrix and curves, version 4, the primaries adapted to D50 as the format has them. */
export function srgbProfile(): Uint8Array {
  const tags: readonly (readonly [string, readonly number[]])[] = [
    ["desc", words("sRGB")],
    ["cprt", words("none")],
    ["wtpt", xyz(0.9642, 1, 0.8249)],
    ["rXYZ", xyz(0.436, 0.2225, 0.0139)],
    ["gXYZ", xyz(0.3851, 0.7169, 0.0971)],
    ["bXYZ", xyz(0.1431, 0.0606, 0.7139)],
    ["rTRC", curve()],
    ["gTRC", curve()],
    ["bTRC", curve()],
  ];
  const tableBytes = 4 + tags.length * 12;
  let at = 128 + tableBytes;
  const table: number[] = [...be32(tags.length)];
  const data: number[] = [];
  for (const [name, body] of tags) {
    const padded = [...body, ...new Array<number>((4 - (body.length % 4)) % 4).fill(0)];
    table.push(...ascii(name), ...be32(at), ...be32(body.length));
    data.push(...padded);
    at += padded.length;
  }
  const file = new Uint8Array(at);
  file.set(be32(at), 0);
  file.set(be32(0x04300000), 8);
  file.set(ascii("mntrRGB XYZ "), 12);
  file.set(ascii("acsp"), 36);
  file.set([...fixed(0.9642), ...fixed(1), ...fixed(0.8249)], 68);
  file.set(table, 128);
  file.set(data, 128 + tableBytes);
  return file;
}
