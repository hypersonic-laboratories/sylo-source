// For tests only: a synthetic RoboForm-style export of odd rows, and what each row is expected to come to. Nothing in it is a real person's.

export type RowKind = "plain" | "second-password" | "second-note" | "no-password" | "note" | "form-password" | "unicode" | "long" | "unreadable";

/** A password made from a tag, so two rows with one tag hold one password. */
export function password(tag: string): string {
  // FNV-1a over the tag, twice with different bases: 14 hex digits that repeat for a tag and differ between tags.
  const hash = (basis: number) => {
    let value = basis;
    for (const char of tag) {
      value = Math.imul(value ^ (char.codePointAt(0) ?? 0), 16_777_619) >>> 0;
    }
    return value.toString(16).padStart(8, "0");
  };
  return `Zq${hash(2_166_136_261)}${hash(0x9e3779b1).slice(0, 6)}!x`;
}

const quote = (cell: string): string => (/[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell);

/**
 * A RoboForm export of `rows` records (the mix of a real one, shuffled by a fixed seed): plain logins, the same site and username with
 * another password, with the same password and a note added, with no password, notes that are no login, a password only in a form field,
 * unicode, very long fields, and one row of control characters.
 */
export function roboformExport(rows: number): { readonly csv: string; readonly rows: number } {
  const header = ["Name", "Url", "MatchUrl", "Login", "Pwd", "Note", "Folder", "RfFieldsV2"];
  const all: string[][] = [];
  const plain = (i: number, prefix = "Site") =>
    all.push([
      `${prefix} ${i}`,
      `https://${prefix.toLowerCase()}${i}.example.test/login`,
      "",
      `user${i}@example.test`,
      password(`p${prefix}${i}`),
      "",
      "Synthetic",
      "",
    ]);
  const share = Math.max(1, Math.floor(rows / 25));
  const base = rows - share * 5;
  for (let i = 0; i < base; i += 1) {
    plain(i);
  }
  for (let i = 0; i < Math.min(share, base); i += 1) {
    all.push([`Site ${i} again`, `https://site${i}.example.test/login`, "", `user${i}@example.test`, password(`second${i}`), "", "Synthetic", ""]);
    all.push([
      `Site ${i + share} noted`,
      `https://site${i + share}.example.test/login`,
      "",
      `user${i + share}@example.test`,
      password(`pSite${i + share}`),
      `added note ${i}`,
      "Synthetic",
      "",
    ]);
    all.push([`Nopass ${i}`, `https://nopass${i}.example.test/`, "", `nopass${i}@example.test`, "", "", "Synthetic", ""]);
    all.push([`Secure note ${i}`, "", "", "", "", `private note body ${i}`, "Notes", ""]);
    all.push([
      `Odd ${i}`,
      `https://odd${i}.example.test/`,
      "",
      `odd${i}@example.test`,
      "",
      "",
      "Odd",
      `Root Password$,Root Password,,pwd,${password(`root${i}`)}`,
      "Hotspot$,Hotspot,,txt,a base32 looking word",
    ]);
  }
  all.push(["Unreadable", "https://broken.example.test/\u0000\u0001", "", "brk@example.test", "pw\u0000bad", "", "Odd", ""]);
  all.push(["Ünïcödé 日本語 🙂", "https://uni.example.test/", "", "ünï@example.test", `${password("uni")}日本語`, "note ☃", "Synthetic", ""]);
  // A fixed shuffle, so the second row of a pair may come before the first.
  let seed = 1930;
  for (let i = all.length - 1; i > 0; i -= 1) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    const j = seed % (i + 1);
    [all[i], all[j]] = [all[j] as string[], all[i] as string[]];
  }
  const csv = `${[header, ...all].map((row) => row.map(quote).join(",")).join("\r\n")}\r\n`;
  return { csv, rows: all.length };
}
