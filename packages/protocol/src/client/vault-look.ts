// What a device reads from its vault for a sign-in request it may answer by itself (client protocol rule 593), as one pure function: the logins or seeds
// that take in the request's origin, whether a never-fill site stands in the way, and the registrable domains of the frame and the page. The phone and
// the desktop's vault (`vault-core.ts`) and the web key page ask the same question of the same rows and can't drift apart: a parity test holds the two
// to one table. Pure and dependency-free: the rows, the core's answers for origin matching and domains, and the person's never-fill sites go in.

import type { ByItselfCandidate, ByItselfHints, ByItselfLook, LoginFills, Near } from "./signin-by-itself.ts";

export type { Near } from "./signin-by-itself.ts";

/** What a login or seed takes in of an origin (crypto objects spec, rule 181): the core's word, as `loginMatch` gives it. */
export type LookMatch = "exact" | "site" | "sibling" | "none";

/** A login or seed as the choice reads it: its id, the origins it names, its allowance, and for a login whether it holds a password to seal. */
export interface LookRow {
  readonly id: string;
  readonly origins: readonly string[];
  readonly allow?: "site" | null | undefined;
  readonly hasPassword?: boolean | undefined;
  /** What a login says of who answers a sign-in with it (`ext.fills`): handed to the choice as it is, which is the one place that decides by it. */
  readonly fills?: LoginFills | null | undefined;
  /** When the vault wrote its version: the newest answers first when nothing else orders the logins. */
  readonly at?: number | undefined;
}

export interface LookAtInput {
  readonly logins: readonly LookRow[];
  readonly seeds: readonly LookRow[];
  /** The hosts of the person's never-fill sites; each covers its subdomains too (rule 122). */
  readonly neverFill: readonly string[];
  /** `password` looks among the logins, `code` among the seeds. */
  readonly field: "password" | "code";
  readonly origin: string;
  readonly top: string;
  /** The core's `loginMatch` (rule 181), and its `registrableDomain` of an origin's host (rule 180). */
  readonly match: (row: LookRow, origin: string) => LookMatch;
  readonly domainOf: (origin: string) => string | undefined;
  /** What orders the logins found (this task's pin, the defaults, the last used); none is the vault's own order. */
  readonly hints?: ByItselfHints | undefined;
}

/** An origin's host: the origin is `https://host` or `https://host:port`. */
export function hostOfOrigin(origin: string): string {
  const host = origin.slice("https://".length);
  const colon = host.indexOf(":");
  return colon === -1 ? host : host.slice(0, colon);
}

/** An origin's port as it names it, or none for 443. */
function portOfOrigin(origin: string): string | undefined {
  const host = origin.slice("https://".length);
  const colon = host.indexOf(":");
  return colon === -1 ? undefined : host.slice(colon + 1);
}

/** A host with one leading `www.` label dropped: `www2.` and `wwwexample.` are hosts of their own. */
function withoutWww(host: string): string {
  return host.startsWith("www.") ? host.slice("www.".length) : host;
}

/**
 * How near a login or seed is to `origin`, from the core's word for it (`match`, crypto objects rule 181; client protocol rule 593, change `signin-exact-first`):
 * `exact` for an exact match; `www` for a `site` with one of `origins` on the origin's port whose host and the origin's are one once one leading `www.` label is
 * dropped from each; `site` for any other `site`; none for a `sibling` or `none`, which never fill. Plain text work on the hosts, so it only ever narrows what
 * the core already said takes in.
 */
export function nearOf(origins: readonly string[], origin: string, match: LookMatch): Near | undefined {
  if (match === "exact") {
    return "exact";
  }
  if (match !== "site") {
    return undefined;
  }
  const [host, port] = [withoutWww(hostOfOrigin(origin)), portOfOrigin(origin)];
  return origins.some((each) => portOfOrigin(each) === port && withoutWww(hostOfOrigin(each)) === host) ? "www" : "site";
}

/** The order of `Near`, nearest first; none is the farthest. */
const NEAR_ORDER: Readonly<Record<Near, number>> = { exact: 0, www: 1, site: 2 };

/**
 * A card's logins or seeds in the order the person sees them (client protocol rules 592 and 593, change `signin-exact-first`): the nearest to the request's
 * origin first (`exact`, `www`, then any other `site`, none as `site`), then the newest the vault wrote, ties by id by code unit, so every device lists alike.
 */
export function nearestFirst<Item extends { readonly id: string; readonly at?: number | undefined }>(
  items: readonly Item[],
  near: (item: Item) => Near | undefined,
): Item[] {
  const ranked = items.map((each) => ({ each, rank: NEAR_ORDER[near(each) ?? "site"] }));
  ranked.sort((x, y) => x.rank - y.rank || (y.each.at ?? 0) - (x.each.at ?? 0) || (x.each.id < y.each.id ? -1 : Number(x.each.id > y.each.id)));
  return ranked.map(({ each }) => each);
}

/** Whether a never-fill site `listed` covers `host`: it is that host, or ends with `.` followed by it (rule 122). */
export function coversHost(listed: string, host: string): boolean {
  return host === listed || host.endsWith(`.${listed}`);
}

function takes(match: LookMatch): boolean {
  return match === "exact" || match === "site";
}

/** A row as the choice reads it, when the core says it takes in the request's origin: with how near it is, and for a login its password and its word. */
function candidateOf(row: LookRow, input: LookAtInput): ByItselfCandidate[] {
  const match = input.match(row, input.origin);
  if (!takes(match)) {
    return [];
  }
  const near = nearOf(row.origins, input.origin, match);
  const login = input.field === "password";
  return [
    {
      id: row.id,
      origins: row.origins,
      ...(login ? { hasPassword: row.hasPassword === true } : {}),
      ...(login && row.fills ? { fills: row.fills } : {}),
      ...(row.at === undefined ? {} : { at: row.at }),
      ...(near === undefined ? {} : { near }),
    },
  ];
}

/**
 * The look rule 593 asks of a device: `neverFilled` when the frame's origin or the page's is a never-fill site (then nothing is found), else every login
 * (a password's field) or seed (a code's) that takes in `origin`, whether a login holds a password or not (a site with a Google login and a password
 * login is two accounts), each with how near it is (`nearOf`), the registrable domains, and whether the frame and the page are of one login site: the
 * page's origin, as a login's only origin, takes in the frame's as anything but `none` (crypto objects rule 181).
 */
export function lookAt(input: LookAtInput): ByItselfLook {
  const never = (origin: string): boolean => {
    const host = hostOfOrigin(origin);
    return input.neverFill.some((listed) => coversHost(listed, host));
  };
  const neverFilled = never(input.origin) || never(input.top);
  const rows = input.field === "password" ? input.logins : input.seeds;
  const found: ByItselfCandidate[] = neverFilled ? [] : rows.flatMap((row) => candidateOf(row, input));
  const page: LookRow = { id: "", origins: [input.top], allow: null };
  return {
    neverFilled,
    found,
    domain: input.domainOf(input.origin),
    topDomain: input.domainOf(input.top),
    sameSite: input.match(page, input.origin) !== "none",
    ...(input.hints === undefined ? {} : { hints: input.hints }),
  };
}
