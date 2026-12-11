// What the signed-in account is known by, read from the backend for Settings' Account page: the address they sign in with and when a phone number was
// verified. The number itself is never kept anywhere, so it is not here. Nothing read is stored on the device.
import type { SessionTokenSource } from "./session-tokens.ts";
import type { AccountFacts, SignInClient } from "./sign-in-client.ts";

export type { AccountFacts };

/** Reads the account's facts; undefined when the backend can't say right now (no network, no live session). */
export type AccountRead = () => Promise<AccountFacts | undefined>;

export function accountReader(sessions: SessionTokenSource | undefined, client: SignInClient | undefined): AccountRead | undefined {
  if (sessions === undefined || client === undefined) {
    return undefined;
  }
  return async () => {
    try {
      const answer = await client.account(await sessions.backendToken());
      return answer.ok ? answer.value : undefined;
    } catch {
      return undefined;
    }
  };
}
