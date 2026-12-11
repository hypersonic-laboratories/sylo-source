import { t } from "@lingui/core/macro";
/**
 * How a login signs in, as the Add a login form offers it: Password, which the Vault keeps as no method at all (core/vault, rule 122), and the
 * three it names, with their plain words and the accounts a social sign-in is with. A login with no method is a password login.
 */
import type { SymbolViewProps } from "expo-symbols";

import type { SignInMethod } from "./types";

export type Glyph = SymbolViewProps["name"];

/** The accounts a social or company sign-in is usually with; the last one lets the person type their own. */
export const PROVIDERS = ["Google", "Apple", "Microsoft", "GitHub", "Facebook"] as const;
export const OTHER_PROVIDER = "Other";

/** The form's choice: a password, which writes no `method`, or one of the methods the Vault keeps. */
export type SignInChoice = "password" | SignInMethod;

export type MethodChoice = { id: SignInChoice; label: string; line: string; icon: Glyph };

const PASSWORD: MethodChoice = {
  id: "password",
  get label() {
    return t`Password`;
  },
  get line() {
    return t`Type it once. Your Vault keeps it.`;
  },
  icon: { ios: "key.fill", android: "key", web: "key" },
};
const SOCIAL: MethodChoice = {
  id: "social",
  get label() {
    return t`Social`;
  },
  get line() {
    return t`You press “Continue with…” on the site.`;
  },
  icon: { ios: "person.crop.circle.fill", android: "account_circle", web: "account_circle" },
};
const EMAIL: MethodChoice = {
  id: "email",
  get label() {
    return t`Email code`;
  },
  get line() {
    return t`The site emails you a code or a sign-in link.`;
  },
  icon: { ios: "envelope.fill", android: "mail", web: "mail" },
};
const PASSKEY: MethodChoice = {
  id: "passkey",
  get label() {
    return t`Passkey`;
  },
  get line() {
    return t`Face ID or your device’s lock approves it.`;
  },
  icon: { ios: "person.badge.key.fill", android: "passkey", web: "passkey" },
};

/** What Add offers: a password, a social sign-in or an emailed code. */
export const METHODS: readonly MethodChoice[] = [PASSWORD, SOCIAL, EMAIL];

/** The choices for the form: the three, and Passkey only for an edit of a login that already says it signs in with one (it is still a method the Vault keeps). */
export function offeredMethods(held: SignInMethod | undefined): readonly MethodChoice[] {
  return held === "passkey" ? [...METHODS, PASSKEY] : METHODS;
}

/** What Sylo does for a login that has no password, said under the choice (plain words; the Vault holds nothing more than the choice). */
export const SAYS: Record<SignInMethod, string> = {
  get social() {
    return t`Sylo opens the site and presses the button for the account you pick. You never type a password.`;
  },
  get email() {
    return t`Sylo asks the site to email a code, finds it in the inbox you connected and types it in.`;
  },
  get passkey() {
    return t`A passkey stays on your devices. Sylo asks you to approve it, or uses another way if the site has one.`;
  },
};

export const AUTH_ICON: Glyph = { ios: "lock.shield.fill", android: "shield_lock", web: "shield_lock" };
