// Tokens are base64url, at least 32 characters (a random 24 bytes), so a guessable one is refused with the rest of the secret.
const TOKEN = /^[A-Za-z0-9_-]{32,256}$/;
// The client protocol's id: what the person's Durable Object is named from.
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_SECRET_LENGTH = 65536;
const MAX_TOKENS = 256;

/**
 * Reads the `DEV_TOKENS` secret: a JSON object from token to user id. Anything else refuses the whole secret, so a typo can't half-work.
 * Several tokens may name one user (one per device).
 */
export function parseDevTokens(secret: string | undefined): ReadonlyMap<string, string> | undefined {
  if (secret === undefined || secret.length > MAX_SECRET_LENGTH) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(secret);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const entries = Object.entries(parsed);
  if (entries.length === 0 || entries.length > MAX_TOKENS) {
    return undefined;
  }
  const tokens = new Map<string, string>();
  for (const [token, userId] of entries) {
    if (!TOKEN.test(token) || typeof userId !== "string" || !USER_ID.test(userId)) {
      return undefined;
    }
    tokens.set(token, userId);
  }
  return tokens;
}

async function digest(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

/**
 * The user a presented token belongs to. Every configured token is compared, by digest and in constant time, with no early exit, so the
 * time taken says nothing about which token came close.
 */
export async function userForDevToken(tokens: ReadonlyMap<string, string>, presented: string): Promise<string | undefined> {
  const presentedDigest = await digest(presented);
  let match: string | undefined;
  for (const [token, userId] of tokens) {
    if (crypto.subtle.timingSafeEqual(presentedDigest, await digest(token))) {
      match = userId;
    }
  }
  return match;
}
