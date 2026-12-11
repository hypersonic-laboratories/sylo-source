/**
 * The Vault's contract (labels only, and secret hygiene): your saved
 * logins and cards, as the app sees them. The app holds labels only (the site, the masked account,
 * a card's brand, last four, expiry and nickname); a password or a card number lives in the pod and
 * comes back only for a moment, after Face ID, to be shown or copied. A security code is never kept.
 *
 *   VaultLogin       torontohydro.com · y···@outlook.com · last used Sep 3 by "Toronto Hydro bill"
 *   VaultCardEntry   Visa ···· 4242 · 08/28 · "Travel" (the chat cards' VaultCard, plus when it was used)
 *   VaultEvent       what the pod reports: saved, deleted, restored (Undo), used by an errand, revealed
 *
 * Secrets never travel in these: no password, no card number, no security code (as the app says: "Filled
 * from your Vault. The model never sees it.").
 */
import type { VaultCard } from "@/mock/cards/types";
import type { SiteRef } from "@/mock/events";

export type { VaultCard };

/** The last time an errand used an entry (the errand's title, as Things shows it). */
export type VaultUse = { at: number; errand: string };

/** How a login signs in: with its password, with another account (Google, Apple, a company's single sign-on), an emailed code or link, or a passkey. */
export type SignInMethod = "social" | "email" | "passkey";

/** Who answers a sign-in with a login: `ask` you first, before every sign-in or fill; `own` your Sylo on its own, even with your phone away. */
export type LoginFills = "ask" | "own";

/** A saved login, as anyone but you sees it: the site and the account (masked), never the password. */
export type VaultLogin = {
  id: string;
  kind: "login";
  site: SiteRef;
  /** Masked: "y···@outlook.com" (the pod keeps the full one). */
  account: string;
  /** How it signs in; absent for a login saved before there was a choice, which is a password. */
  method?: SignInMethod;
  /** Who the account is with (Google, Apple, a name typed), for the social method. */
  provider?: string;
  /** False for a site with no password; absent (the sample story's) means it has one. */
  hasPassword?: boolean;
  /** What the login says of who answers a sign-in with it; absent, it follows the account's level (Transcendence acts first, the others ask). */
  fills?: LoginFills;
  savedAt: number;
  lastUsed?: VaultUse;
  /** The words the Logins search finds it by, lowercase: its site, its account as typed and its title. Labels only, never a secret. */
  find?: string;
};

/** A saved card's label (the chat cards' VaultCard): never the number, never the security code. */
export type VaultCardEntry = VaultCard & {
  kind: "card";
  savedAt: number;
  lastUsed?: VaultUse;
};

/** An authenticator code your Vault keeps for a site: who issued it and the account, never its key or a code. */
export type VaultCode = {
  id: string;
  kind: "code";
  site: SiteRef;
  /** Masked, as a login's: "y···@outlook.com", or who issued it. */
  account: string;
  title?: string;
  /** The login this code goes with on screen, where it was added with one. */
  login?: string;
  savedAt: number;
};

export type VaultEntry = VaultLogin | VaultCardEntry;

/** The one secret an entry has: a login's password, a card's number. */
export type VaultSecretKind = "password" | "number";

/**
 * What the pod reports about the Vault. `revealed` is the audit line for a secret shown or copied on
 * a device (after Face ID); the secret itself never rides in an event.
 */
export type VaultEvent =
  | { type: "vault.saved"; entry: VaultEntry }
  | { type: "vault.deleted"; id: string }
  | { type: "vault.restored"; entry: VaultEntry }
  | { type: "vault.used"; id: string; use: VaultUse }
  | { type: "vault.revealed"; id: string; secret: VaultSecretKind; to: "screen" | "clipboard"; at: number };
