/**
 * Countries for the phone step: ISO region, English name, calling code, and (for the countries most
 * people sign up from) the national grouping and an example number used as the field's ghost mask.
 * No libphonenumber: the formatter in ./format.ts only needs lengths and groupings, which live here.
 *
 * Pattern: '#' is a digit, anything else is a literal shown as you type. Countries without a pattern
 * use the generic grouping in format.ts.
 */
import { PHONE_LENGTHS, TRUNK_PREFIXES, TRUNK_PREFIXES_MAYBE } from "./phone-lengths.ts";

export type Country = {
  iso: string;
  name: string;
  /** Calling code without '+', e.g. '1', '44'. */
  dial: string;
  pattern?: string;
  /** National significant number length range (no trunk 0). */
  min?: number;
  max?: number;
  /** Example national number (digits only), shown as the ghost mask. */
  example?: string;
};

const NANP = { dial: "1", pattern: "(###) ###-####", min: 10, max: 10 } as const;

/** Countries with a known grouping. Example numbers are fictional-range where the plan has one. */
const KNOWN: Record<string, Omit<Country, "iso" | "name">> = {
  US: { ...NANP, example: "4155550132" },
  CA: { ...NANP, example: "4165550123" },
  GB: { dial: "44", pattern: "#### ######", min: 10, max: 10, example: "7700900123" },
  IE: { dial: "353", pattern: "## ### ####", min: 9, max: 9, example: "851234567" },
  FR: { dial: "33", pattern: "# ## ## ## ##", min: 9, max: 9, example: "612345678" },
  DE: { dial: "49", pattern: "#### #######", min: 10, max: 11, example: "15123456789" },
  ES: { dial: "34", pattern: "### ## ## ##", min: 9, max: 9, example: "612345678" },
  IT: { dial: "39", pattern: "### ### ####", min: 9, max: 10, example: "3123456789" },
  NL: { dial: "31", pattern: "# ## ## ## ##", min: 9, max: 9, example: "612345678" },
  BE: { dial: "32", pattern: "### ## ## ##", min: 9, max: 9, example: "470123456" },
  CH: { dial: "41", pattern: "## ### ## ##", min: 9, max: 9, example: "781234567" },
  AT: { dial: "43", pattern: "### #######", min: 10, max: 11, example: "6641234567" },
  SE: { dial: "46", pattern: "## ### ## ##", min: 9, max: 9, example: "701234567" },
  NO: { dial: "47", pattern: "### ## ###", min: 8, max: 8, example: "41234567" },
  DK: { dial: "45", pattern: "## ## ## ##", min: 8, max: 8, example: "32123456" },
  FI: { dial: "358", pattern: "## ### ####", min: 9, max: 10, example: "412345678" },
  PT: { dial: "351", pattern: "### ### ###", min: 9, max: 9, example: "912345678" },
  PL: { dial: "48", pattern: "### ### ###", min: 9, max: 9, example: "512345678" },
  GR: { dial: "30", pattern: "### ### ####", min: 10, max: 10, example: "6912345678" },
  TR: { dial: "90", pattern: "### ### ## ##", min: 10, max: 10, example: "5012345678" },
  IL: { dial: "972", pattern: "## ### ####", min: 9, max: 9, example: "501234567" },
  AE: { dial: "971", pattern: "## ### ####", min: 9, max: 9, example: "501234567" },
  SA: { dial: "966", pattern: "## ### ####", min: 9, max: 9, example: "512345678" },
  IN: { dial: "91", pattern: "##### #####", min: 10, max: 10, example: "8123456789" },
  PK: { dial: "92", pattern: "### #######", min: 10, max: 10, example: "3012345678" },
  IR: { dial: "98", pattern: "### ### ####", min: 10, max: 10, example: "9123456789" },
  CN: { dial: "86", pattern: "### #### ####", min: 11, max: 11, example: "13123456789" },
  HK: { dial: "852", pattern: "#### ####", min: 8, max: 8, example: "51234567" },
  TW: { dial: "886", pattern: "### ### ###", min: 9, max: 9, example: "912345678" },
  JP: { dial: "81", pattern: "## #### ####", min: 10, max: 10, example: "9012345678" },
  KR: { dial: "82", pattern: "## #### ####", min: 9, max: 10, example: "1012345678" },
  SG: { dial: "65", pattern: "#### ####", min: 8, max: 8, example: "81234567" },
  PH: { dial: "63", pattern: "### ### ####", min: 10, max: 10, example: "9051234567" },
  ID: { dial: "62", pattern: "### #### #####", min: 9, max: 12, example: "812345678" },
  AU: { dial: "61", pattern: "### ### ###", min: 9, max: 9, example: "412345678" },
  NZ: { dial: "64", pattern: "## ### ####", min: 8, max: 10, example: "211234567" },
  MX: { dial: "52", pattern: "## #### ####", min: 10, max: 10, example: "2221234567" },
  BR: { dial: "55", pattern: "## ##### ####", min: 10, max: 11, example: "11961234567" },
  AR: { dial: "54", pattern: "## #### ####", min: 10, max: 11, example: "1123456789" },
  CO: { dial: "57", pattern: "### ### ####", min: 10, max: 10, example: "3211234567" },
  CL: { dial: "56", pattern: "# #### ####", min: 9, max: 9, example: "221234567" },
  ZA: { dial: "27", pattern: "## ### ####", min: 9, max: 9, example: "711234567" },
  NG: { dial: "234", pattern: "### ### ####", min: 10, max: 10, example: "8021234567" },
  EG: { dial: "20", pattern: "### ### ####", min: 10, max: 10, example: "1001234567" },
  KE: { dial: "254", pattern: "### ######", min: 9, max: 9, example: "712123456" },
  UA: { dial: "380", pattern: "## ### ## ##", min: 9, max: 9, example: "501234567" },
};

