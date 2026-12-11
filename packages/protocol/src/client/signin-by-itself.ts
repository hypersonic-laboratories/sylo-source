// The one place a device decides whether to answer a sign-in request by itself, with no tap (client protocol rule 593, "At `transcendence`, with no tap"):
// the word of the login the choice lands on (its own `fills`: a login set `ask` is never answered by itself), and the one login or seed to answer with (one ranking over the logins that take in the request's origin, by the core's word, a login's domain included).
// One kept for another page of its site is asked once, and answers by itself there from then on (`asksOnce`). No level, build or count stands between a login and the answer. Pure and
// dependency-free: the request's facts, the vault's reading of the logins and the clock go in, a
// word comes out. It reads no store, no vault and no clock of its own, so the phone and the desktop (`SigninCore`) and the web key page all ask the
// same question and can't drift apart. What the rule's other conditions need from a device (its keys open, its placement judged, the run held by its
// chat) arrive as the one `look` it makes, tried only once the word that may still change has been settled, in the order the rule gives them.

/** The counts `capsSpent` and the sign-in pilot's plan measure against; no device holds an answer back for them. */
export const BY_ITSELF_A_RUN = 3;
export const BY_ITSELF_AN_HOUR = 12;
export const BY_ITSELF_A_DAY = 20;
/** The most answers, pages of any login included, made with no tap for one task. */
export const BY_ITSELF_ANSWERS_A_RUN = 8;

/** The caps of one holder: distinct logins or seeds for a task, answers for a task, distinct items in an hour and in a day. */
export interface ByItselfLimits {
  readonly run: number;
  readonly answersInRun: number;
  readonly hour: number;
  readonly day: number;
}

/** The caps `capsSpent` measures against when it is given none. */
export const BY_ITSELF_LIMITS: ByItselfLimits = {
  run: BY_ITSELF_A_RUN,
  answersInRun: BY_ITSELF_ANSWERS_A_RUN,
  hour: BY_ITSELF_AN_HOUR,
  day: BY_ITSELF_A_DAY,
};

/** The most answers kept, newest: one per item, so the caps keep this far below it. */
const MAX_KEPT = 256;
/** How far ahead of this device's clock a request's opening may read: the clocks of the server and the device differ by less (rule 593). */
export const BY_ITSELF_SKEW_MS = 120_000;
/** How long a request lives at most, from its opening to its `expires` (rule 591). */
export const REQUEST_OPEN_MS = 86_400_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

/** What a login says of who answers a sign-in with it: `ask` the person first, `own` the person's Sylo on its own. */
export type LoginFills = "ask" | "own";

/**
 * How near a login or seed that takes in the request's origin is to it, worked out on the device from the core's word (crypto objects rule 181; client
 * protocol rule 593, change `signin-exact-first`): `exact`, one of its own origins; `www`, a `site` whose saved host and the page's are one once one leading
 * `www.` label is dropped from each, on the same port; `site`, any other page of its login site. It only orders the candidates and never adds one.
 */
export type Near = "exact" | "www" | "site";

/** The order of `Near`, nearest first; a candidate with none ranks as `site`. */
const NEAR_RANK: Readonly<Record<Near, number>> = { exact: 0, www: 1, site: 2 };

/** The person's level as a device read it (a structural cut of the client's `AutonomyView`): `undefined` or a state other than `set` is not read yet. */
export interface ByItselfLevel {
  readonly state: string;
  readonly level?: string | undefined;
  readonly actsFirst?: boolean | undefined;
}

/**
 * A login or a seed the vault offers, as the choice sees it: its id, the origins it takes in, for a login whether it holds a password to seal, and when
 * the vault wrote its version (`at`, the vault's own time).
 */
export interface ByItselfCandidate {
  readonly id: string;
  readonly origins: readonly string[];
  /**
   * For a login, what it says of who answers a sign-in with it (crypto objects spec, rule 122, `ext.fills`): `ask` never by itself, `own` by itself at every
   * level; none follows the level. The person chose it under their passkey, so it is their confirmation for this login.
   */
  readonly fills?: LoginFills | null | undefined;
  readonly hasPassword?: boolean | undefined;
  /** For a login, whether it holds a username to seal (the answer to a `username` request, which needs no password). */
  readonly hasUsername?: boolean | undefined;
  readonly at?: number | undefined;
  /** How near it is to the request's origin; none ranks as `site`, the farthest, and is asked once before it answers with no tap (`asksOnce`). */
  readonly near?: Near | undefined;
}

