import { plural, t } from "@lingui/core/macro";
/**
 * The banner's queue: which completions wait to be told at the top of the screen, and what the next banner says. Plain data, so every rule is
 * tested without a screen (./banner-queue.test.ts); the store (./banner-store) holds one and the host (./BannerHost) shows it.
 *
 *   const item = bannerFor({ kind: "run_end", runId, title, outcome: "done", at })   // null where a banner is never told
 *   q = offer(q, item, { now, suppressed, away })                                     // joins the queue, or is dropped
 *   const next = takeNext(dropExpired(q, now), key)                                    // the banner to show now, and the queue without it
 *
 * - Only a run that ended `done`, or a to-do gone done by something other than this device's own hand, makes a banner. A sticker never does:
 *   the `stickers` frame is not a source at all, the celebration card is the sticker's only moment.
 * - A to-do that onboarding itself finished (the name and the look the person has just chosen, `ONBOARDING_STARTERS`) is never news: it
 *   arrived right after the first Chat opened, as "Give me a name, done" over a screen that had nothing to do with Tasks. Nothing is told
 *   at the top of the app for a completion; Tasks shows what is done.
 * - Each id gets at most one banner per device (`seen`, the last 200 ids, content-free), shown or not: a banner dropped for where the person
 *   was is not told later.
 * - A banner for a moment where it must not show (`suppressed`: Tasks, that task's page, a call, a hold, onboarding) is dropped, never queued.
 * - One at a time; three or more waiting collapse into one "3 tasks done", which opens Tasks. One that waited more than 20 s is dropped (the
 *   list shows it).
 * - Completions heard while the app was away, or in the moments after it came back, are one banner at most ("2 tasks done while you were
 *   away"); one alone is told as it is.
 * - Titles are the person's: they live here for a banner's life and are never logged or reported.
 */

/** A completion to tell. */
export type BannerItem = {
  /** The run or to-do id: one banner per id per device. */
  readonly id: string;
  /** The title, drawn on the device from the run's sealed title or the starter's words. */
  readonly title: string;
  /** When it ended (ms since the epoch). */
  readonly at: number;
  /** Where a tap goes (an app route). */
  readonly target: string;
};

/** What a source can say; only `run_end` and `todo_done` ever make a banner. */
export type BannerSource =
  | { readonly kind: "run_end"; readonly runId: string; readonly title: string; readonly outcome: "done" | "failed" | "stopped"; readonly at: number }
  /** `by`: "hand" is this device's own tick (the row celebrates), "chat" a completion sent from this device's chat, "server" a fact. */
  /** `parent`: a subtask's parent, whose page the banner opens (a subtask has no page of its own; Tasks lists it on its parent's). */
  | {
      readonly kind: "todo_done";
      readonly id: string;
      readonly parent?: string;
      /** The starter it is (features/things/starter-catalog), where it is one: onboarding's own are told nowhere. */
      readonly starter?: string;
      readonly title: string;
      readonly by: "hand" | "chat" | "server";
      readonly at: number;
    }
  | { readonly kind: "stickers" };

/** The starters that onboarding itself makes true, by the name and the look the person just chose: they make no banner. */
export const ONBOARDING_STARTERS: ReadonlySet<string> = new Set(["named", "hatched"]);

/** Where Tasks is, and where one task's page is (a run's id is its page). */
export const TASKS_ROUTE = "/things";
export const taskRoute = (id: string): string => `${TASKS_ROUTE}/${encodeURIComponent(id)}`;

/** The banner a source makes, or null where it makes none. */
export function bannerFor(source: BannerSource): BannerItem | null {
  switch (source.kind) {
    case "run_end":
      return source.outcome === "done" ? { id: source.runId, title: source.title, at: source.at, target: taskRoute(source.runId) } : null;
    case "todo_done":
      return source.by === "hand" || (source.starter !== undefined && ONBOARDING_STARTERS.has(source.starter))
        ? null
        : { id: source.id, title: source.title, at: source.at, target: taskRoute(source.parent ?? source.id) };
    case "stickers":
      return null;
  }
}

/** What the card says and does. */
export type Banner = {
  /** Bumped per banner, so it remounts fresh. */
  readonly key: number;
  /** The small caps word over the title. */
  readonly label: string;
  /** One line. */
  readonly title: string;
  readonly target: string;
  /** The ids it tells (each is `seen` once it shows). */
  readonly ids: readonly string[];
};

type Waiting = BannerItem & {
  /** When it joined the queue. */
  readonly since: number;
};

export type BannerQueue = {
  readonly waiting: readonly Waiting[];
  /** Heard while the app was away (or just back): one banner among them. */
  readonly away: readonly BannerItem[];
  /** The last `SEEN_MAX` ids that had their moment, oldest first. */
  readonly seen: readonly string[];
};

