import { t } from "@lingui/core/macro";
/**
 * A card's billing address, as the Add and Edit a card forms take it and the card's page shows it: the card's own optional `address`
 * (crypto objects spec, rule 148), sealed with the rest of the card. Plain functions with no store, so the form and its tests use them as they are.
 *
 *   billingFrom({ line1: "123 Main St", city: "Springfield", region: "IL", postal: "62701", country: "United States" })
 *     // { ok: true, address: { line1: "123 Main St", city: "Springfield", region: "IL", postal: "62701", country: "US" } }
 *   addressText(address)   // "123 Main St\nSpringfield, IL 62701\nUnited States"
 */

/** What the card's seal takes: three parts the person must give, three they may leave out. Country is two capital letters. */
export type BillingAddress = {
  line1: string;
  line2?: string;
  city: string;
  region?: string;
  postal?: string;
  country: string;
};

/** The form's fields as typed: country is a name or its two letters. */
export type BillingInput = { line1: string; line2: string; city: string; region: string; postal: string; country: string };

export const EMPTY_BILLING: BillingInput = { line1: "", line2: "", city: "", region: "", postal: "", country: "" };

/** The countries the form knows by name (a person may type the two letters of any other). */
const COUNTRIES: readonly (readonly [code: string, name: string])[] = [
  ["US", "United States"],
  ["CA", "Canada"],
  ["GB", "United Kingdom"],
  ["AU", "Australia"],
  ["NZ", "New Zealand"],
  ["IE", "Ireland"],
  ["DE", "Germany"],
  ["FR", "France"],
  ["ES", "Spain"],
  ["IT", "Italy"],
  ["NL", "Netherlands"],
  ["BE", "Belgium"],
  ["CH", "Switzerland"],
  ["AT", "Austria"],
  ["SE", "Sweden"],
  ["NO", "Norway"],
  ["DK", "Denmark"],
  ["FI", "Finland"],
  ["PT", "Portugal"],
  ["PL", "Poland"],
  ["JP", "Japan"],
  ["KR", "South Korea"],
  ["SG", "Singapore"],
  ["HK", "Hong Kong"],
  ["IN", "India"],
  ["MX", "Mexico"],
  ["BR", "Brazil"],
  ["AR", "Argentina"],
  ["CL", "Chile"],
  ["CO", "Colombia"],
  ["ZA", "South Africa"],
  ["AE", "United Arab Emirates"],
  ["IL", "Israel"],
  ["TR", "Turkey"],
];

const BY_NAME = new Map(COUNTRIES.map(([code, name]) => [name.toLowerCase(), code]));
const NAMES = new Map(COUNTRIES);

/** The two letters a typed country means: a name this form knows, or two letters. Undefined when it is neither. */
export function countryCode(typed: string): string | undefined {
  const text = typed.trim();
  if (/^[a-z]{2}$/i.test(text)) return text.toUpperCase();
  const lower = text.toLowerCase();
  if (lower === "usa" || lower === "u.s." || lower === "u.s.a." || lower === "america") return "US";
  if (lower === "uk" || lower === "great britain" || lower === "england") return "GB";
  return BY_NAME.get(lower);
}

/** What the country field starts with: this phone's region when the form knows its name, else empty. */
export function defaultCountry(locale: string | undefined): string {
  const region = /[-_]([A-Za-z]{2})\b/.exec(locale ?? "")?.[1]?.toUpperCase();
  return (region && NAMES.get(region)) || "";
}

/** Whether the person typed any part of an address (a country the form filled in for them is not one). */
export function typedAny(input: BillingInput, filledCountry: string): boolean {
  const { country, ...rest } = input;
  return Object.values(rest).some((part) => part.trim() !== "") || (country.trim() !== "" && country.trim() !== filledCountry);
}

/** The longest each part may be (crypto objects rule 148), which the form's fields stop at. */
export const BILLING_MAX = { line1: 200, line2: 200, city: 100, region: 100, postal: 20 } as const;

export type BillingProblem = { field: "line1" | "city" | "country"; message: string };

/** The address the form holds, or the first thing the person must still give. All empty is no address at all: `address` undefined. */
export function billingFrom(input: BillingInput, filledCountry = ""): { ok: true; address?: BillingAddress } | ({ ok: false } & BillingProblem) {
  if (!typedAny(input, filledCountry)) return { ok: true };
  const line1 = input.line1.trim();
  const city = input.city.trim();
  if (!line1) return { ok: false, field: "line1", message: t`Type the street address, or clear the billing address.` };
  if (!city) return { ok: false, field: "city", message: t`Type the city.` };
  const tooLong = (Object.keys(BILLING_MAX) as (keyof typeof BILLING_MAX)[]).find((key) => input[key].trim().length > BILLING_MAX[key]);
  if (tooLong) return { ok: false, field: tooLong === "city" ? "city" : "line1", message: t`That part of the address is too long. Shorten it.` };
  const country = countryCode(input.country);
  if (!country) return { ok: false, field: "country", message: t`Type the country, like United States, or its two letters, like US.` };
  const part = (text: string) => text.trim() || undefined;
  const line2 = part(input.line2);
  const region = part(input.region);
  const postal = part(input.postal);
  return { ok: true, address: { line1, city, country, ...(line2 ? { line2 } : {}), ...(region ? { region } : {}), ...(postal ? { postal } : {}) } };
}

/** An address as it reads on the card's page: the street, the city line, the country. */
export function addressText(address: BillingAddress): string {
  const city = [address.city, [address.region, address.postal].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [address.line1, address.line2, city, NAMES.get(address.country) ?? address.country].filter(Boolean).join("\n");
}

/** Where the sample pod keeps a card's billing address: beside the card's own secret, under another key. */
export const billingKey = (cardId: string) => `${cardId}:billing`;

/** What a card's billing address row says once the check passed and the card holds none. */
export const noBilling = (): string => t`None saved. Tap Edit to add one.`;
