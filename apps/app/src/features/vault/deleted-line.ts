import { t } from "@lingui/core/macro";
import type { VaultEntry } from "./types";

/**
 * "Deleted your torontohydro.com login" · "Deleted Visa ···· 4242". When another login of the same site is held (two accounts on one site), it
 * names the account so the person sees which one went: "Deleted your github.com login (y···@outlook.com)". `held` is the list before the delete.
 */
export function deletedLine(e: VaultEntry, held: readonly VaultEntry[]): string {
  if (e.kind !== "login") {
    const { brand, last4 } = e;
    return t`Deleted ${brand} ···· ${last4}`;
  }
  const twin = held.some((other) => other.kind === "login" && other.id !== e.id && other.site.domain === e.site.domain);
  const domain = e.site.domain;
  const account = e.account;
  return twin && account ? t`Deleted your ${domain} login (${account})` : t`Deleted your ${domain} login`;
}