export const EMPTY_BANNERS: BannerQueue = Object.freeze({ waiting: [], away: [], seen: [] });

export const BANNER = {
  /** How long it stays, and under a screen reader. */
  lifeMs: 4000,
  lifeScreenReaderMs: 8000,
  slideInMs: 260,
  slideOutMs: 200,
  /** A banner that waited longer than this is dropped. */
  dropAfterMs: 20_000,
  /** This many waiting at once collapse into one. */
  collapseAt: 3,
  /** After the app is back, completions heard within this long are the ones that came while it was away. */
  awayGraceMs: 4000,
  seenMax: 200,
} as const;

/** `ids` had their moment (shown, or dropped for where the person was). */
function markSeen(q: BannerQueue, ids: readonly string[]): readonly string[] {
  return [...q.seen.filter((id) => !ids.includes(id)), ...ids].slice(-BANNER.seenMax);
}

export type OfferContext = {
  readonly now: number;
  /** Why a banner must not show right now (./arbiter), or null. */
  readonly suppressed: string | null;
  /** The app is in the background, or has just come back. */
  readonly away: boolean;
};

/** A completion arrives: one already told is ignored, one for a moment it must not show in is dropped, the rest wait (or, away, are kept for one). */
export function offer(q: BannerQueue, item: BannerItem | null, { now, suppressed, away }: OfferContext): BannerQueue {
  if (item === null || q.seen.includes(item.id) || q.waiting.some((each) => each.id === item.id) || q.away.some((each) => each.id === item.id)) return q;
  if (away) return { ...q, away: [...q.away, item].sort((a, b) => a.at - b.at), seen: markSeen(q, [item.id]) };
  if (suppressed !== null) return { ...q, seen: markSeen(q, [item.id]) };
  return { ...q, waiting: [...q.waiting, { ...item, since: now }].sort((a, b) => a.at - b.at) };
}

/** Nothing waits, so a banner has nothing to show. */
export function isIdle(q: BannerQueue): boolean {
  return q.waiting.length === 0 && q.away.length === 0;
}

const count = (n: number): string => plural(n, { one: "# task done", other: "# tasks done" });
const awayTitle = (n: number): string => plural(n, { one: "# task done while you were away", other: "# tasks done while you were away" });

/**
 * The banner to show now, and the queue without what it tells, or null. The completions heard while away go together, ahead of the rest
 * (they are older news); three or more waiting are one. Call `dropExpired` first: what waited too long is not shown.
 */
export function takeNext(q: BannerQueue, key: number): { banner: Banner; queue: BannerQueue } | null {
  if (q.away.length > 0) {
    const [only] = q.away;
    const banner: Banner =
      q.away.length === 1 && only
        ? { key, label: t`Done`, title: only.title, target: only.target, ids: [only.id] }
        : { key, label: t`Done`, title: awayTitle(q.away.length), target: TASKS_ROUTE, ids: q.away.map((each) => each.id) };
    return { banner, queue: { ...q, away: [] } };
  }
  const [first] = q.waiting;
  if (!first) return null;
  if (q.waiting.length >= BANNER.collapseAt) {
    const ids = q.waiting.map((each) => each.id);
    return { banner: { key, label: t`Done`, title: count(ids.length), target: TASKS_ROUTE, ids }, queue: { ...q, waiting: [], seen: markSeen(q, ids) } };
  }
  return {
    banner: { key, label: t`Done`, title: first.title, target: first.target, ids: [first.id] },
    queue: { ...q, waiting: q.waiting.slice(1), seen: markSeen(q, [first.id]) },
  };
}

/** What waited more than 20 s is dropped (the list shows it); it has had its moment. */
export function dropExpired(q: BannerQueue, now: number): BannerQueue {
  const lost = q.waiting.filter((each) => now - each.since > BANNER.dropAfterMs);
  return lost.length === 0
    ? q
    : {
        ...q,
        waiting: q.waiting.filter((each) => !lost.includes(each)),
        seen: markSeen(
          q,
          lost.map((each) => each.id),
        ),
      };
}

/** A banner shown for `ids` where nothing in the queue told them (a banner dropped at show time). */
export function forget(q: BannerQueue, ids: readonly string[]): BannerQueue {
  return { ...q, seen: markSeen(q, ids) };
}

/** The ids as the device stores them (a JSON array of ids, content-free), whatever is there. */
export function parseSeen(raw: string | null | undefined): readonly string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 128).slice(-BANNER.seenMax) : [];
  } catch {
    return [];
  }
}
