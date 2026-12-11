/**
 * Which app a brief item came from, as far as this device can tell: the card names an item's source as mail, calendar or tracked (a mail about a parcel), and
 * the accounts connected say which app that is when there is one of its kind. Two mail apps connected (Gmail and Outlook) leave it unsaid: the card then shows
 * the plain mail glyph rather than guess. Pure, so a test reads exactly what the card draws (./UiBriefParts.tsx `SourceMark`).
 */
import type { BriefSource } from "@sylo/protocol/client/ui";

/** The connectors that hold mail, and those that hold a calendar (Outlook holds both). */
const MAIL = ["gmail", "outlook"] as const;
const CALENDAR = ["google-calendar", "outlook"] as const;

export type SourceApp = { readonly provider: string; readonly name: string };
export type BriefApps = { readonly mail?: SourceApp; readonly calendar?: SourceApp };

type Account = { readonly provider: string; readonly providerName: string; readonly lapsed: boolean };

/** The one connected app of a kind, or none when there is none or more than one. */
function only(accounts: readonly Account[], kinds: readonly string[]): SourceApp | undefined {
  const found = new Map<string, string>();
  for (const account of accounts) if (!account.lapsed && kinds.includes(account.provider)) found.set(account.provider, account.providerName);
  if (found.size !== 1) return undefined;
  const [provider, name] = [...found][0] as [string, string];
  return { provider, name };
}

export function briefApps(accounts: readonly Account[]): BriefApps {
  const mail = only(accounts, MAIL);
  const calendar = only(accounts, CALENDAR);
  return { ...(mail === undefined ? {} : { mail }), ...(calendar === undefined ? {} : { calendar }) };
}

/** The app an item's source is: a tracked parcel was read from the mail. */
export function appOf(source: BriefSource, apps: BriefApps): SourceApp | undefined {
  return source === "calendar" ? apps.calendar : apps.mail;
}
