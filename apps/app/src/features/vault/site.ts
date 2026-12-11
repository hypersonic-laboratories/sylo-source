/** A site as the Vault names it, in a file of its own so what needs only this takes nothing else. */

/** "www.torontohydro.com" → "torontohydro.com": a site is shown without its www. (a scheme in front stays as typed). Only for showing: a login is kept for the origin typed, which is matched exactly. */
export function withoutWww(site: string): string {
  return site.trim().replace(/^(https?:\/\/)?www\./i, "$1");
}

/**
 * The login already kept for this site and username (www. and capitals aside), or undefined: two of one are never kept, so a login for
 * `www.example.com` and one for `example.com` are twins. What is kept stays the origin typed; only the comparison leaves www. off.
 */
export function twinOf<T extends { readonly site: string; readonly username?: string | undefined }>(
  logins: readonly T[],
  site: string,
  username: string,
): T | undefined {
  const hostOf = (text: string) =>
    withoutWww(text)
      .toLowerCase()
      .replace(/^https:\/\//, "")
      .replace(/[/?#].*$/, "");
  const host = hostOf(site);
  const who = username.trim().toLowerCase();
  return logins.find((login) => hostOf(login.site) === host && (login.username ?? "").trim().toLowerCase() === who);
}

/** How many characters of a site's address the banner shows before it is trimmed in the middle. */
export const SITE_SHOWN_MAX = 36;

/**
 * A site for a line that holds only so much, trimmed in the MIDDLE so the end of the address always shows: the end is where it is, and a long
 * lookalike (`paypal.com.secure-login.example.net`) must not push it out of sight. An address that fits is returned as it is.
 */
export function siteTrimmed(site: string, max = SITE_SHOWN_MAX): string {
  if (site.length <= max) return site;
  const head = Math.ceil((max - 1) / 3);
  return `${site.slice(0, head)}…${site.slice(site.length - (max - 1 - head))}`;
}

/** The part of an address that says who owns it, for showing plainly: `login.paypal.com.evil.io` → `evil.io`, `a.b.example.co.uk` → `example.co.uk`. A guess, only for showing. */
export function siteOwner(site: string): string {
  const host =
    site
      .trim()
      .toLowerCase()
      .replace(/^[a-z]+:\/\//, "")
      .split(/[/?#:]/)[0] ?? "";
  const labels = host.split(".").filter((label) => label.length > 0);
  if (labels.length <= 2) return labels.join(".");
  const last = labels[labels.length - 1] ?? "";
  const before = labels[labels.length - 2] ?? "";
  // a country's own second level (`co.uk`, `com.au`) takes one more label
  const second = last.length === 2 && ["co", "com", "org", "net", "gov", "edu", "ac", "ne", "or"].includes(before);
  return labels.slice(second ? -3 : -2).join(".");
}

/** Whether an address is longer than a line shows whole, so its end needs saying. */
export const siteIsLong = (site: string, max = SITE_SHOWN_MAX): boolean => site.trim().length > max;
