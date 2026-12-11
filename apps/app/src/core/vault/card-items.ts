// A card as the values the crypto core takes (crypto objects spec, rules 148 and 149): what the person typed on the Add a card form made into
// a card's members, each part checked so the form can say which one is wrong. The core checks them all again, the Luhn digit among them, and
// refuses any member that names a card's code: nothing here or anywhere in the app takes one for keeping.
import type { CardContents } from "./card-keys.ts";
import { isItemText } from "./items.ts";

const MAX_NAME = 200;
const MAX_LINE = 200;
const MAX_CITY = 100;
const MAX_REGION = 100;
const MAX_POSTAL = 20;

/** What the person types for a card: never its code, which is typed for each purchase alone (rule 149). */
export interface CardFields {
  /** As typed: spaces and dashes between its digits are taken out. */
  readonly number: string;
  readonly month: number;
  /** Four digits, or two for this century. */
  readonly year: number;
  readonly name: string;
  /** The billing address, sealed with the card. Left out on an edit keeps the one held; null there takes it away. */
  readonly address?: {
    readonly line1: string;
    readonly line2?: string;
    readonly city: string;
    readonly region?: string;
    readonly postal?: string;
    readonly country: string;
  } | null;
  readonly title?: string;
}

/** The part of a card that breaks its rule (rule 148): what the form says is wrong. */
export type CardFieldProblem = "number" | "expiry" | "name" | "address" | "title";

/** Whether the digits' last is the Luhn check digit of the others (ISO/IEC 7812-1), as rule 148 asks of a card's number. */
export function luhn(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

/** Optional text: undefined when the person left it empty, the text when it fits, null when it breaks its rule. */
function optional(text: string | undefined, max: number): string | undefined | null {
  const trimmed = text?.trim() ?? "";
  if (trimmed === "") {
    return undefined;
  }
  return isItemText(trimmed, max) ? trimmed : null;
}

function addressOf(address: NonNullable<CardFields["address"]>): CardContents["address"] | null {
  const line1 = address.line1.trim();
  const city = address.city.trim();
  const country = address.country.trim().toUpperCase();
  const line2 = optional(address.line2, MAX_LINE);
  const region = optional(address.region, MAX_REGION);
  const postal = optional(address.postal, MAX_POSTAL);
  if (!isItemText(line1, MAX_LINE) || !isItemText(city, MAX_CITY) || !/^[A-Z]{2}$/.test(country) || line2 === null || region === null || postal === null) {
    return null;
  }
  return {
    line1,
    city,
    country,
    ...(line2 === undefined ? {} : { line2 }),
    ...(region === undefined ? {} : { region }),
    ...(postal === undefined ? {} : { postal }),
  };
}

/** A card's members from what the person typed, or the first part that breaks its rule. */
export function cardContents(
  fields: CardFields,
): { readonly ok: true; readonly contents: CardContents } | { readonly ok: false; readonly field: CardFieldProblem } {
  const number = fields.number.replaceAll(/[\s-]/g, "");
  if (!/^[0-9]{12,19}$/.test(number) || !luhn(number)) {
    return { ok: false, field: "number" };
  }
  const year = fields.year < 100 ? 2000 + fields.year : fields.year;
  if (!Number.isInteger(fields.month) || fields.month < 1 || fields.month > 12 || !Number.isInteger(year) || year < 2000 || year > 2099) {
    return { ok: false, field: "expiry" };
  }
  const name = fields.name.trim();
  if (!isItemText(name, MAX_NAME)) {
    return { ok: false, field: "name" };
  }
  const address = fields.address == null ? undefined : addressOf(fields.address);
  if (address === null) {
    return { ok: false, field: "address" };
  }
  const title = optional(fields.title, MAX_NAME);
  if (title === null) {
    return { ok: false, field: "title" };
  }
  const contents: CardContents = {
    number,
    month: fields.month,
    year,
    name,
    ...(address === undefined ? {} : { address }),
    ...(title === undefined ? {} : { title }),
  };
  return { ok: true, contents };
}
