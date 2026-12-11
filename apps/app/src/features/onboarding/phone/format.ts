/**
 * As-you-type phone formatting without libphonenumber. Pure functions (unit-testable, worklet-free).
 *
 * The field shows two runs of text: what you typed, formatted, and a dim "ghost" of the rest of the
 * country's example number in the same grouping, so you can see how many digits are left. The
 * TextInput's value is only the typed run and always ends on a digit, so Backspace removes a digit,
 * never a bracket.
 */
import { type Country, countryFromInternational } from "./countries";

const GENERIC = { min: 6, max: 12 } as const;

export function limits(c: Country) {
  return { min: c.min ?? GENERIC.min, max: c.max ?? GENERIC.max };
}

/** Generic grouping for countries without a pattern: 3s, never a lone trailing digit. */
function genericPattern(n: number): string {
  const groups: number[] = [];
  let left = Math.max(n, 1);
  while (left > 0) {
    if (left === 4 || left === 2) {
      groups.push(left);
      left = 0;
    } else {
      groups.push(Math.min(3, left));
      left -= Math.min(3, left);
    }
  }
  return groups.map((g) => "#".repeat(g)).join(" ");
}

function patternFor(c: Country, n: number): string {
  if (c.pattern) {
    // variable-length countries: extend the last group when someone types past the pattern
    const slots = (c.pattern.match(/#/g) ?? []).length;
    return n > slots ? c.pattern + "#".repeat(n - slots) : c.pattern;
  }
  return genericPattern(n);
}

/**
 * Digits only, minus a typed national prefix: NANP drops a leading 1 (people type 1-416-…),
 * everyone else a leading trunk 0 (07700 … in the UK). Capped at the country's maximum.
 */
export function nationalDigits(text: string, c: Country): string {
  let d = text.replace(/\D/g, "");
  if (c.dial === "1") d = d.replace(/^1/, "");
  else d = d.replace(/^0/, "");
  return d.slice(0, limits(c).max);
}

/**
 * Read whatever arrived (typing, paste, contact autofill "+44 7700 900123", "‭+1 (416) 555-0123‬").
 * An explicit '+' is honoured as the country code (KyKu PhoneNumber.normalized), so a pasted
 * international number switches the country.
 */
export function readInput(text: string, current: Country): { country: Country; digits: string } {
  // drop the invisible direction marks iOS wraps around numbers copied from Phone or Contacts
  const visible = text.replace(/[؜​-‏‪-‮⁠⁦-⁩]/g, "").trim();
  if (visible.startsWith("+")) {
    const all = visible.replace(/\D/g, "");
    const hit = countryFromInternational(all, current);
    if (hit) return { country: hit.country, digits: nationalDigits(hit.rest, hit.country) };
  }
  return { country: current, digits: nationalDigits(visible, current) };
}

/** The two runs the field draws: `typed` (the input's value) and `ghost` (the rest of the mask). */
export function maskParts(c: Country, digits: string): { typed: string; ghost: string } {
  const pattern = patternFor(c, Math.max(digits.length, c.example?.length ?? 0));
  const example = c.example ?? "";
  let typed = "";
  let ghost = "";
  let i = 0; // digit index into the pattern
  let pendingLiterals = "";
  for (const ch of pattern) {
    if (ch === "#") {
      if (i < digits.length) {
        typed += pendingLiterals + digits[i];
        pendingLiterals = "";
      } else {
        ghost += pendingLiterals + (example[i] ?? "");
        pendingLiterals = "";
        if (!example[i]) break; // no example: no ghost past the typed digits
      }
      i++;
    } else {
      pendingLiterals += ch;
    }
  }
  // literals before the first digit (NANP's "(") belong to the typed run once anything is typed
  if (digits.length === 0) return { typed: "", ghost: c.example ? ghost + pendingLiterals.replace(/[\s-]+$/, "") : "" };
  return { typed, ghost };
}

/** Plausible enough to send a code: right length, and NANP area/exchange codes start 2-9. */
export function isPlausible(c: Country, digits: string): boolean {
  const { min, max } = limits(c);
  if (digits.length < min || digits.length > max) return false;
  if (c.dial === "1") return /^[2-9]\d{2}[2-9]\d{6}$/.test(digits);
  return true;
}

/** Long enough that a wrong number should say so (rather than "keep typing"). */
export function isComplete(c: Country, digits: string): boolean {
  return digits.length >= limits(c).max;
}

export function toE164(c: Country, digits: string): string {
  return `+${c.dial}${digits}`;
}

/**
 * Readable international form for sentences ("I sent a code to +1 (416) 555‑0123."): non-breaking
 * spaces and a non-breaking hyphen so it never wraps mid-number.
 */
export function formatInternational(c: Country, digits: string): string {
  const { typed } = maskParts(c, digits);
  return `+${c.dial} ${typed}`.replace(/ /g, " ").replace(/-/g, "‑");
}
