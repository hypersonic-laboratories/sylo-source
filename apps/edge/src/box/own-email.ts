// The email of the person's own that a sign-in types as the account on an email-only page, when the Vault holds no login for the site (`Sylo.#ownSignInEmail`). Pure: it
// reads the person's details and the addresses of their connected mail, returns one address or none, and never logs, keeps or returns anything else.
import { atIdentityPage, isHttps } from "@sylo/protocol/box/identity-pages";
import type { Detail } from "@sylo/protocol/client/details";
import { namesSignInSite, type SignInWords } from "../egress.ts";

/** Whether `text` is shaped like an email address: one `@`, something either side, and a dot in the domain. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

const normal = (text: string): string => text.trim().toLowerCase();

/**
 * Which of the person's own emails is typed: only a detail of type email kept for themselves (never one kept for someone they book for) that is shaped like an address. If any
 * is one of their connected mailboxes, only those are considered, since the mail look can read the code there; of the ones left, the primary, else the first in their order.
 * None when they keep no email of their own.
 */
export function ownSignInEmail(details: readonly Detail[] | undefined, mailboxes: readonly string[]): string | undefined {
  const own = (details ?? []).filter((detail) => detail.type === "email" && detail.for === undefined && EMAIL_SHAPE.test(detail.value.trim()));
  const connected = new Set(mailboxes.map(normal));
  const readable = own.filter((detail) => connected.has(normal(detail.value)));
  const among = readable.length > 0 ? readable : own;
  const chosen = among.find((detail) => detail.primary === true) ?? among[0];
  return chosen === undefined ? undefined : chosen.value.trim();
}

/** Where the chosen address came from, in fixed words for a log: one of their connected mailboxes (the mail look can read the code there), else their primary or first. */
export type OwnEmailSource = "connected" | "primary";

/** Why no own email is typed for a page, in fixed words: the only thing a log says of it. */
export type OwnEmailSkip = "not_fillable" | "identity_page" | "site_not_named" | "no_own_email" | "not_kept";

/**
 * The one decision of whether the person's own email is the account of an email-only page, and which: the address, or the fixed word of the first thing that says no. The
 * page is an `https` one (`isHttps`) and no identity provider's (`atIdentityPage`), the person's own words name its site (`namesSignInSite`, the anchor of a named
 * account, so a lookalike address is not it), and the address is one of their own details (`ownSignInEmail`) that `words.kept` also holds, never one kept for someone they
 * book for. Pure; the address is returned to the caller and never put in a reason.
 */
export function ownEmailFor(input: {
  readonly page: string;
  readonly words: SignInWords;
  readonly details: readonly Detail[] | undefined;
  readonly mailboxes: readonly string[];
}): { readonly email: string; readonly source: OwnEmailSource } | { readonly skip: OwnEmailSkip } {
  const { page, words } = input;
  if (!isHttps(page)) {
    return { skip: "not_fillable" };
  }
  if (atIdentityPage(page)) {
    return { skip: "identity_page" };
  }
  if (!namesSignInSite(page, words)) {
    return { skip: "site_not_named" };
  }
  const email = ownSignInEmail(input.details, input.mailboxes);
  if (email === undefined) {
    return { skip: "no_own_email" };
  }
  const source: OwnEmailSource = input.mailboxes.some((box) => normal(box) === normal(email)) ? "connected" : "primary";
  return words.kept.includes(email.toLowerCase()) ? { email, source } : { skip: "not_kept" };
}