/** iso|name|dial for everything else (generic grouping, 6-12 digits). */
const OTHERS = `AF|Afghanistan|93
AL|Albania|355
DZ|Algeria|213
AS|American Samoa|1
AD|Andorra|376
AO|Angola|244
AI|Anguilla|1
AG|Antigua and Barbuda|1
AM|Armenia|374
AW|Aruba|297
AZ|Azerbaijan|994
BS|Bahamas|1
BH|Bahrain|973
BD|Bangladesh|880
BB|Barbados|1
BY|Belarus|375
BZ|Belize|501
BJ|Benin|229
BM|Bermuda|1
BT|Bhutan|975
BO|Bolivia|591
BA|Bosnia and Herzegovina|387
BW|Botswana|267
VG|British Virgin Islands|1
BN|Brunei|673
BG|Bulgaria|359
BF|Burkina Faso|226
BI|Burundi|257
KH|Cambodia|855
CM|Cameroon|237
CV|Cape Verde|238
KY|Cayman Islands|1
CF|Central African Republic|236
TD|Chad|235
KM|Comoros|269
CG|Congo|242
CD|Congo (DRC)|243
CR|Costa Rica|506
CI|Côte d’Ivoire|225
HR|Croatia|385
CU|Cuba|53
CW|Curaçao|599
CY|Cyprus|357
CZ|Czechia|420
DJ|Djibouti|253
DM|Dominica|1
DO|Dominican Republic|1
EC|Ecuador|593
SV|El Salvador|503
GQ|Equatorial Guinea|240
ER|Eritrea|291
EE|Estonia|372
SZ|Eswatini|268
ET|Ethiopia|251
FO|Faroe Islands|298
FJ|Fiji|679
GF|French Guiana|594
PF|French Polynesia|689
GA|Gabon|241
GM|Gambia|220
GE|Georgia|995
GH|Ghana|233
GI|Gibraltar|350
GL|Greenland|299
GD|Grenada|1
GP|Guadeloupe|590
GU|Guam|1
GT|Guatemala|502
GG|Guernsey|44
GN|Guinea|224
GW|Guinea-Bissau|245
GY|Guyana|592
HT|Haiti|509
HN|Honduras|504
HU|Hungary|36
IS|Iceland|354
IQ|Iraq|964
IM|Isle of Man|44
JM|Jamaica|1
JE|Jersey|44
JO|Jordan|962
KZ|Kazakhstan|7
KI|Kiribati|686
XK|Kosovo|383
KW|Kuwait|965
KG|Kyrgyzstan|996
LA|Laos|856
LV|Latvia|371
LB|Lebanon|961
LS|Lesotho|266
LR|Liberia|231
LY|Libya|218
LI|Liechtenstein|423
LT|Lithuania|370
LU|Luxembourg|352
MO|Macao|853
MG|Madagascar|261
MW|Malawi|265
MY|Malaysia|60
MV|Maldives|960
ML|Mali|223
MT|Malta|356
MH|Marshall Islands|692
MQ|Martinique|596
MR|Mauritania|222
MU|Mauritius|230
YT|Mayotte|262
FM|Micronesia|691
MD|Moldova|373
MC|Monaco|377
MN|Mongolia|976
ME|Montenegro|382
MS|Montserrat|1
MA|Morocco|212
MZ|Mozambique|258
MM|Myanmar|95
NA|Namibia|264
NR|Nauru|674
NP|Nepal|977
NC|New Caledonia|687
NI|Nicaragua|505
NE|Niger|227
MK|North Macedonia|389
MP|Northern Mariana Islands|1
OM|Oman|968
PW|Palau|680
PS|Palestine|970
PA|Panama|507
PG|Papua New Guinea|675
PY|Paraguay|595
PE|Peru|51
PR|Puerto Rico|1
QA|Qatar|974
RE|Réunion|262
RO|Romania|40
RU|Russia|7
RW|Rwanda|250
KN|Saint Kitts and Nevis|1
LC|Saint Lucia|1
VC|Saint Vincent and the Grenadines|1
WS|Samoa|685
SM|San Marino|378
ST|São Tomé and Príncipe|239
SN|Senegal|221
RS|Serbia|381
SC|Seychelles|248
SL|Sierra Leone|232
SX|Sint Maarten|1
SK|Slovakia|421
SI|Slovenia|386
SB|Solomon Islands|677
SO|Somalia|252
SS|South Sudan|211
LK|Sri Lanka|94
SD|Sudan|249
SR|Suriname|597
SY|Syria|963
TJ|Tajikistan|992
TZ|Tanzania|255
TH|Thailand|66
TL|Timor-Leste|670
TG|Togo|228
TO|Tonga|676
TT|Trinidad and Tobago|1
TN|Tunisia|216
TM|Turkmenistan|993
TC|Turks and Caicos Islands|1
TV|Tuvalu|688
VI|U.S. Virgin Islands|1
UG|Uganda|256
UY|Uruguay|598
UZ|Uzbekistan|998
VU|Vanuatu|678
VA|Vatican City|39
VE|Venezuela|58
VN|Vietnam|84
YE|Yemen|967
ZM|Zambia|260
ZW|Zimbabwe|263`;

