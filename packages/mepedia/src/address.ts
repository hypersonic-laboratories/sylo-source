// A page's address: `type/slug`. The type is one of ten fixed kinds, and the slug is made from the page's name by a fold to ASCII, so the
// same name always lands on the same address and an accent never forks a page.

import { noteSubjectKinds } from "@sylo/protocol/client/frames";
import { SLUG_MAX_LENGTH } from "./limits.ts";

/**
 * The ten kinds of page, in the order the app lists them: person, pet, place, event, project, decision, work, org, interest, concept. Closed:
 * every reader of a page keeps this promise. They are the wire's subject kinds, one list, so a note's subject always has a page to be.
 */
export const PAGE_TYPES = noteSubjectKinds;
export type PageType = (typeof PAGE_TYPES)[number];

export interface PageAddress {
  readonly type: PageType;
  readonly slug: string;
}

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NON_SLUG = /[^a-z0-9]+/g;
// Combining diacritical marks: a name typed in decomposed form ("e" then U+0301) folds as its precomposed twin does.
const COMBINING_MARKS = /[̀-ͯ]/g;

export function isPageType(value: string): value is PageType {
  return (PAGE_TYPES as readonly string[]).includes(value);
}

/** Lower-case letters and digits in groups joined by single hyphens, at most `SLUG_MAX_LENGTH` characters. */
export function isSlug(value: string): boolean {
  return value.length <= SLUG_MAX_LENGTH && SLUG.test(value);
}

/** `person/mira-ostrova` read into its parts, or undefined when either part is not one. */
export function parseAddress(text: string): PageAddress | undefined {
  const parts = text.split("/");
  if (parts.length !== 2) {
    return undefined;
  }
  const [type = "", slug = ""] = parts;
  return isPageType(type) && isSlug(slug) ? { type, slug } : undefined;
}

export function formatAddress(address: PageAddress): string {
  return `${address.type}/${address.slug}`;
}

export function sameAddress(a: PageAddress, b: PageAddress): boolean {
  return a.type === b.type && a.slug === b.slug;
}

/**
 * The slug for a display name: Latin letters folded to ASCII, lower-cased, every other run of characters made one hyphen, cut to 80 with no
 * hyphen left at the end. A name with nothing foldable in it (one written in Hangul, say) gets `page-` and eight hex digits of a hash of the
 * trimmed name, so it still has one address, the same every time.
 */
export function slugify(name: string): string {
  const folded = foldLatin(name).replace(COMBINING_MARKS, "").toLowerCase();
  const slug = folded.replace(NON_SLUG, "-").replace(/^-+|-+$/g, "");
  const cut = slug.slice(0, SLUG_MAX_LENGTH).replace(/-+$/, "");
  return cut === "" ? `page-${fnv1a(name.trim())}` : cut;
}

/**
 * A Latin letter, and what it folds to: what NFKD and dropping the combining marks leave of it, for Latin-1, Latin Extended-A and -B and
 * Latin Extended Additional (Vietnamese among them), generated from the Unicode data and written out so every runtime folds alike with no
 * `normalize`; then the letters with no mark to drop, spelled out the way the name is said.
 */
