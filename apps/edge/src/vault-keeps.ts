// Whether `sylo vault login-add --site X` has nothing to add (lab): your Sylo already made a login for X's registrable domain that no device has put yet, so the task that made the
// account keeps its login itself. Decided from what is kept, never from the person's words. The default mode makes no logins and has none.

import type { VaultRequests } from "@sylo/cli/context";
import { registrableDomain } from "@sylo/protocol/box/registrable-domain";

/** The `keeps` of a turn's `vault`: absent where the mode makes no logins. */
export function vaultKeeps(host: {
  /** Whether the mode keeps pod copies and makes logins (`offersPodLogins`). */
  readonly on: () => boolean;
  /** Whether a made login is kept for the registrable domain. */
  readonly made: (domain: string) => boolean;
}): Pick<VaultRequests, "keeps"> {
  if (!host.on()) {
    return {};
  }
  return {
    keeps: (site) => {
      const domain = registrableDomain(site.replace(/^www\./u, ""));
      return domain !== undefined && host.made(domain);
    },
  };
}
