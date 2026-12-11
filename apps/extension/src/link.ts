// What links the extension to the person's Sylo, kept in the extension's own storage: written when a pairing ends (pair-store.ts), or, in a
// development build, by a link file beside the extension. A paired extension proves a grant on every connection; a development link names a
// host and its secret instead.
import type { OwnAddress } from "./pair-build.ts";
import { edgeAllowed, edgeOfBuild } from "./policy.ts";

export interface Link {
  /** The edge's WebSocket address, from the build. */
  readonly edge: string;
  /** The edge token that routes the connection: short-lived, renewed from `session` when there is one. */
  readonly token: string;
  /** The host's id at the edge: the grant's id once paired. */
  readonly hostId: string;
  /** A development link's trust-on-first-use secret; a paired extension has none. */
  readonly secret?: string;
  /** The grant, the hands intent's bytes, base64url: sent with a proof on every connection. */
  readonly grant?: string;
  /** The name the person gave this computer. */
  readonly label?: string;
  /** When the grant ends, by the approving device's clock, in milliseconds: the extension refuses to run past it by its own. It is the only end a link has. */
  readonly exp?: number;
  /** The companion session's secret, base64url of 32 bytes: renews the edge token and signs the session out. Bearer-only. */
  readonly session?: string;
  /** The account the pairing joined, as the backend names it: the popup shows a short tag of it, so a pairing to another Sylo is seen. */
  readonly user?: string;
  /** The backend's origin, where `session` renews. */
  readonly api?: string;
  /** When `token` stops working, in milliseconds. */
  readonly tokenExpires?: number;
}

export const LINK_KEY = "link";
/**
 * The refusals in a row the edge gave this link without saying its grant ended: `{ count, since }`, how many and when the first came (an earlier version
 * kept the count alone); gone once the edge admits it. Part of the link: taken away with it.
 */
export const REFUSED_KEY = "link.refused";
/**
 * A Disconnect the person pressed and the edge was not yet told of: `{ at, id }`, the time and the pairing it cut (`linkIdentity`). The link is cut from then
 * on; unless the person undoes it, `UNDO_MS` later the extension tells the edge it is leaving and deletes what it kept. It stays until the edge has been
 * told, so a browser closed in between still tells it at the next start. Taken away with the link.
 */
export const HELD_KEY = "link.held";
/** How long a Disconnect can be undone. */
export const UNDO_MS = 10_000;
/** Taps on Undo this soon after the Disconnect are ignored: a double tap on the button that Undo takes the place of must not undo it. */
export const UNDO_GUARD_MS = 300;
/** How long after the press a leave that can't reach the edge is tried again; then the link is deleted anyway, and the grant stays at the edge until it ends. */
export const LEAVE_GIVE_UP_MS = 24 * 3_600_000;
/**
 * Why the last link ended and when: `{ reason, at }`, content-free. It stays after the link goes, so a Chrome that was forgotten says why it was, in the
 * popup and to whoever looks at the extension's storage; a new link does not need it removed, as it is only read while none is kept.
 */
export const ENDED_KEY = "link.ended";
/** The account's signed head the extension pinned at pairing (base64url), and the account's id. */
export const HEAD_KEY = "pairing.head";
export const ACCOUNT_KEY = "pairing.account";
/** The newest head of the account the extension verified after the pairing (base64url): where the pairing's head is a floor, this is the higher one. */
export const NEWEST_KEY = "pairing.newest";
/** Keys an earlier version kept and this one does not: the sites a person allowed, and when a link was first seen. Taken away with the link, so they never stay behind. */
const LEGACY_KEYS = ["sites", "linkSeen"];

/** The storage this extension keeps its link in. */
export interface LinkStore {
  get(keys: string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
}

export function chromeStore(): LinkStore {
  return chrome.storage.local as unknown as LinkStore;
}

/**
 * The kept link, or undefined when none is kept, what is there isn't one, or its edge is not one of this build's own (`own`, from `ownAddresses`):
 * every path that connects, renews, proves or signs out reads the link here. A link another build made is never used: the update in place that
 * brought this build kept it in storage, and the runner forgets it (`LinkRunner.settle`). The backend is the build's own for that edge, whatever
 * the stored link names, so no stored value chooses where the session secret goes.
 */
export async function readStoredLink(store: Pick<LinkStore, "get">, own: readonly OwnAddress[]): Promise<Link | undefined> {
  const stored = (await store.get([LINK_KEY]))[LINK_KEY];
  return typeof stored === "object" && stored !== null && isLink(stored) ? ownLink(stored, own) : undefined;
}

/**
 * `link` with the backend of the first of this build's own addresses whose edge it names, or undefined when it names none of them. The build's own
 * address comes first (`ownAddresses`), so a link file naming the build's edge with another backend still renews at the build's.
 */
export function ownLink(link: Link, own: readonly OwnAddress[]): Link | undefined {
  const mine = own.find((each) => edgeOfBuild(link.edge, [each.edge]));
  if (mine === undefined) {
    return undefined;
  }
  const { api: _named, ...rest } = link;
  return mine.api === undefined ? rest : { ...rest, api: mine.api };
}

/** A link names a host and where to reach the edge, and the edge's address is one the bearer may be sent to: wss, or ws to this computer. */
export function isLink(value: unknown): value is Link {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const link = value as Record<string, unknown>;
  // An end is required: a link that names none is refused (the extension holds to the grant's end by its own clock).
  return (
    ["edge", "token", "hostId"].every((name) => typeof link[name] === "string" && link[name] !== "") &&
    edgeAllowed(String(link.edge)) &&
    typeof link.exp === "number" &&
    Number.isFinite(link.exp)
  );
}

/** Everything the pairing kept: the link, the pinned head, the account, and what an earlier version kept beside them. */
export async function forgetLink(store: LinkStore): Promise<void> {
  await store.remove([LINK_KEY, REFUSED_KEY, HELD_KEY, HEAD_KEY, ACCOUNT_KEY, NEWEST_KEY, ...LEGACY_KEYS]);
}
