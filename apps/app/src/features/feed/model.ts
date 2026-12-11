/**
 * The pure part of the Feed: what a held feed (client protocol rules 326 to 336) is to the screen, its phase and its rows, and the words for
 * what became of an update. No React, no session: the tests hold it to the words.
 */

import { plural, t } from "@lingui/core/macro";
import { type FeedWirePost, takesThumb } from "@sylo/protocol/client/feed";
import type { FeedOpResult, FeedStatus, FeedView } from "@sylo/protocol/client/feed-held";
import { validateUiBlock } from "@sylo/protocol/client/ui";

import { topicIconKey } from "../../ui/topic-icons";
import { siteOf } from "./host";
import type { FeedCardRow, FeedChip, FeedPhase, FeedPicture, FeedRow } from "./shape";
import { JUST_UPDATED, OUT_OF_SPARKS, TOO_MANY_PULLS } from "./words";

/**
 * Why the feed is not current and won't come right on its own as a connection's blip does. `refused`: your Sylo's list rate limit (`busy`); it
 * is recoverable (a pull, Try again, coming back or a reconnect asks again), so the posts stay with a line and Customize stays. The others are
 * this device not being able to use the feed: `ended` its login is over (revoked, removed, signed out, another address), `setup` this phone
 * isn't set up yet (a screen lock, secure hardware, keys, one more sign-in) and says what to do, `outdated` the app is older than the protocol.
 * `offline`, `locked` and the rest are blips and have no block.
 */
export type FeedBlock = "refused" | "ended" | "setup" | "outdated";

/** What the connection says of itself, as far as the feed cares; `setup` is the words for a phone that is not set up yet. */
export type LinkEnd = { readonly ended: boolean; readonly outdated: boolean; readonly setup?: string };

/** The block the feed is in, or undefined. A login that is over, a phone not set up or an old app wins over a refused list. */
export function blockOf(status: FeedStatus, link: LinkEnd): FeedBlock | undefined {
  if (link.ended) return "ended";
  if (link.setup !== undefined) return "setup";
  if (link.outdated) return "outdated";
  return status === "busy" ? "refused" : undefined;
}

/** Whether this device cannot use the feed (as against a list refused for now): Customize and the pull have nothing to ask. */
export const deviceBlocked = (block: FeedBlock | undefined): boolean => block !== undefined && block !== "refused";

const standingNotes = (): Record<Exclude<FeedBlock, "setup">, string> => ({
  refused: t`Couldn't refresh your feed right now. These are your latest posts.`,
  ended: t`This device isn't connected to your Sylo, so your feed isn't updating.`,
  outdated: t`Update Sylo to keep your feed current.`,
});

/** The one calm line over posts that are held while the feed cannot be brought up to date, or null (nothing held, or nothing wrong). */
export function standingNote(block: FeedBlock | undefined, held: boolean, setup?: string): string | null {
  if (!held || block === undefined) return null;
  return block === "setup" ? (setup ?? standingNotes().ended) : standingNotes()[block];
}

/** How long a connection that is being made (a cold open, a return, a slow network) is given before "You're offline" or "waiting" is said. */
export const CONNECT_GRACE_MS = 8_000;

/**
 * Whether the connection is still being made, for the page that has nothing held: it is not an offline page until the device is offline
 * (the browser says so) or the grace has run out with no connection. `waited` is how long the list has been unreadable.
 */
export function stillConnecting(deviceOnline: boolean | undefined, waited: number): boolean {
  return deviceOnline !== false && waited < CONNECT_GRACE_MS;
}

/**
 * The phase the screen shows for a held feed. A list on its way with nothing held is still loading, not empty.
 *
 * The posts the person already has never leave the screen for a connection's sake: while the connection drops and comes back (the app in the
 * background, a network blip, the edge's idle close), the list is `offline`, then `locked` until your Sylo's first word on the new connection,
 * then `stale`, and through all of it the last edition stays as it was (the screen only says "You're offline" or "Your feed is waiting" when
 * there is nothing at all to show). `unavailable` is the one state that wins: your Sylo has no feed on this connection, and the held posts go
 * with that (feed-held.ts `welcomed`).
 *
 * With nothing held, `offline` and `locked` are only said once the connection has really had its chance (`connecting` false, see
 * `stillConnecting`); until then the page is the loading skeleton, as for any first load.
 *
 * A permanent failure (`block`) is not a connection's blip, so the held posts do not pass for current: they stay, with the one line
 * (`standingNote`) over them, and with nothing held the page says so (`ended`, or `busy` for a refused list).
 */