const KNOWN_NAMES: Record<string, string> = {
  US: "United States",
  CA: "Canada",
  GB: "United Kingdom",
  IE: "Ireland",
  FR: "France",
  DE: "Germany",
  ES: "Spain",
  IT: "Italy",
  NL: "Netherlands",
  BE: "Belgium",
  CH: "Switzerland",
  AT: "Austria",
  SE: "Sweden",
  NO: "Norway",
  DK: "Denmark",
  FI: "Finland",
  PT: "Portugal",
  PL: "Poland",
  GR: "Greece",
  TR: "Türkiye",
  IL: "Israel",
  AE: "United Arab Emirates",
  SA: "Saudi Arabia",
  IN: "India",
  PK: "Pakistan",
  IR: "Iran",
  CN: "China",
  HK: "Hong Kong",
  TW: "Taiwan",
  JP: "Japan",
  KR: "South Korea",
  SG: "Singapore",
  PH: "Philippines",
  ID: "Indonesia",
  AU: "Australia",
  NZ: "New Zealand",
  MX: "Mexico",
  BR: "Brazil",
  AR: "Argentina",
  CO: "Colombia",
  CL: "Chile",
  ZA: "South Africa",
  NG: "Nigeria",
  EG: "Egypt",
  KE: "Kenya",
  UA: "Ukraine",
};

