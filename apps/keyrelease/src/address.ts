// A person's key-release object is named by their account and slot, `<account>.main`, written one to one (crypto objects spec, rule 99; key
// release spec, rule 25). The object derives its account from its own name, and checks the name is its own.
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";

const ADDRESS = /^([A-Za-z0-9_-]{43})\.main$/;

/** The name of the per-person object of `account`, slot `main`. */
export function addressOf(account: Uint8Array): string {
  return `${encodeBase64url(account)}.main`;
}

/** The account an object's name gives, or undefined for a name no per-person object has: another slot's among them. */
export function accountOf(name: string): Uint8Array | undefined {
  const [, text] = name.match(ADDRESS) ?? [];
  const account = text === undefined ? undefined : decodeBase64url(text);
  return account?.length === 32 && encodeBase64url(account) === text ? account : undefined;
}
