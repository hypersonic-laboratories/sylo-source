// The line in a sign-in card's tray, the one place the card says whether this phone has a login to use: never "no saved login" for a Vault it could not read.
import { t } from "@lingui/core/macro";
import { noCodeWords } from "./sign-in-receipts.ts";
import type { SignInSource } from "./signin-source.ts";

/**
 * An answer with a saved login or code is on its way, but this phone lists none now: the Vault could not be opened (a relaunch with no connection cannot
 * renew the session that opens it). The card keeps to what was chosen.
 */
export function isChosenUnseen(source: Pick<SignInSource, "phase" | "pressed">, shown: number): boolean {
  return source.phase === "busy" && shown === 0 && (source.pressed === "saved" || source.pressed === "seed");
}

/**
 * The tray's words when it has no login to show: what was chosen, else why none is offered (`why`, already in the phone's words for a Vault it could not open,
 * a check it lacks or a request it refused), else that there is none: said only when the Vault was read and holds none for the site.
 */
export function trayLine(input: {
  readonly isCode: boolean;
  /** A step that asks for the email or username alone. */
  readonly isUsername?: boolean;
  readonly site: string;
  readonly chosenUnseen: boolean;
  readonly why: string | undefined;
}): string {
  const { isCode, isUsername, site, chosenUnseen, why } = input;
  if (chosenUnseen) {
    return isCode ? t`Using the saved code you chose.` : t`Using the saved login you chose.`;
  }
  return why ?? (isCode ? noCodeWords(site) : isUsername ? t`No login saved for ${site} has an email or username.` : t`No saved login for ${site}.`);
}

/**
 * The card's form, from what the request asks: a code is one field; a step that asks for the email or username alone (`username`) is that one field and
 * "Continue", with no password; a password field is the password, with the email or username before it where the page asks one too.
 */
export function formFields(source: Pick<SignInSource, "field" | "username">): {
  readonly account: boolean;
  readonly password: boolean;
  readonly submit: string;
} {
  if (source.field === "code") {
    return { account: false, password: true, submit: t`Sign in` };
  }
  if (source.field === "username") {
    return { account: true, password: false, submit: "Continue" };
  }
  return { account: source.username, password: true, submit: t`Sign in` };
}