function build(): Country[] {
  const list: Country[] = Object.entries(KNOWN).map(([iso, k]) => ({ iso, name: KNOWN_NAMES[iso] ?? iso, ...k }));
  for (const line of OTHERS.split("\n")) {
    const [iso = "", name = "", dial = ""] = line.split("|");
    // NANP members share the North American grouping
    list.push(dial === "1" ? { iso, name, ...NANP } : { iso, name, dial });
  }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

/** Every country, alphabetical. */
export const COUNTRIES: readonly Country[] = build();
export const BY_ISO: ReadonlyMap<string, Country> = new Map(COUNTRIES.map((c) => [c.iso, c]));

export function countryFor(iso: string | undefined | null): Country {
  return (iso ? BY_ISO.get(iso.toUpperCase()) : undefined) ?? BY_ISO.get("US") ?? { iso: "US", name: "United States", ...NANP };
}

/** Regional-indicator emoji for an ISO region ('CA' -> 🇨🇦). */
export function flagOf(iso: string): string {
  return String.fromCodePoint(...[...iso.toUpperCase()].map((ch) => 0x1f1e6 + ch.charCodeAt(0) - 65));
}

/** Longest calling-code prefix of `digits` ('447700…' -> GB). For '1', keep the current NANP country. */
export function countryFromInternational(digits: string, current: Country): { country: Country; rest: string } | null {
  for (let len = 3; len >= 1; len--) {
    const code = digits.slice(0, len);
    if (current.dial === code) {
      return { country: current, rest: digits.slice(len) };
    }
    const hit = code === "1" ? BY_ISO.get("US") : (COUNTRIES.find((c) => c.dial === code && KNOWN[c.iso]) ?? COUNTRIES.find((c) => c.dial === code));
    if (hit) {
      return { country: hit, rest: digits.slice(len) };
    }
  }
  return null;
}

/**
 * The country calling code `digits` begin with (`'6141…'` is `'61'`), or none. Calling codes are prefix-free, so a number has at most one; a code this table does not hold is
 * none, which is the safe answer for a reader that only trusts a code it knows.
 */
export function callingCodeOf(digits: string): string | undefined {
  return [3, 2, 1].map((length) => digits.slice(0, length)).find((code) => COUNTRIES.some((country) => country.dial === code));
}

/**
 * The trunk prefix a number of the country calling code `dial` is written with at home (`0`; Hungary's `06`; North America's `1`), when it is certain that the prefix written after
 * the code is that and no part of the number (`+44 07700 900123`, `+36 06 30 123 4567`): every country with the code has it and no number begins with it. Generated with the lengths.
 */
export function trunkPrefixOf(dial: string): string | undefined {
  return TRUNK_PREFIXES[dial];
}

/**
 * Whether `national`, the digits after a country calling code `dial`, can be a number of that code, by the lengths a number of any kind can have in the countries that share it
 * (`PHONE_LENGTHS`, generated from libphonenumber's metadata: never the `min` and `max` above, which are one mobile mask a country for the signup field), or `undefined` when the
 * data holds no length for the code (nothing is judged). The digits are the number's own: a trunk zero after the code (`trunkPrefixOf`, written `+44 (0)20 ...` or `+44 020 ...`) is
 * dropped by the caller before it asks, and a `0` is never counted as a digit, or left out, only to make a length fit.
 */
export function nationalLengthFits(dial: string, national: string): boolean | undefined {
  const lengths = PHONE_LENGTHS[dial];
  if (lengths === undefined) {
    return undefined;
  }
  // A code where a number may begin with the trunk prefix as well as follow it (Rwanda's 0, Russia's 8): either reading fitting is enough, since neither is certain.
  const maybe = TRUNK_PREFIXES_MAYBE[dial];
  return lengths.includes(national.length) || (maybe !== undefined && national.startsWith(maybe) && lengths.includes(national.length - maybe.length));
}
