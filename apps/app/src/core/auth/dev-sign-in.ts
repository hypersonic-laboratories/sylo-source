// A dev user's sign-in on the owner's personal dev build (docs/ops/dev-environment.md, "Signing a phone in as a test account"): a ticket the maintainer's Mac
// signed with the test user's key, opened on the phone as a link and redeemed by the phone itself at its own backend's `/auth/dev`. The backend is the check
// (it takes `/auth/dev` only where DEV_SIGN_IN_KEYS is set, never in production, within 60 seconds, once per nonce); this is the app's: no other build takes a ticket.
import { devSignInBodySchema } from "@sylo/protocol/api/auth";
import type { SignedIn, SignInClient, SignInResult } from "./sign-in-client.ts";

/**
 * Whether a build takes a dev sign-in ticket: only a build given `EXPO_PUBLIC_SYLO_DEV_SIGNIN=1` (set by `pnpm android:build --env dev`, or by hand on a
 * lane's Metro), for local or staging's environment. Production and every build with no flag are refused here, before a ticket is read.
 */
export function devSignInOffered(input: { readonly env: string | undefined; readonly flag: string | undefined }): boolean {
  return input.flag === "1" && (input.env === "staging" || input.env === "local");
}

/** The ticket's four signed fields, from a link's query (the router may add its own); undefined when one is missing or malformed. */
export function readTicket(
  query: Readonly<Record<string, string | readonly string[] | undefined>>,
): { name: string; at: number; nonce: string; sig: string } | undefined {
  const { n, at, nonce, sig } = query;
  if (typeof n !== "string" || typeof at !== "string" || typeof nonce !== "string" || typeof sig !== "string" || !/^[0-9]{1,16}$/.test(at)) {
    return undefined;
  }
  const parsed = devSignInBodySchema.safeParse({ name: n, at: Number(at), nonce, sig });
  return parsed.success ? { name: parsed.data.name, at: parsed.data.at, nonce: parsed.data.nonce, sig: parsed.data.sig } : undefined;
}

/** Redeems a ticket at this build's backend: the session the backend makes for this phone. Refuses without asking when the build does not take tickets. */
export function redeemTicket(
  offered: boolean,
  client: Pick<SignInClient, "devSignIn">,
  query: Readonly<Record<string, string | readonly string[] | undefined>>,
): Promise<SignInResult<SignedIn>> {
  const ticket = offered ? readTicket(query) : undefined;
  return ticket === undefined ? Promise.resolve({ ok: false, problem: "invalid_request" }) : client.devSignIn(ticket);
}
