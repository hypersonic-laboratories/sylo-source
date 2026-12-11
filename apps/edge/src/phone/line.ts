// The line as the rest of the edge gets it: a Telnyx client and what placing a call needs, or nothing at all. Nothing is what `sylo call
// start` answers `unavailable` from: with `CALLS` unset, or any of the line's secrets missing or malformed, no line exists to dial with.

import { type PhoneEnv, type PhoneLineConfig, readPhoneConfig } from "./config.ts";
import { type TelnyxFetch, TelnyxLine } from "./telnyx.ts";
import { callsForAccount } from "./testers.ts";

export interface PhoneLine {
  readonly line: TelnyxLine;
  readonly config: PhoneLineConfig;
}

/** The line, or undefined when calls are off here. `send` is the Worker's fetch, or a fake line's in tests. */
export function phoneLine(env: PhoneEnv, send: TelnyxFetch = (url, init) => fetch(url, init)): PhoneLine | undefined {
  const read = readPhoneConfig(env);
  if (!read.ok) {
    return undefined;
  }
  const { apiKey, connectionId, assistantId, edgeOrigin, tokenKey, numbers, voices, testLines, allowedLines } = read.config;
  return {
    line: new TelnyxLine(apiKey, send),
    config: { apiKey, connectionId, assistantId, edgeOrigin, tokenKey, numbers, voices, testLines, allowedLines },
  };
}

/** The line for one account: none where calls are coming soon for it (`CALLS` is `testers` and it isn't listed), else `phoneLine`'s. */
export function phoneLineFor(env: PhoneEnv, account: string | undefined, send?: TelnyxFetch): PhoneLine | undefined {
  return callsForAccount(env, account) ? phoneLine(env, send) : undefined;
}

/**
 * A client for the provider wherever its key is set, calls on or not: what was made there for a person (their voice's clone) is deleted with
 * their account even after calls were turned off.
 */
export function telnyxClient(env: PhoneEnv, send: TelnyxFetch = (url, init) => fetch(url, init)): TelnyxLine | undefined {
  const key = env.TELNYX_API_KEY ?? "";
  return key.length >= 16 && /^[\x21-\x7e]+$/u.test(key) ? new TelnyxLine(key, send) : undefined;
}
