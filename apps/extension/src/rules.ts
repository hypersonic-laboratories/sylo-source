import { syloHosts } from "./policy.ts";

// The network rules that cover a tab of Sylo's from the moment it is Sylo's until the guard's gate is on it (a pop-up has just opened and the debugger is
// not on it yet). Any public https site may load; what does not is what the gate would turn away too (policy.ts, `isPrivateName`): a page that is not https,
// an address, a name with no dot, and a local network's names. A rule that names a domain takes its sub-domains with it, so these name a shape and no host.
export const BLOCK_RULE = 1;
/** Lets a document (of any frame) through whose address is `https://` and a name of dots and a last label that starts with a letter (so no address). */
export const PUBLIC_RULE = 2;
/** Blocks again the names of a local network (`.local`, `.internal`, `.lan` and the others), which the public rule's shape would let through. */
export const LOCAL_RULE = 3;
/**
 * Blocks again the Sylo app's and its key page's hosts (policy.ts `syloHosts`), on any port, which the public rule's shape would let through: these name hosts,
 * and the hosts alone, so a name under one of them or above it loads as any site does (the browser-box spec, change `no-sylo-origins`). The highest priority,
 * so no allow can let one through.
 */
export const SYLO_RULE = 4;
/** The rule ids a version before this one used for the sites a person allowed (2 to 501): taken away with these, so none outlives the update. */
const LEGACY_LAST_RULE = 501;

export interface NetworkRule {
  id: number;
  priority: number;
  action: { type: "block" | "allow" };
  condition: { tabIds: number[]; resourceTypes: ("main_frame" | "sub_frame")[]; regexFilter?: string; isUrlFilterCaseSensitive?: boolean };
}

/** `https://`, a host of labels joined by dots whose last starts with a letter, then a port at most. The host can't hold `@`, so user part can't hide one. */
const PUBLIC_PATTERN = "^https://([a-z0-9-]+\\.)+[a-z][a-z0-9-]*(:[0-9]+)?(/|$)";
/** The suffixes of a local network's names (policy.ts `LOCAL_SUFFIXES`). */
const LOCAL_PATTERN = "^https://[^/:@]*\\.(local|internal|localhost|localdomain|lan|intranet|corp|home\\.arpa)(:[0-9]+)?(/|$)";

/** A host's dots and dashes as a pattern matches them, in any case (the rule is not case-sensitive). */
function literal(host: string): string {
  return host.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&");
}

/** `https://`, a user part at most, one of `hosts` with a trailing dot at most, then a port at most, then the path, a query, a fragment or the end. */
function syloPattern(hosts: ReadonlySet<string>): string {
  return `^https://([^/?#@]*@)?(${[...hosts].map(literal).join("|")})\\.?(:[0-9]*)?([/?#]|$)`;
}

/** The ids of every rule this module makes, to be removed before the next set is added. */
export const ALL_RULE_IDS: number[] = Array.from({ length: LEGACY_LAST_RULE }, (_, at) => BLOCK_RULE + at);

/**
 * A document in one of `tabIds`, in any frame, is blocked unless its address is a public https one, and always when it is one of `hosts` (the Sylo app's and
 * its key page's, `syloHosts`): the gate turns away the same in every frame, and a tab the debugger let go of while idle has these rules alone for as long as
 * it is let go of.
 */
export function networkRules(tabIds: readonly number[], hosts: ReadonlySet<string> = syloHosts()): NetworkRule[] {
  if (tabIds.length === 0) {
    return [];
  }
  const condition = { tabIds: [...tabIds], resourceTypes: ["main_frame" as const, "sub_frame" as const] };
  // (production's and staging's are in whatever set is given: the guard refuses them in every build)
  const sylo = new Set([...syloHosts(), ...hosts]);
  return [
    { id: BLOCK_RULE, priority: 1, action: { type: "block" }, condition },
    { id: PUBLIC_RULE, priority: 2, action: { type: "allow" }, condition: { ...condition, regexFilter: PUBLIC_PATTERN, isUrlFilterCaseSensitive: false } },
    { id: LOCAL_RULE, priority: 3, action: { type: "block" }, condition: { ...condition, regexFilter: LOCAL_PATTERN, isUrlFilterCaseSensitive: false } },
    { id: SYLO_RULE, priority: 4, action: { type: "block" }, condition: { ...condition, regexFilter: syloPattern(sylo), isUrlFilterCaseSensitive: false } },
  ];
}
