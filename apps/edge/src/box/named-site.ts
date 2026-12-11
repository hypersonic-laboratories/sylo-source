// The site a sign-in errand is for, bound from what the person said: one pure function over their own words and the site the call named. No ownership of the brief, no
// first open, no level, no read of the page: nothing but what they said. It never refuses and never answers the task with a line: an address they typed wins over the call's site, and
// anything else leaves the call's own site standing.

import { isIdentityHost, typedSites } from "@sylo/protocol/box/identity-pages";
import { registrableDomain, sharedApex } from "@sylo/protocol/box/registrable-domain";
import { brandBinds } from "../egress.ts";
import { openPublishing } from "../job-site.ts";
import { namesWayIn, providerOfSite } from "./signin-errand.ts";

/** How the site was bound, in the record's fixed words: a host their words type, a brand their words name that the site carries, or the call's own site, which nothing of theirs contradicts. */
export type Binding = "typed" | "brand" | "hint";

/** What `bindSite` answers: how the site was bound and the site (its registrable domain, or the bare apex of a shared host) the sign-in is for. */
export interface Bound {
  readonly bound: Binding;
  readonly site: string;
}

/** The site of a domain `--site` named, as the flow reads every page's site: its registrable domain, or the bare apex of a shared host, else the host as given. */
export function siteOfHost(domain: string): string {
  const bare = domain.toLowerCase().replace(/^www\./u, "");
  return registrableDomain(bare) ?? sharedApex(bare) ?? bare;
}

/** The fewest characters of a shared host's name that a word of theirs names it by (`substack`). */
const MIN_APEX_BRAND = 5;

