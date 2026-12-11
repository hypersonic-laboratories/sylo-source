// Which computer this Chrome is on, told to the Sylo web app that asks (the page's `chrome.runtime.sendMessage`). The answer is the id the Sylo app keeps for
// the linked account (client protocol, rule 825) and the Mac's name, both read through the native host as the link reads them; nothing else, and no token.

import { isAppOrigin } from "./app-origins.ts";
import { ACCOUNT_KEY, type LinkStore, readStoredLink } from "./link.ts";
import { type AskHost, computerOf, machineOf } from "./machine.ts";
import type { OwnAddress } from "./pair-build.ts";

/** The whole answer is waited for this long: the two native asks run together, each within its own wait. */
export const WHERE_WAIT_MS = 3500;

export interface WhereInput {
  readonly origins: readonly string[];
  readonly store: Pick<LinkStore, "get">;
  /** This build's own edges and their backends (`ownAddresses`): the account is said only while a link of this build is kept. */
  readonly own: () => Promise<readonly OwnAddress[]>;
  readonly ask: AskHost;
  readonly wait?: number;
}

/** The one request taken: exactly `{ v: 1, type: "where" }`. */
export function isWhere(message: unknown): boolean {
  if (typeof message !== "object" || message === null || Array.isArray(message)) {
    return false;
  }
  const { v, type } = message as Record<string, unknown>;
  return Object.keys(message).length === 2 && v === 1 && type === "where";
}

/** `{ v: 1 }` with `machine` and `computer` as far as they are known; undefined when the sender or the request is not one this answers. Never throws. */
export async function answerWhere(
  message: unknown,
  origin: string | undefined,
  input: WhereInput,
): Promise<{ v: 1; machine?: string; computer?: string } | undefined> {
  if (!isAppOrigin(origin, input.origins) || !isWhere(message)) {
    return undefined;
  }
  const wait = input.wait ?? 3000;
  try {
    // Another build's pairing (an update in place, not yet forgotten) is no pairing of this one: its account is not this build's to name.
    const linked = (await readStoredLink(input.store, await input.own())) !== undefined;
    const account = linked ? (await input.store.get([ACCOUNT_KEY]))[ACCOUNT_KEY] : undefined;
    if (typeof account !== "string") {
      return { v: 1 };
    }
    const [machine, computer] = await Promise.all([machineOf(account, input.ask, wait), computerOf(input.ask, wait)]);
    return { v: 1, ...(machine === undefined ? {} : { machine }), ...(machine === undefined || computer === undefined ? {} : { computer }) };
  } catch {
    return { v: 1 };
  }
}
