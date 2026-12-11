// Every live view streams through Cloudflare's TURN relay: the box's side, since a container takes no inbound UDP, and each viewer's, which
// gathers relay candidates only. Each credential is minted from the TURN key, which only this Worker holds: one for the box while views are
// open, and one for each viewer, each revoked once it isn't used (the browser-box spec, rule 48, and the client protocol, rule 339).

/** The TURN key's two Worker secrets: its id and its API token. Without both, no view can be offered. */
export interface RelayEnv {
  readonly TURN_KEY_ID?: string;
  readonly TURN_KEY_API_TOKEN?: string;
}

/** One TURN credential: the relay's addresses for whoever holds it, and the username that revokes it. */
export interface RelayCredential {
  readonly urls: readonly string[];
  readonly username: string;
  readonly credential: string;
}

/**
 * Whom a credential is for: the box, which is given the relay over UDP on 3478, which neko uses as it is wherever the box's network passes it,
 * and over TLS on 443, which a container's network passes when nothing else does (its broker bridges neko to it; `relay_set`'s answer says
 * which of the two reach the relay); or one viewer.
 */
export type RelayHolder = "box" | "viewer";

export type RelayFetch = (url: string, init: RequestInit) => Promise<Response>;

const TURN_API = "https://rtc.live.cloudflare.com/v1/turn/keys";
/**
 * The box's credential: set by a view or a person's press-in warm, used for new views for six hours and for a view's two hours after that, so
 * eight hours is its hard bound (the browser-box spec, rule 48), well inside the 48 hours one may last.
 */
export const BOX_RELAY_TTL_S = 8 * 60 * 60;
/** A viewer's lasts its view at most (the client protocol, rule 339). */
export const VIEWER_RELAY_TTL_S = 2 * 60 * 60;
/** The box's relay addresses: UDP first, as neko's ICE agent takes it directly, then TLS on 443, which the broker bridges (rule 48). */
const RELAY_HOST = "turn.cloudflare.com";
const BOX_URLS: readonly string[] = Object.freeze([`turn:${RELAY_HOST}:3478?transport=udp`, `turns:${RELAY_HOST}:443?transport=tcp`]);
/** The most addresses one relay server in an offer names (rule 339). */
const MAX_VIEWER_URLS = 4;
const KEY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const USERNAME = /^[A-Za-z0-9_-]{1,256}$/;
const SECRET_TEXT = /^[\x21-\x7e]{1,256}$/;
const TURN_URL = /^turns?:[A-Za-z0-9.-]{1,253}(?::[1-9][0-9]{0,4})?(?:\?transport=(?:udp|tcp))?$/;

/**
 * Locally, a box in Docker streams straight to the developer's machine, so a Worker with no TURN key gives its views this instead: no relay is
 * behind it, and a client that gathers relay candidates only, as the person's apps do, gets no stream from it.
 */
export const LOCAL_RELAY: RelayCredential = Object.freeze({ urls: Object.freeze(["turn:127.0.0.1:3478"]), username: "local", credential: "local" });

function keyOf(env: RelayEnv): { readonly id: string; readonly token: string } | undefined {
  const id = env.TURN_KEY_ID ?? "";
  const token = env.TURN_KEY_API_TOKEN ?? "";
  return KEY_ID.test(id) && token !== "" ? { id, token } : undefined;
}

/** Whether this Worker holds a TURN key it can mint with. */
export function hasRelayKey(env: RelayEnv): boolean {
  return keyOf(env) !== undefined;
}

/** A new credential for `holder`, or undefined without the key. Rejects when the key's API refuses or answers no TURN address. */
export async function mintRelay(env: RelayEnv, holder: RelayHolder, send: RelayFetch): Promise<RelayCredential | undefined> {
  const key = keyOf(env);
  if (key === undefined) {
    return undefined;
  }
  const response = await send(`${TURN_API}/${key.id}/credentials/generate-ice-servers`, {
    method: "POST",
    headers: { authorization: `Bearer ${key.token}`, "content-type": "application/json" },
    body: JSON.stringify({ ttl: holder === "box" ? BOX_RELAY_TTL_S : VIEWER_RELAY_TTL_S }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`the TURN key answered ${response.status}`);
  }
  const turn = readTurn(await response.json());
  if (turn === undefined) {
    throw new Error("the TURN key answered no credential");
  }
  const urls = holder === "box" ? [...BOX_URLS] : viewerUrls(turn.urls);
  if (urls.length === 0) {
    throw new Error("the TURN key answered no TURN address");
  }
  return { urls, username: turn.username, credential: turn.credential };
}

/** The entry of `iceServers` that carries a credential, with its addresses. */
function readTurn(body: unknown): { readonly username: string; readonly credential: string; readonly urls: readonly string[] } | undefined {
  const servers = (body as { iceServers?: unknown } | null)?.iceServers;
  const list: unknown[] = Array.isArray(servers) ? servers : [servers];
  for (const server of list) {
    const { username, credential, urls } = (server ?? {}) as { username?: unknown; credential?: unknown; urls?: unknown };
    if (typeof username === "string" && USERNAME.test(username) && typeof credential === "string" && SECRET_TEXT.test(credential)) {
      const listed: unknown[] = Array.isArray(urls) ? urls : [urls];
      return { username, credential, urls: listed.filter((url): url is string => typeof url === "string") };
    }
  }
  return undefined;
}

// TURN addresses alone, at most four: the first over UDP, over TLS on 443, which most networks pass, and over TCP, then the rest as given.
function viewerUrls(urls: readonly string[]): string[] {
  const turn = [...new Set(urls.filter((url) => url.length <= 254 && TURN_URL.test(url)))];
  const kinds = [/^turn:.*\?transport=udp$/, /^turns:[^?]*:443(?:\?|$)/, /^turn:.*\?transport=tcp$/];
  const first = kinds.flatMap((kind) => turn.find((url) => kind.test(url)) ?? []);
  return [...new Set([...first, ...turn])].slice(0, MAX_VIEWER_URLS);
}

/** Revokes a credential, so it opens the relay to no one from then on. */
export async function revokeRelay(env: RelayEnv, username: string, send: RelayFetch): Promise<void> {
  const key = keyOf(env);
  if (key === undefined || !USERNAME.test(username)) {
    return;
  }
  const response = await send(`${TURN_API}/${key.id}/credentials/${username}/revoke`, {
    method: "POST",
    headers: { authorization: `Bearer ${key.token}` },
  });
  await response.body?.cancel();
  if (!response.ok) {
    throw new Error(`the TURN key answered ${response.status}`);
  }
}
