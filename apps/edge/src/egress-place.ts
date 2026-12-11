// Whether a place is one the person chose (`egress.ts`). A thin adapter: the rule is #1925's `placeChosen` / `namesHost`
// (`chosen-place.ts`), which this file restates until that lands, and then calls. Same rule: a site is chosen when the person's own typed words name its
// address or its site's, as a whole word of at least five characters ("flytap.com" is not "tap.com"); never because letters of it run across their words.
// Added here, and for #1925 to take: a site on shared hosting is named only by its whole host, since "google.com" names no form on `docs.google.com`.
//
// "The person's own words" are what they typed (`said`) and what they keep in Personal Info (`kept`): never a choice card's option, a replayed turn, a
// page, or anything else the model or outside content wrote.

import { sharedHosting } from "./job-site.ts";

/** A host as an address gives it, lower-cased; undefined for anything that is not a web address. */
export function hostOf(url: string): string | undefined {
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.hostname.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/** Second-level labels under a country's code that name no site on their own (`co.uk`, `com.au`). */
const SHARED_SECOND: readonly string[] = Object.freeze(["co", "com", "org", "net", "gov", "ac", "edu", "ne", "or"]);

/** The names a person may say a host by: itself without `www.`, and its site (`booking.com`, or `amazon.co.uk` under a shared label); only itself on shared hosting. */
export function hostNames(host: string): string[] {
  const bare = host.replace(/^www\./u, "");
  if (sharedHosting(bare)) {
    return [bare];
  }
  const labels = bare.split(".");
  const shared = labels.length > 2 && (labels.at(-1)?.length ?? 0) === 2 && SHARED_SECOND.includes(labels.at(-2) ?? "");
  const site = labels.slice(shared ? -3 : -2).join(".");
  return [...new Set([bare, site])].filter((name) => name.includes("."));
}

/** The fewest characters a site's name has to be looked for in their words: a shorter one would match by chance. */
const MIN_NAME = 5;

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Whether `said` names `host` by its address or its site's, standing on its own in their words. */
export function namesHost(host: string | undefined, said: readonly string[]): boolean {
  if (host === undefined) {
    return false;
  }
  const words = said.join("\n").toLowerCase();
  return hostNames(host).some((name) => name.length >= MIN_NAME && new RegExp(`(?<![a-z0-9-])${escaped(name)}(?![a-z0-9-])`, "u").test(words));
}

/** The fewest characters a site's own name has to be looked for by name alone (`wise`): "bt" or "ee" in their words would name too much. */
const MIN_SITE_NAME = 3;

/**
 * Whether `said` names `host`'s site by its name alone ("wise" for `wise.com` and `www.wise.com`, "amazon" for `amazon.co.uk`): the first label of the
 * site part `hostNames` works out, as a whole word of their words. Never on shared hosting, where the first label belongs to whoever signed up
 * (`wise.herokuapp.com` is named only by its whole host), and never an address of numbers. Only the person's own sign-in typed into the site they asked
 * for uses this (`egress.ts signsInAsThem`); it never makes a place "chosen".
 */
export function namesSite(host: string | undefined, said: readonly string[]): boolean {
  if (host === undefined) {
    return false;
  }
  const bare = host.replace(/^www\./u, "");
  if (sharedHosting(bare)) {
    return false;
  }
  // `hostNames` lists the host and then its site; a host with no dot has none.
  const name = hostNames(bare).at(-1)?.split(".")[0] ?? "";
  if (name.length < MIN_SITE_NAME || !/^[a-z][a-z0-9-]*$/u.test(name)) {
    return false;
  }
  return new RegExp(`(?<![a-z0-9-])${escaped(name)}(?![a-z0-9-])`, "u").test(said.join("\n").toLowerCase());
}

/** Every email address in `text`, lower-cased. */
export function addressesIn(text: string): string[] {
  return (text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gu) ?? []).map((each) => each.toLowerCase());
}
