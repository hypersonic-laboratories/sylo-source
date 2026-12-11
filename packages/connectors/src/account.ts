// How a provider's definition reads the account a code exchange connected (connectors spec, rule 4), for providers that share a way of saying it.
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { Account, ApiCall, ExchangeAnswer } from "./definition.ts";

const CONTROL = /\p{Cc}/u;

/**
 * An OpenID Connect provider's account: the `sub` and `email` claims of the ID token in the exchange's answer. It came straight from the token
 * endpoint over TLS, so its signature needn't be checked (OpenID Connect Core, section 3.1.3.7).
 */
export function idTokenAccount(answer: ExchangeAnswer): Account | undefined {
  return idTokenClaims(answer, "sub");
}

/**
 * An OpenID Connect provider's account named by its `email` claim alone, for a connector whose connections through Composio are named by
 * the address, so one connected again with our own client replaces the one through Composio (connectors spec, rule 20).
 */
export function idTokenEmailAccount(answer: ExchangeAnswer): Account | undefined {
  return idTokenClaims(answer, "email");
}

function idTokenClaims(answer: ExchangeAnswer, subjectClaim: "sub" | "email"): Account | undefined {
  const token = answer.id_token;
  const payload = typeof token === "string" ? token.split(".")[1] : undefined;
  const bytes = payload === undefined ? undefined : decodeBase64url(payload);
  if (bytes === undefined) {
    return undefined;
  }
  let claims: unknown;
  try {
    claims = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return undefined;
  }
  const subject = typeof claims === "object" && claims !== null ? Reflect.get(claims, subjectClaim) : undefined;
  const label = typeof claims === "object" && claims !== null ? Reflect.get(claims, "email") : undefined;
  // An address the provider says it hasn't verified names nobody: an account named by it could be taken for another person's.
  const unverified = typeof claims === "object" && claims !== null && Reflect.get(claims, "email_verified") === false;
  if (unverified || !isText(subject, 255) || !isText(label, 320)) {
    return undefined;
  }
  return { subject: subjectClaim === "email" ? subject.toLowerCase() : subject, label };
}

/**
 * Microsoft Graph's account: its `/me` names the account by `id`, stable, and by `userPrincipalName`, the sign-in address, which a personal
 * account always has where `mail` may be empty. One call with the new token, to an `api` origin (connectors spec, rule 4).
 */
export async function graphMeAccount(api: ApiCall): Promise<Account | undefined> {
  const answer = await api({ method: "GET", url: "https://graph.microsoft.com/v1.0/me" });
  if (answer.status !== 200) {
    return undefined;
  }
  let me: unknown;
  try {
    me = JSON.parse(answer.text);
  } catch {
    return undefined;
  }
  const subject = typeof me === "object" && me !== null ? Reflect.get(me, "id") : undefined;
  const label = typeof me === "object" && me !== null ? Reflect.get(me, "userPrincipalName") : undefined;
  return isText(subject, 255) && isText(label, 320) ? { subject, label } : undefined;
}

/** Text a record keeps (rule 9): 1 to `max` code points, well formed, no control character. */
function isText(value: unknown, max: number): value is string {
  if (typeof value !== "string" || !value.isWellFormed() || CONTROL.test(value)) {
    return false;
  }
  const length = [...value].length;
  return length >= 1 && length <= max;
}