const LATIN_FOLD: ReadonlyMap<string, string> = (() => {
  const map = new Map<string, string>();
  // Each group: the ASCII letter, then the letters that fold to it, spaced.
  const groups: readonly (readonly [string, string])[] = [
    ["A", "À Á Â Ã Ä Å Ā Ă Ą Ǎ Ǟ Ǡ Ǻ Ȁ Ȃ Ȧ Ḁ Ạ Ả Ấ Ầ Ẩ Ẫ Ậ Ắ Ằ Ẳ Ẵ Ặ"],
    ["a", "à á â ã ä å ā ă ą ǎ ǟ ǡ ǻ ȁ ȃ ȧ ḁ ẚ ạ ả ấ ầ ẩ ẫ ậ ắ ằ ẳ ẵ ặ"],
    ["B", "Ḃ Ḅ Ḇ"],
    ["b", "ḃ ḅ ḇ"],
    ["C", "Ç Ć Ĉ Ċ Č Ḉ"],
    ["c", "ç ć ĉ ċ č ḉ"],
    ["D", "Ď Ḋ Ḍ Ḏ Ḑ Ḓ"],
    ["d", "ď ḋ ḍ ḏ ḑ ḓ"],
    ["E", "È É Ê Ë Ē Ĕ Ė Ę Ě Ȅ Ȇ Ȩ Ḕ Ḗ Ḙ Ḛ Ḝ Ẹ Ẻ Ẽ Ế Ề Ể Ễ Ệ"],
    ["e", "è é ê ë ē ĕ ė ę ě ȅ ȇ ȩ ḕ ḗ ḙ ḛ ḝ ẹ ẻ ẽ ế ề ể ễ ệ"],
    ["F", "Ḟ"],
    ["f", "ḟ"],
    ["G", "Ĝ Ğ Ġ Ģ Ǧ Ǵ Ḡ"],
    ["g", "ĝ ğ ġ ģ ǧ ǵ ḡ"],
    ["H", "Ĥ Ȟ Ḣ Ḥ Ḧ Ḩ Ḫ"],
    ["h", "ĥ ȟ ḣ ḥ ḧ ḩ ḫ ẖ"],
    ["I", "Ì Í Î Ï Ĩ Ī Ĭ Į İ Ǐ Ȉ Ȋ Ḭ Ḯ Ỉ Ị"],
    ["i", "ì í î ï ĩ ī ĭ į ǐ ȉ ȋ ḭ ḯ ỉ ị"],
    ["J", "Ĵ"],
    ["j", "ĵ ǰ"],
    ["K", "Ķ Ǩ Ḱ Ḳ Ḵ"],
    ["k", "ķ ǩ ḱ ḳ ḵ"],
    ["L", "Ĺ Ļ Ľ Ŀ Ḷ Ḹ Ḻ Ḽ"],
    ["l", "ĺ ļ ľ ŀ ḷ ḹ ḻ ḽ"],
    ["M", "Ḿ Ṁ Ṃ"],
    ["m", "ḿ ṁ ṃ"],
    ["N", "Ñ Ń Ņ Ň Ǹ Ṅ Ṇ Ṉ Ṋ"],
    ["n", "ñ ń ņ ň ŉ ǹ ṅ ṇ ṉ ṋ"],
    ["O", "Ò Ó Ô Õ Ö Ō Ŏ Ő Ơ Ǒ Ǫ Ǭ Ȍ Ȏ Ȫ Ȭ Ȯ Ȱ Ṍ Ṏ Ṑ Ṓ Ọ Ỏ Ố Ồ Ổ Ỗ Ộ Ớ Ờ Ở Ỡ Ợ"],
    ["o", "ò ó ô õ ö ō ŏ ő ơ ǒ ǫ ǭ ȍ ȏ ȫ ȭ ȯ ȱ ṍ ṏ ṑ ṓ ọ ỏ ố ồ ổ ỗ ộ ớ ờ ở ỡ ợ"],
    ["P", "Ṕ Ṗ"],
    ["p", "ṕ ṗ"],
    ["R", "Ŕ Ŗ Ř Ȑ Ȓ Ṙ Ṛ Ṝ Ṟ"],
    ["r", "ŕ ŗ ř ȑ ȓ ṙ ṛ ṝ ṟ"],
    ["S", "Ś Ŝ Ş Š Ș Ṡ Ṣ Ṥ Ṧ Ṩ"],
    ["s", "ś ŝ ş š ſ ș ṡ ṣ ṥ ṧ ṩ ẛ"],
    ["T", "Ţ Ť Ț Ṫ Ṭ Ṯ Ṱ"],
    ["t", "ţ ť ț ṫ ṭ ṯ ṱ ẗ"],
    ["U", "Ù Ú Û Ü Ũ Ū Ŭ Ů Ű Ų Ư Ǔ Ǖ Ǘ Ǚ Ǜ Ȕ Ȗ Ṳ Ṵ Ṷ Ṹ Ṻ Ụ Ủ Ứ Ừ Ử Ữ Ự"],
    ["u", "ù ú û ü ũ ū ŭ ů ű ų ư ǔ ǖ ǘ ǚ ǜ ȕ ȗ ṳ ṵ ṷ ṹ ṻ ụ ủ ứ ừ ử ữ ự"],
    ["V", "Ṽ Ṿ"],
    ["v", "ṽ ṿ"],
    ["W", "Ŵ Ẁ Ẃ Ẅ Ẇ Ẉ"],
    ["w", "ŵ ẁ ẃ ẅ ẇ ẉ ẘ"],
    ["X", "Ẋ Ẍ"],
    ["x", "ẋ ẍ"],
    ["Y", "Ý Ŷ Ÿ Ȳ Ẏ Ỳ Ỵ Ỷ Ỹ"],
    ["y", "ý ÿ ŷ ȳ ẏ ẙ ỳ ỵ ỷ ỹ"],
    ["Z", "Ź Ż Ž Ẑ Ẓ Ẕ"],
    ["z", "ź ż ž ẑ ẓ ẕ"],
  ];
  for (const [ascii, letters] of groups) {
    for (const letter of letters.split(" ")) {
      map.set(letter, ascii);
    }
  }
  // Letters that are a ligature, a digraph or a separate letter rather than a letter with a mark.
  for (const [letter, ascii] of [
    ["Æ", "AE"],
    ["æ", "ae"],
    ["Œ", "OE"],
    ["œ", "oe"],
    ["Þ", "TH"],
    ["þ", "th"],
    ["ß", "ss"],
    ["ẞ", "SS"],
    ["Ð", "D"],
    ["ð", "d"],
    ["Đ", "D"],
    ["đ", "d"],
    ["Ħ", "H"],
    ["ħ", "h"],
    ["ı", "i"],
    ["ĸ", "q"],
    ["Ł", "L"],
    ["ł", "l"],
    ["Ŋ", "N"],
    ["ŋ", "n"],
    ["Ø", "O"],
    ["ø", "o"],
    ["Ǿ", "O"],
    ["ǿ", "o"],
    ["Ŧ", "T"],
    ["ŧ", "t"],
    ["Ǽ", "AE"],
    ["ǽ", "ae"],
    ["Ǣ", "AE"],
    ["ǣ", "ae"],
    ["Ɖ", "D"],
    ["Ƒ", "F"],
    ["ƒ", "f"],
    ["Ɨ", "I"],
    ["Ƶ", "Z"],
    ["ƶ", "z"],
    ["Ǥ", "G"],
    ["ǥ", "g"],
    ["Ə", "E"],
    ["ə", "e"],
    ["Ǝ", "E"],
    ["ǝ", "e"],
    ["Ɛ", "E"],
    ["Ɔ", "O"],
    ["Ĳ", "IJ"],
    ["ĳ", "ij"],
    ["Ǆ", "DZ"],
    ["ǅ", "Dz"],
    ["ǆ", "dz"],
    ["Ǉ", "LJ"],
    ["ǈ", "Lj"],
    ["ǉ", "lj"],
    ["Ǌ", "NJ"],
    ["ǋ", "Nj"],
    ["ǌ", "nj"],
    ["Ǳ", "DZ"],
    ["ǲ", "Dz"],
    ["ǳ", "dz"],
  ] as const) {
    map.set(letter, ascii);
  }
  return map;
})();

/** Full-width forms of ASCII letters and digits (`Ｊｏｓｅ`), as typed with an East Asian keyboard: what NFKD makes of them. */
function foldWidth(char: string): string {
  const point = char.codePointAt(0) ?? 0;
  return point >= 0xff10 && point <= 0xff5a && /[０-９Ａ-Ｚａ-ｚ]/.test(char) ? String.fromCodePoint(point - 0xfee0) : char;
}

function foldLatin(value: string): string {
  let out = "";
  for (const char of value) {
    out += LATIN_FOLD.get(char) ?? foldWidth(char);
  }
  return out;
}

/** FNV-1a over the name's UTF-16 code units, as eight hex digits: the same on every runtime, no randomness. */
function fnv1a(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}