export function phaseOf(view: Pick<FeedView, "status" | "posts" | "generating">, block?: FeedBlock, connecting = false): FeedPhase {
  const status: FeedStatus = view.status;
  const held = view.posts.length > 0;
  if (!held && deviceBlocked(block)) return "ended";
  switch (status) {
    case "unavailable":
      return status;
    case "offline":
    case "locked":
      // a first connection that is still being made is not an offline device: the skeleton stands until it is (`stillConnecting`)
      return held ? "ready" : connecting ? "loading" : status;
    case "busy":
      return held ? "ready" : status;
    case "idle":
    case "loading":
      return held ? "ready" : "loading";
    case "stale":
    case "ready":
      if (held) return "ready";
      return status === "stale" ? "loading" : "empty";
  }
}

/**
 * The chips of a post: one per site shown, so two pages of one site make one chip that opens the first (an address that isn't http or https gets
 * no chip and opens nothing).
 */
function chipsOf(sources: FeedWirePost["sources"]): FeedChip[] {
  const chips: FeedChip[] = [];
  for (const source of sources) {
    const site = siteOf(source.url);
    if (site !== null && !chips.some((chip) => chip.site === site)) chips.push({ site, url: source.url });
  }
  return chips;
}

/** What a card may hold: numbers and comparisons, nothing that can be tapped (the edge checks this, the client reads again). */
const CARD_PARTS: ReadonlySet<string> = new Set(["Stats", "Chart", "Table", "Timeline"]);
const CARD_STATEMENTS = 12;

/** Whether a card's block reads, strictly, as only the parts a card may hold. A card that fails is not drawn, and never as its plain words. */
export function cardReadable(ui: string): boolean {
  if (ui.split("\n").filter((line) => line.trim() !== "").length > CARD_STATEMENTS) return false;
  const reading = validateUiBlock(ui);
  return reading.kind === "ui" && reading.root.children.length > 0 && reading.root.children.every((child) => CARD_PARTS.has(child.type));
}

/** The pictures of a post, in the order drawn, each with the site of the page it came from; one whose page has no site to show is left out. */
function picturesOf(post: FeedWirePost): FeedPicture[] {
  const pictures: FeedPicture[] = [];
  for (const each of post.media) {
    const source = post.sources[each.source];
    const site = source === undefined ? null : siteOf(source.url);
    if (source === undefined || site === null) continue;
    pictures.push({ id: each.id, w: each.w, h: each.h, alt: each.alt, ...(each.tone === undefined ? null : { tone: each.tone }), site, url: source.url });
  }
  return pictures;
}

function cardOf(post: FeedWirePost): FeedCardRow | undefined {
  const source = post.card === undefined ? undefined : post.sources[post.card.source];
  const site = source === undefined ? null : siteOf(source.url);
  if (post.card === undefined || source === undefined || site === null || !cardReadable(post.card.ui)) return undefined;
  return { title: post.card.title, ui: post.card.ui, site, url: source.url };
}

export function rowOf(post: FeedWirePost): FeedRow {
  const card = cardOf(post);
  return {
    id: post.id,
    title: post.title,
    body: post.body,
    icon: topicIconKey(post.topic.icon),
    at: Date.parse(post.createdAt),
    sources: chipsOf(post.sources),
    media: picturesOf(post),
    ...(card === undefined ? null : { card }),
    why: post.why === undefined ? undefined : { text: post.why.text, basis: post.why.basis },
    rates: takesThumb(post),
    lit: post.rating === "up",
  };
}

/**
 * The line over the list for what became of an update the person asked for, or null when nothing needs saying: a new post is on its way (the
 * skeleton says so), or the answer is not about the update at all. A pull that was not taken says why, plainly.
 */
export function updateNotice(result: Pick<FeedOpResult, "outcome" | "started" | "why">): string | null {
  if (result.outcome === "offline") return t`You're offline.`;
  if (result.outcome === "unsupported") return null;
  if (result.outcome === "refused") return t`Couldn't update your feed right now.`;
  if (result.started !== false) return null;
  switch (result.why) {
    case "fresh":
    case "too_soon":
      return JUST_UPDATED();
    case "capped":
      return TOO_MANY_PULLS();
    case "spent":
      return OUT_OF_SPARKS();
    case "unchanged":
      return t`Nothing new worth your time today. More tomorrow morning.`;
    case "unavailable":
      return t`Your feed can't update right now. Try again later.`;
    default:
      return null;
  }
}

/** Whether the line for this answer carries a retry: the pull did not go through (offline, refused), as against one the edge held back on purpose. */
export const retryable = (result: Pick<FeedOpResult, "outcome">): boolean => result.outcome === "offline" || result.outcome === "refused";

/** What a delete or a put-back that did not go through says. */
export const DELETE_FAILED = () => t`Couldn't delete that post.`;
export const RESTORE_FAILED = () => t`Couldn't put that post back.`;

/** What the toast says of the posts just deleted. */
export const deletedWords = (count: number): string => plural(count, { one: "Post deleted", other: "# posts deleted" });
