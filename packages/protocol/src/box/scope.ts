// A site's registrable domain (the commands spec, rule 140), read against the Public Suffix List, private section included, so a platform's suffix
// (github.io, vercel.app) never makes the platform the site. The list is a snapshot in `public-suffixes.ts`.
import { EXCEPTION_SUFFIXES, SUFFIXES, WILDCARD_SUFFIXES } from "./public-suffixes.ts";

const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
const IP_FORM = /^[0-9.]+$|:/;

const EXACT: ReadonlySet<string> = new Set(SUFFIXES.split("\n"));
const WILDCARD: ReadonlySet<string> = new Set(WILDCARD_SUFFIXES.split("\n"));
const EXCEPTION: ReadonlySet<string> = new Set(EXCEPTION_SUFFIXES.split("\n"));

// How many of the host's trailing labels are a public suffix: an exception rule wins, then the longest rule, and a name no rule knows has its last label.
function suffixLength(labels: readonly string[]): number {
  let best = 1;
  for (let from = 0; from < labels.length; from += 1) {
    const rest = labels.slice(from);
    if (EXCEPTION.has(rest.join("."))) {
      return rest.length - 1;
    }
    if (EXACT.has(rest.join(".")) || (rest.length >= 2 && WILDCARD.has(rest.slice(1).join(".")))) {
      best = Math.max(best, rest.length);
    }
  }
  return best;
}

/** The registrable domain of a host: one label more than its public suffix (`alice.github.io`, `example.co.uk`); none for an address, one label, or a suffix itself. */
export function scopeOf(host: string): string | undefined {
  const name = host.toLowerCase().replace(/\.$/, "");
  if (name.length > 253 || IP_FORM.test(name)) {
    return undefined;
  }
  const labels = name.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL.test(label))) {
    return undefined;
  }
  const keep = suffixLength(labels) + 1;
  return labels.length < keep ? undefined : labels.slice(-keep).join(".");
}
