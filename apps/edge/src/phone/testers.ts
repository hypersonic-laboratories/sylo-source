// Calls for the testers alone: where the edge's `CALLS` is `testers`, only the accounts the Worker secret `CALL_TEST_ACCOUNTS` lists (on a local or
// staging Worker) get a line; everyone else's calls are coming soon. Kept out of ./config.ts, which `pnpm call:provision` also compiles in Node without the edge's account lists.

import { readAdminAccounts } from "../sparks.ts";
import { callsOn, type PhoneEnv } from "./config.ts";

/**
 * Whether this account may place calls here: everyone's where `CALLS` is `on`; where it is `testers`, only an account `CALL_TEST_ACCOUNTS` lists, on a
 * local or staging Worker (production and an unknown deployment have no testers). Nobody's where calls are off. `account` is the account id as the
 * object derives it from its name (base64url, or a dev user's id locally); undefined (an object that can't tell) is nobody's.
 */
export function callsForAccount(env: PhoneEnv, account: string | undefined): boolean {
  if (env.CALLS === "on") {
    return true;
  }
  if (env.CALLS !== "testers" || account === undefined || (env.SYLO_ENV !== "local" && env.SYLO_ENV !== "staging")) {
    return false;
  }
  return readAdminAccounts({ ADMIN_ACCOUNTS: env.CALL_TEST_ACCOUNTS ?? "", SYLO_ENV: env.SYLO_ENV }).has(account);
}

/** Whether calls are coming soon for this account: the edge has calls, but not for it (`CALLS` is `testers` and it isn't listed). */
export function callsComingFor(env: PhoneEnv, account: string | undefined): boolean {
  return callsOn(env) && !callsForAccount(env, account);
}
