// What names a Sylo's Durable Object: an account's Sylo by its account id and slot, `<account>.main` (backend API spec, rule 17; crypto objects
// spec, rule 99), and, where dev tokens are taken, a dev user's by their id. The object derives its account from its own name, never from a
// request or the model.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

export type SyloName = { readonly kind: "account"; readonly account: Uint8Array; readonly slot: "main" } | { readonly kind: "dev"; readonly user: string };

const ACCOUNT_NAME = /^([A-Za-z0-9_-]{43})\.([a-z][a-z0-9-]{0,31})$/;
const DEV_USER = /^[A-Za-z0-9_-]{1,64}$/;

const ACCOUNT_ID = /^[A-Za-z0-9_-]{43}$/;

/** Whether `text` is an account's id as an object's name carries it: 43 base64url characters that read as the account's 32 bytes. */
export function isAccountId(text: string): boolean {
  return ACCOUNT_ID.test(text) && decodeBase64url(text)?.length === 32;
}

/** What `name` names, or undefined for a name no Sylo has: an account in another slot than `main` among them. */
export function parseSyloName(name: string): SyloName | undefined {
  const [, accountText, slot] = name.match(ACCOUNT_NAME) ?? [];
  if (accountText !== undefined) {
    const account = decodeBase64url(accountText);
    return account?.length === 32 && slot === "main" ? { kind: "account", account, slot } : undefined;
  }
  return DEV_USER.test(name) ? { kind: "dev", user: name } : undefined;
}

/**
 * The account a Sylo name carries as the deployment's account lists take it: an account's id in base64url, a dev user's id as it is; undefined for a
 * name that reads as neither. The same reading as the object's own (`Sylo.#traceAccount`).
 */
export function accountOfSyloName(name: string): string | undefined {
  const parsed = parseSyloName(name);
  if (parsed === undefined) {
    return undefined;
  }
  return parsed.kind === "account" ? encodeBase64url(parsed.account) : parsed.user;
}