/**
 * What this device remembers that only orders the candidates, never adds one (ids and times; no site, username or secret):
 * `pinned` the item this task already answered with at the request's origin, `chosen` the login the person chose for this exact origin ("Use this one
 * from now on" or "Use another login"), `defaults` the logins an earlier build kept as defaults with no origin, `used` when this device last filled each item.
 */
export interface ByItselfHints {
  readonly pinned?: string | undefined;
  readonly chosen?: string | undefined;
  readonly defaults?: readonly string[] | undefined;
  readonly used?: Readonly<Record<string, number>> | undefined;
}

/** An answer made with no tap, as kept: when, and for which login or seed (absent for one kept by a build that kept the time alone). */
export interface KeptAnswer {
  readonly at: number;
  readonly item?: string | undefined;
}

/**
 * Why a holder cannot sign in by itself and the person has to (client protocol, capability `signin_hold`): one word from this fixed set, never a site, a
 * login or a username. `not_exact_site`: no login takes in the page's site (none is kept for its domain, or one only for another port of it); `no_password`: the login there holds
 * no password to fill; `no_seed`: no authenticator seed at the site for a code; `never_fill`: a site the person never fills; `other_site_frame`: the form's
 * frame and its page are two sites; `caps`: the counts for this task, this hour or this day are spent; `no_lease`: said only by a device built before the
 * level alone decided (it asked for a lease the person's own check made), kept so the edge still reads it; `level`: the login's own word (`ask`) has Sylo ask first, or the login is kept for another page of the site and the person is asked once (change `signin-site-asks-once`; an older device also said it for the person's level); `no_username`: the logins at the site hold no username for a step that asks for it;
 * `vault_unreadable` (capability `signin_vault_unreadable`): the Vault could not be read on this device, so it cannot tell whether the site is one the person never fills.
 */
export const BY_ITSELF_WHYS = [
  "not_exact_site",
  "no_password",
  "no_seed",
  "never_fill",
  "other_site_frame",
  "caps",
  "no_lease",
  "level",
  "no_username",
  "vault_unreadable",
] as const;
export type ByItselfWhy = (typeof BY_ITSELF_WHYS)[number];

/** What the request names, as the server said it. */
export interface ByItselfRequest {
  readonly link?: boolean | undefined;
  /** The field the request is for; `code` is answered by a seed, anything else by a login. */
  readonly field?: string | undefined;
  readonly state: string;
  /** When the request ends, on the server's clock; it opened `REQUEST_OPEN_MS` before. */
  readonly expires: number;
  readonly runId: string;
  readonly origin: string;
}

/** What the device reads from its vault and its chat once the words that may still change are settled: the candidates for the request's field, and the registrable domains. */
export interface ByItselfLook {
  /** Whether `origin` or `top` is of a site on the never-fill list (the person's own, or the commands spec's rule 105): the card stays, whatever else holds. */
  readonly neverFilled: boolean;
  /** Every login (for a password's field) or seed (for a code's) that the core says takes in `origin` (exact, or the same site by the domain default, rule 181), with its `fills`. */
  readonly found: readonly ByItselfCandidate[];
  /** The registrable domain of `origin` and of `top`, `undefined` where one can't be told. */
  readonly domain: string | undefined;
  readonly topDomain: string | undefined;
  /**
   * Whether `origin` and `top` are of one login site (crypto objects rule 181): the page's origin, as a login's only origin, takes in the frame's as anything
   * but `none`. False for a frame of one customer's host on a page of another's on a shared host, whose registrable domains are the same. None is the domain
   * check alone.
   */
  readonly sameSite?: boolean | undefined;
  /** What orders `found`; none is the vault's own order (newest, ties by id). */
  readonly hints?: ByItselfHints | undefined;
}

export interface ByItselfInput {
  readonly request: ByItselfRequest;
  readonly now: number;
  // Read by nothing: the vectors' check, outside this package's paths, still passes them.
  readonly level?: ByItselfLevel | undefined;
  readonly countRead?: boolean | undefined;
  readonly times?: readonly KeptAnswer[] | undefined;
  readonly run?: { readonly answers: number; readonly items: readonly string[] } | undefined;
  /**
   * The device's part of the rule, called once the request is settled: `"wait"` while a word that may still change is missing (the vault's keys,
   * its placement, a request this connection has named, a task its chat holds), else what the vault reads. Never called for a request already final.
   */
  readonly look: () => "wait" | ByItselfLook;
}

