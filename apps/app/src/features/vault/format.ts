/**
 * The Vault's words and numbers, as plain functions (no React): how an account is masked, how a card
 * number is grouped, which brand a number is, whether it's a real number (Luhn), whether an expiry
 * is still ahead, and the "Last used …" line.
 *
 *   maskAccount('yara@outlook.com')     // "y···@outlook.com"
 *   cardBrand('4242 4242 …')            // 'Visa'
 *   groupNumber('378282246391005')      // "3782 822463 91005" (Amex: 4-6-5)
 *   maskedNumber('Amex', '1005')        // "•••• •••••• •1005"
 *   usedLine(entry.lastUsed, now)       // "Last used Sep 24 · Air Canada refund" | "Not used yet"
 */
import { t } from "@lingui/core/macro";

import { startOfDay } from "@/features/things/time";
import { dayOnly } from "@/i18n/format";

import type { VaultCard, VaultLogin, VaultUse } from "./types";

type Brand = VaultCard["brand"];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export { maskAccount } from "./mask";
export { siteIsLong, siteOwner, siteTrimmed, twinOf, withoutWww } from "./site";

/** "https://www.TorontoHydro.com/login" → "torontohydro.com"; null when it isn't a site. */
export function siteFrom(input: string): string | null {
  const host = input
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/^www\./, "")
    .split(/[/?#:]/)[0];
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && !host.startsWith("-") ? host : null;
}

export const digits = (s: string) => s.replace(/\D/g, "");

/** Which of the Vault's brands a number belongs to, from its first digits; null for any other. */
export function cardBrand(number: string): Brand | null {
  const d = digits(number);
  if (/^4/.test(d)) return "Visa";
  if (/^3[47]/.test(d)) return "Amex";
  if (/^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d\d|27[01]\d|2720)/.test(d)) return "Mastercard";
  return null;
}

/** How many digits a brand's number has. */
export const cardLength = (brand: Brand | null) => (brand === "Amex" ? 15 : 16);

/** The Luhn check every real card number passes (a typo almost never does). */
export function luhn(number: string): boolean {
  const d = digits(number);
  if (d.length < 12) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let x = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) {
      x *= 2;
      if (x > 9) x -= 9;
    }
    sum += x;
  }
  return sum % 10 === 0;
}

/** Digits in the groups printed on the card: 4-4-4-4, or 4-6-5 for Amex (partial input groups as typed). */
export function groupNumber(number: string, brand: Brand | null = cardBrand(number)): string {
  const d = digits(number).slice(0, cardLength(brand));
  const sizes = brand === "Amex" ? [4, 6, 5] : [4, 4, 4, 4];
  const out: string[] = [];
  let i = 0;
  for (const n of sizes) {
    if (i >= d.length) break;
    out.push(d.slice(i, i + n));
    i += n;
  }
  return out.join(" ");
}

/**
 * The number as the card face prints it while hidden: the groups as bullets, the last four in digits.
 * A drawing of a card (Wallet's convention); text rows keep their middle dots ("···· 4242"),
 * which in a monospaced face on the card read as a dotted rule.
 */
export function maskedNumber(brand: Brand, last4: string): string {
  return brand === "Amex" ? `•••• •••••• •${last4}` : `•••• •••• •••• ${last4}`;
}

/** "08/28" → { month: 8, year: 2028 }; null when it isn't MM/YY. */
export function parseExpiry(s: string): { month: number; year: number } | null {
  const m = /^(\d{1,2})\s*\/\s*(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const month = Number(m[1]);
  if (month < 1 || month > 12) return null;
  return { month, year: 2000 + Number(m[2]) };
}

/** Typing "0828" or "08/2" becomes "08/28" as you go (the slash arrives on its own). */
export function formatExpiry(typed: string): string {
  const d = digits(typed).slice(0, 4);
  return d.length > 2 ? `${d.slice(0, 2)}/${d.slice(2)}` : d;
}

/** A card works through the last day of its expiry month. */
export function expired(e: { month: number; year: number }, now: number): boolean {
  return new Date(e.year, e.month, 1).getTime() <= now;
}

/** "today", "yesterday", "Sep 24" (the year only when it isn't this year); `Today` at the start of a value. */
export function when(ms: number, now: number, capital = false): string {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86_400_000);
  if (days === 0) return capital ? t`Today` : t`today`;
  if (days === 1) return capital ? t`Yesterday` : t`yesterday`;
  return dayOnly(
    ms,
    () => {
      const d = new Date(ms);
      const year = d.getFullYear() !== new Date(now).getFullYear() ? `, ${d.getFullYear()}` : "";
      return `${MONTHS[d.getMonth()]} ${d.getDate()}${year}`;
    },
    now,
  );
}

/** "Last used Sep 24 · Air Canada refund" | "Not used yet". */
export function usedLine(use: VaultUse | undefined, now: number): string {
  if (!use) return t`Not used yet`;
  const day = when(use.at, now);
  const errand = use.errand;
  return t`Last used ${day} · ${errand}`;
}

const providerAccount = (provider: string): string => t`${provider} account`;

/**
 * How a login signs in, in a few words: "Password", the account's provider ("Google"), "Emailed code or link" or "Passkey". A login saved
 * before there was a choice is a password; one with no method and no password says so rather than guess.
 */
export function signInWords(login: Pick<VaultLogin, "method" | "provider" | "hasPassword">): string {
  switch (login.method) {
    case "social":
      return login.provider ? providerAccount(login.provider) : t`Another account`;
    case "email":
      return t`Emailed code or link`;
    case "passkey":
      return t`Passkey`;
    default:
      return login.hasPassword === false ? t`No password` : t`Password`;
  }
}

/**
 * A login's tag in the Vault list, one function for every kind: how it signs in ("Password", "Google account", "Emailed code or link", "Passkey"),
 * and ", authenticator code" when the Vault keeps a code for it.
 */
export function loginTag(login: Pick<VaultLogin, "method" | "provider" | "hasPassword">, hasCode: boolean): string {
  const how = signInWords(login);
  return hasCode ? t`${how}, authenticator code` : how;
}

/** "Saved Mar 2" (when an entry came into the Vault). */
export function savedLine(at: number, now: number): string {
  const day = when(at, now);
  return t`Saved ${day}`;
}

/** A card as a screen reader says it: its name, its nickname when it has one, and when it expires. */
export function cardSummary(name: string, nickname: string | undefined, expires: string): string {
  return nickname ? t`${name}, ${nickname}, expires ${expires}` : t`${name}, expires ${expires}`;
}