/** The host a word of theirs types as an address (`substack.com`, `https://www.substack.com/sign-in`): the bare apex of a shared host only. */
function typedApex(token: string): string | undefined {
  const lower = token
    .toLowerCase()
    .replace(/^[("'<]+/u, "")
    .replace(/^https?:\/\//u, "");
  const host = lower.split(/[/?#]/u, 1)[0]?.replace(/[.,;:!?)"'>]+$/u, "") ?? "";
  return sharedApex(host);
}

/** The sites their words type: each address's registrable domain, or the bare apex of a shared host. */
function typedSiteSet(words: readonly string[]): ReadonlySet<string> {
  const sites = new Set<string>();
  for (const host of typedSites(words)) {
    sites.add(siteOfHost(host));
  }
  for (const word of words) {
    for (const token of word.split(/\s+/u)) {
      const apex = token === "" ? undefined : typedApex(token);
      if (apex !== undefined) {
        sites.add(apex);
      }
    }
  }
  return sites;
}

/** Whether their words name the shared host `apex` by its first label, as a whole word of at least 5 characters (`Substack`); never a tenant. */
function namesApex(apex: string, words: readonly string[]): boolean {
  const label = apex.split(".")[0] ?? "";
  return label.length >= MIN_APEX_BRAND && new RegExp(`(?<![a-z0-9-])${label}(?![a-z0-9-])`, "u").test(words.join("\n").toLowerCase());
}

/** Whether their words name `site` by its brand (`namesBrand` of the edge's egress rule: the label as a whole word of at least 5 characters, or joined from 2 or 3 adjacent words). */
function namesBrandOf(site: string, words: readonly string[]): boolean {
  if (sharedApex(site) === site) {
    return namesApex(site, words);
  }
  return brandBinds(site, words) === site;
}

/** What follows a sign-in verb that is no site: a pronoun, a place word, or the browser that comes next ("sign me in there", "sign me in in my Chrome"). */
const NOT_A_SITE: readonly string[] = Object.freeze([
  "there",
  "here",
  "it",
  "them",
  "that",
  "this",
  "those",
  "these",
  "one",
  "again",
  "now",
  "please",
  "first",
  "later",
  "today",
  "everywhere",
  "anywhere",
  "somewhere",
  "chrome",
]);

/** The small words between a sign-in verb and the site's name, which the name is read past ("sign me in to my Perplexity account"). */
const BEFORE_NAME: readonly string[] = Object.freeze([
  "to",
  "into",
  "at",
  "on",
  "in",
  "for",
  "my",
  "the",
  "our",
  "their",
  "your",
  "a",
  "an",
  "me",
  "us",
  "again",
  "now",
  "then",
  "first",
]);
/** The words that say the way in ("with Google", "using my Apple account"): read past before the name ("sign me in with Google to Perplexity"), and the end of a name after it. */
const WAY_IN: readonly string[] = Object.freeze(["with", "using", "via", "through", "by"]);
/** The words that end the name of a site that comes after a sign-in verb ("Perplexity with Google", "Substack account", "Coursera please"). */
const AFTER_NAME: readonly string[] = Object.freeze([
  "as",
  "and",
  "or",
  "so",
  "but",
  "then",
  "when",
  "after",
  "before",
  "if",
  "because",
  "account",
  "please",
  "in",
  "on",
  "at",
  "again",
  "now",
  "first",
  "later",
  "to",
  "for",
]);
/** The most words a site's name is read as ("The New York Times"). */
const NAME_WORDS = 4;

/** The sign-in verb, in the ways it is said: sign in, sign me in, log into, login, sign on. */
const signInVerb = (): RegExp => /\b(?:sign|log)\s?(?:me\s+|us\s+)?(?:in|on)(?:to)?\b/giu;

/** A token of their words without the quotes and brackets around it. */
const bare = (token: string): string => token.replace(/^[("'\u201c]+|[)"'\u201d]+$/gu, "");

/** A token as compared with the word lists: lower case, without the quotes around it. */
const lowerOf = (token: string | undefined): string => bare(token ?? "").toLowerCase();

/** The index of the last token of a way in that starts at `at` ("with my Google account"): its determiners, the provider's word and a following "account". */
function wayInEnd(tokens: readonly string[], at: number): number {
  let end = at;
  while (end + 1 < tokens.length && BEFORE_NAME.includes(lowerOf(tokens[end + 1]))) {
    end += 1;
  }
  end += 1;
  return lowerOf(tokens[end + 1]) === "account" ? end + 1 : end;
}

/** What a token is to the name being read: the way in (read past before the name, its end after), a small word read past, the end of the name, or a word of it. */
function roleOf(lower: string, started: boolean): "way" | "skip" | "end" | "word" {
  if (WAY_IN.includes(lower)) {
    return "way";
  }
  if (!started && BEFORE_NAME.includes(lower)) {
    return "skip";
  }
  return (started ? AFTER_NAME : NOT_A_SITE).includes(lower) ? "end" : "word";
}

/** The words of the name that stands in `tokens` (what follows a sign-in verb), read past the small words and the way in, up to the word that ends it; empty when there is none. */
function nameAmong(tokens: readonly string[]): string[] {
  const name: string[] = [];
  for (let at = 0; at < tokens.length && name.length < NAME_WORDS; at += 1) {
    const role = roleOf(lowerOf(tokens[at]), name.length > 0);
    if (role === "end" || (role === "way" && name.length > 0)) {
      break;
    }
    if (role === "way") {
      at = wayInEnd(tokens, at);
    } else if (role === "word") {
      name.push(bare(tokens[at] ?? ""));
    }
  }
  return name.filter((word) => word !== "");
}

/**
 * The name their words give the site they want to be signed in to, as the words of it: what stands after a sign-in verb, read past the small words and the way in (so "Sign me in to
 * Perplexity with Google", "Sign me in with Google to Perplexity", "log into my Substack account" and "sign in to the New York Times" each give theirs), up to the next word that ends it.
 * None when their words say "there", or name only a way in or a browser ("Sign me in with Google in my Chrome"). Never a page's or a result's words.
 */
export function siteNameOf(words: readonly string[]): readonly string[] | undefined {
  for (const word of words) {
    for (const match of word.matchAll(signInVerb())) {
      const rest = word.slice((match.index ?? 0) + match[0].length);
      const sentence = rest.split(/[!?;,\n]|\.(?:\s|$)/u)[0] ?? "";
      const name = nameAmong(sentence.split(/\s+/u).filter((token) => token !== ""));
      if (name.join("").length >= 2) {
        return name;
      }
    }
  }
  return undefined;
}

/**
 * Whether the words of a site's name are the brand of `site` as people say it: the name run together is the site's first label ("Hello Fresh" is hellofresh; "Zoom" is zoom), or the label is
 * the initials of all its words but the last and the last whole ("New York Times" is nytimes), or the initials of all of them ("Wall Street Journal" is wsj, "Financial Times" is ft). Never the bare apex of a shared
 * host, whose first label is whoever signed up; and the label is the site's, not a tenant's.
 */
function nameIsBrandOf(name: readonly string[], site: string): boolean {
  const label = registrableDomain(site)?.split(".")[0] ?? "";
  const parts = name.map((part) => part.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "")).filter((part) => part !== "");
  const initials = (list: readonly string[]): string => list.map((part) => part.slice(0, 1)).join("");
  // (never a site anyone can publish at, whose first label is whoever signed up)
  if (label.length < 2 || parts.length === 0 || registrableDomain(site) !== site || openPublishing(site)) {
    return false;
  }
  const last = parts.at(-1) ?? "";
  return label === parts.join("") || (parts.length >= 2 && (label === `${initials(parts.slice(0, -1))}${last}` || label === initials(parts)));
}

/**
 * The site a `signin` call is for, bound from the person's own words alone (`words` are `namedWords`: their turns and answers, never the brief, a page or a result) and the site the call named
 * (`hint`: `--site`, or the https page a bare `signin` is on). First match wins:
 * 1. `typed`: a site their words type an address of. When the call's site is one of them it is that; when it is not, their address wins over the call's (their words, not the model's or a
 *    page's, say which site): the site is the first they typed.
 * 2. `brand`: the call's site is one whose first label their words name, or that the name they gave a site to be signed in to is the brand of ("New York Times" is nytimes.com).
 * 3. `hint`: nothing of theirs names the call's site or another: the call's own site stands. A name they said that no domain can be made to match (Gmail is google.com) is this too:
 *    there is no list of brands to read a name into a site, so the call's site stands rather than the ask being refused.
 * Total: it returns one of these three and never throws, and nothing it returns is a refusal.
 */
export function bindSite(words: readonly string[], hint: string): Bound {
  const site = siteOfHost(hint);
  const typed = typedSiteSet(words);
  if (typed.has(site)) {
    return { bound: "typed", site };
  }
  // (a provider's own site is not the brand their words name when they name that provider as the way in: "sign me in to Perplexity with Google" is not a sign-in to google.com)
  const provider = providerOfSite(site);
  const asWayIn = provider !== undefined && namesWayIn(words, provider);
  const name = siteNameOf(words);
  if (!asWayIn && !isIdentityHost(site) && (namesBrandOf(site, words) || (name !== undefined && nameIsBrandOf(name, site)))) {
    return { bound: "brand", site };
  }
  const address = [...typed][0];
  return address === undefined ? { bound: "hint", site } : { bound: "typed", site: address };
}