/** Whether a login answers a sign-in with no tap: by its own word only, `ask` never (made under the person's passkey), anything else yes at every level and on every build. */
export function answersByItself(fills: LoginFills | null | undefined): boolean {
  return fills !== "ask";
}

/**
 * Whether a device asks the person once before it uses `one` with no tap (client protocol rule 593, change `signin-site-asks-once`): it is another page of
 * its site, not one of its own origins or their `www.` twin. A candidate that says nothing of how near it is counts as another page: the safe side. On a yes
 * the device writes the page in (crypto objects rule 182), so the next sign-in there is `exact` and answers by itself. Another page of a site is often another
 * party's (a help desk, a store builder's shop, people's own pages), so a password reaches it only once the person has said so.
 */
export function asksOnce(one: Pick<ByItselfCandidate, "near">): boolean {
  return one.near !== "exact" && one.near !== "www";
}

/**
 * The one item to answer with among `found`, the ones that take in the request's origin: those that can be answered (a login only when it holds a password to
 * seal, or, for a `username` request (`need`), a username; one with none neither answers nor blocks), first by the one this task already answered with, then
 * the one the person chose for this origin, then the nearest (`exact`, `www`, `site`), then a default an earlier build kept, then the last this device filled,
 * then the newest the vault wrote, ties by id. `hints` only order `found` and can never add an item. A task that answered with an item that is no longer among
 * them answers nothing more here: it never switches to another account.
 */
export function chooseAnswer<Item extends ByItselfCandidate>(
  found: readonly Item[],
  hints: ByItselfHints = {},
  need: "password" | "username" = "password",
): Item | undefined {
  const can = found.filter((each) => (need === "username" ? each.hasUsername === true : each.hasPassword === undefined || each.hasPassword));
  if (hints.pinned !== undefined && !can.some((each) => each.id === hints.pinned)) {
    return undefined;
  }
  const defaults = new Set(hints.defaults ?? []);
  const rank = (each: Item): readonly [number, number, number, number, number, number] => [
    each.id === hints.pinned ? 0 : 1,
    hints.chosen !== undefined && each.id === hints.chosen ? 0 : 1,
    NEAR_RANK[each.near ?? "site"],
    defaults.has(each.id) ? 0 : 1,
    -(hints.used?.[each.id] ?? -1),
    -(each.at ?? 0),
  ];
  const sorted = [...can].sort((x, y) => {
    const [a, b] = [rank(x), rank(y)];
    for (const [index, value] of a.entries()) {
      const other = b[index] ?? 0;
      if (value !== other) {
        return value < other ? -1 : 1;
      }
    }
    // by code unit, so the order is the same on every device
    if (x.id === y.id) {
      return 0;
    }
    return x.id < y.id ? -1 : 1;
  });
  return sorted[0];
}

interface Counted {
  readonly count: number;
  readonly items: ReadonlySet<string>;
}

/** The distinct credentials answered with in the last `windowMs`: an item once however many pages it filled, an answer kept with no item once each. */
function countedIn(times: readonly KeptAnswer[], now: number, windowMs: number): Counted {
  const items = new Set<string>();
  let unknown = 0;
  for (const each of times) {
    if (now - each.at < windowMs) {
      if (each.item === undefined) {
        unknown += 1;
      } else {
        items.add(each.item);
      }
    }
  }
  return { count: items.size + unknown, items };
}

/** Whether answering with `item` now would pass the hour's or the day's cap: an item already counted in a window adds nothing to it. */
export function capsSpent(times: readonly KeptAnswer[], now: number, item?: string, limits: ByItselfLimits = BY_ITSELF_LIMITS): boolean {
  const [hour, day] = [countedIn(times, now, HOUR_MS), countedIn(times, now, DAY_MS)];
  const adds = (counted: Counted) => item === undefined || !counted.items.has(item);
  return (adds(hour) && hour.count >= limits.hour) || (adds(day) && day.count >= limits.day);
}

/**
 * A choice that is no answer: `final` is false while a word that may still change is missing (tried again at the next change) and true when this request
 * is not to be answered by itself; `why` is the one word the person is told when the person has to (none where there is nothing to tell: a request
 * already closed, a link, a word still to come).
 */
export interface ByItselfNot {
  readonly final: boolean;
  readonly why?: ByItselfWhy | undefined;
}

const WAIT: ByItselfNot = { final: false };
const NOTHING_TO_SAY: ByItselfNot = { final: true };
const no = (why: ByItselfWhy): ByItselfNot => ({ final: true, why });

/**
 * The id of the one login or seed to answer with, or why not: waiting while a word that may still change is missing (the vault not
 * open), else final for this request. Every no that needs the person carries its reason (`BY_ITSELF_WHYS`), the one word the holder tells the edge.
 */
export function byItselfChoice(input: ByItselfInput): string | ByItselfNot {
  const early = beforeLook(input);
  if (early !== undefined) {
    return early;
  }
  const looked = input.look();
  if (looked === "wait") {
    return WAIT;
  }
  return afterLook(input, looked);
}

// The words the request settles, before the device is asked anything of its vault or its chat.
function beforeLook({ request, now }: ByItselfInput): ByItselfNot | undefined {
  // A link carries no key and has no login or seed to answer with: nothing here is its answer, and it is no downgrade (rule 782).
  if (request.link === true) {
    return NOTHING_TO_SAY;
  }
  // The request's age is the server's word read on this clock: one opened ahead of this clock by more than the skew is not trusted. One read late
  // is answered all the same: its task still waits on it, as when the phone was in a pocket and opens on the request's notification (rule 593).
  const age = now - (request.expires - REQUEST_OPEN_MS);
  if (request.state !== "open" || age < -BY_ITSELF_SKEW_MS || now >= request.expires) {
    return NOTHING_TO_SAY;
  }
  return undefined;
}

// The words the vault and the chat settle, once the request is: the login's own word for the one that ranks first.
function afterLook(input: ByItselfInput, looked: ByItselfLook): string | ByItselfNot {
  const { request } = input;
  if (looked.neverFilled) {
    return no("never_fill");
  }
  // One registrable domain, and one login site: a frame of one customer's host on another's page, on a host the core lists as shared, is two sites.
  if (looked.domain === undefined || looked.domain !== looked.topDomain || looked.sameSite === false) {
    return no("other_site_frame");
  }
  // `found` holds what the core says takes in the origin (its own origins, or the same site on the same port, rule 181); a login that signs in another way
  // and holds no password is no candidate and no longer blocks. The person is told which one answered, after, and can change it for good.
  const code = request.field === "code";
  if (looked.found.length === 0) {
    return no(code ? "no_seed" : "not_exact_site");
  }
  const username = request.field === "username";
  const one = chooseAnswer(looked.found, looked.hints, username ? "username" : "password");
  if (one === undefined) {
    if (code) {
      return no("no_seed");
    }
    return no(username ? "no_username" : "no_password");
  }
  return answerWith(one);
}

// The one that ranks first answers only by its own word: a login that says `ask` is never answered by itself, one beside it that says `own` is not a way round it.
// Then how near it is: one of its own origins or their `www.` twin answers with no tap; another page of its site is asked once (`asksOnce`), `own` included.
function answerWith(one: ByItselfCandidate): string | ByItselfNot {
  return answersByItself(one.fills) && !asksOnce(one) ? one.id : { final: false, why: "level" };
}

/**
 * One entry per login or seed, its newest answer, and each bare time once, oldest first: an item counts in a window while its newest answer is in it, so
 * re-sealing an item already counted adds no entry and can never push another item's answer out of what is kept (the caps would reopen if it could).
 */
function onePerItem(answers: readonly KeptAnswer[]): KeptAnswer[] {
  const newest = new Map<string, number>();
  const bare = new Set<number>();
  for (const each of answers) {
    if (each.item === undefined) {
      bare.add(each.at);
    } else {
      newest.set(each.item, Math.max(each.at, newest.get(each.item) ?? Number.NEGATIVE_INFINITY));
    }
  }
  const joined: KeptAnswer[] = [...[...bare].map((at) => ({ at })), ...[...newest].map(([item, at]) => ({ at, item }))];
  return joined.sort((x, y) => x.at - y.at).slice(-MAX_KEPT);
}

/** The answers after one made with no tap at `now` for `item`: those of the last day, and this one. */
export function withAnswerAt(times: readonly KeptAnswer[], now: number, item: string): KeptAnswer[] {
  return onePerItem([...times.filter((each) => now - each.at < DAY_MS), { at: now, item }]);
}
