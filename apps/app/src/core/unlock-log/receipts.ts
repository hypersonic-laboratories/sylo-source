// The key-release Worker's receipt chain compared with the Unlock Log (key release spec, rule 37; backend API spec, rule 74): every receipt
// from the first since the per-person object's storage began up to the head your Sylo lists must be in a `release` entry, and they must form
// a chain the core checks (crypto objects spec, rule 87). A receipt the log lacks is a release not yet logged, then, once this device has
// seen a head naming it for more than ten minutes, a release missing from the log.
import { type Checked, NO_KEY_SET } from "./core-reader.ts";
import type { DecodedReceipt, OpenedEntry, ReleaseCheck } from "./entries.ts";
import type { KeptLog, ReceiptHead, Restart } from "./keeper.ts";

/** How long a receipt the log lacks counts as not yet logged, from when a head naming it was first seen (provisional in the spec). */
export const NOT_YET_LOGGED_MS = 600_000;

/** Where the key-release Worker's chain stands, as `routines` lists it (client protocol, rule 116). */
export interface ReleasesHead {
  readonly since: number;
  readonly seq?: number;
  readonly id?: string;
}

/**
 * The log against the receipt chain: unknown until your Sylo lists where the chain stands; none signed since the per-person object's storage
 * began; every receipt up to the head logged; some not yet logged, or missing (their `seq`s); uncheckable, in a build that carries no key
 * set; or broken, with the core's code, or `head_mismatch` when the log's receipt at the head's `seq` isn't the head. `restarts` are the
 * times the chain started again that this device saw.
 */
export type ReleasesCheck =
  | { readonly state: "unknown"; readonly restarts: readonly Restart[] }
  | { readonly state: "none" | "uncheckable"; readonly since: number; readonly restarts: readonly Restart[] }
  | { readonly state: "matched"; readonly since: number; readonly head: ReceiptHead; readonly restarts: readonly Restart[] }
  | {
      readonly state: "pending" | "missing";
      readonly since: number;
      readonly head: ReceiptHead;
      readonly missing: readonly number[];
      readonly restarts: readonly Restart[];
    }
  | { readonly state: "broken"; readonly since: number; readonly code: string; readonly restarts: readonly Restart[] };

export interface ReleasesInput {
  readonly head: ReleasesHead | undefined;
  readonly entries: readonly OpenedEntry[];
  readonly kept: KeptLog;
  readonly now: number;
  readonly verify: (receipt: Uint8Array, previous: { readonly id: Uint8Array; readonly seq: number } | undefined) => Checked<{ readonly id: Uint8Array }>;
}

export interface ReleasesResult {
  readonly check: ReleasesCheck;
  /** How each `release` entry's receipt stands, by the entry's `seq`. */
  readonly entries: ReadonlyMap<number, ReleaseCheck>;
  /** The newest head of this chain the log is found to hold with every receipt before it, to keep. */
  readonly matched?: ReceiptHead;
}

export function checkReleases({ head, entries, kept, now, verify }: ReleasesInput): ReleasesResult {
  const checks = new Map<number, ReleaseCheck>();
  const restarts = kept.restarts;
  if (head === undefined) {
    return { check: { state: "unknown", restarts }, entries: checks };
  }
  const { since } = head;
  const current = currentChain(entries, since, checks);
  const chain = [...current.values()].sort((a, b) => a.receipt.seq - b.receipt.seq);
  let isUncheckable = false;
  const walked = walk(
    chain,
    head,
    (receipt, previous) => {
      const verified = verify(receipt, previous);
      isUncheckable ||= !verified.ok && verified.code === NO_KEY_SET;
      return verified;
    },
    checks,
  );
  // without the key-release Worker's keys no receipt is checked, so neither the chain nor what it lacks is told
  if (isUncheckable) {
    for (const { entry } of chain) {
      checks.set(entry, "uncheckable");
    }
    return { check: { state: "uncheckable", since, restarts }, entries: checks };
  }
  const top = topOf(chain, head);
  const missing = [...walked.missing];
  let broken = walked.broken;
  if (top !== undefined) {
    for (let seq = walked.expected; seq <= top.seq; seq += 1) {
      missing.push(seq);
    }
    if (!current.has(top.id) && chain.some(({ receipt }) => receipt.seq === top.seq)) {
      broken ??= "head_mismatch";
    }
  }
  const result = (check: ReleasesCheck): ReleasesResult => ({ check, entries: checks, ...(walked.matched === undefined ? {} : { matched: walked.matched }) });
  if (broken !== undefined) {
    return result({ state: "broken", since, code: broken, restarts });
  }
  if (top === undefined) {
    return result({ state: "none", since, restarts });
  }
  if (missing.length === 0) {
    return result({ state: "matched", since, head: top, restarts });
  }
  const late = missing.some((seq) => now - firstSeen(kept, seq, now) > NOT_YET_LOGGED_MS);
  return result({ state: late ? "missing" : "pending", since, head: top, missing, restarts });
}

type LoggedReceipt = { readonly entry: number; readonly receipt: DecodedReceipt };

/** The head your Sylo lists, the head it read last; a log already holding later receipts is measured against the newest of them. */
function topOf(chain: readonly LoggedReceipt[], head: ReleasesHead): ReceiptHead | undefined {
  const newest = chain.at(-1)?.receipt;
  if (head.seq === undefined || head.id === undefined || (newest !== undefined && newest.seq > head.seq)) {
    return newest === undefined ? undefined : { seq: newest.seq, id: newest.id };
  }
  return { seq: head.seq, id: head.id };
}

/** The receipts of the chain since `since`, each once, at its first entry: your Sylo logs a receipt again when the answer to its append was lost. */
function currentChain(entries: readonly OpenedEntry[], since: number, checks: Map<number, ReleaseCheck>): Map<string, LoggedReceipt> {
  const current = new Map<string, LoggedReceipt>();
  for (const entry of entries) {
    const receipt = entry.body?.receipt;
    if (receipt === undefined || receipt === "undecodable") {
      continue;
    }
    if (receipt.at < since) {
      checks.set(entry.seq, "before-restart");
    } else if (current.has(receipt.id)) {
      checks.set(entry.seq, "repeated");
    } else {
      current.set(receipt.id, { entry: entry.seq, receipt });
    }
  }
  return current;
}

/**
 * Checks the chain's receipts in order with the core: the `seq`s the log lacks between them, the first code a receipt fails with, the `seq`
 * after the last, and the newest receipt reached with every one before it.
 */
function walk(chain: readonly LoggedReceipt[], head: ReleasesHead, verify: ReleasesInput["verify"], checks: Map<number, ReleaseCheck>) {
  const missing: number[] = [];
  let broken: string | undefined;
  let expected = 1;
  let previous: { readonly id: Uint8Array; readonly seq: number } | undefined;
  let linked = true;
  let matched: ReceiptHead | undefined;
  for (const { entry, receipt } of chain) {
    if (receipt.seq < expected) {
      broken ??= "chain_broken";
      checks.set(entry, { code: "chain_broken" });
      continue;
    }
    for (let seq = expected; seq < receipt.seq; seq += 1) {
      missing.push(seq);
    }
    linked &&= receipt.seq === expected;
    const verified = verify(receipt.bytes, linked ? previous : standIn(receipt));
    expected = receipt.seq + 1;
    if (!verified.ok) {
      broken ??= verified.code;
      checks.set(entry, { code: verified.code });
      linked = false;
      previous = undefined;
      continue;
    }
    checks.set(entry, linked ? "verified" : "unlinked");
    previous = { id: verified.id, seq: receipt.seq };
    if (linked && (head.seq === undefined || receipt.seq <= head.seq)) {
      matched = { seq: receipt.seq, id: receipt.id };
    }
  }
  return { missing, broken, expected, matched };
}

/** After a gap, the receipt's own `prev` stands in for the one the log lacks: its signature and account are still the core's to check. */
function standIn(receipt: DecodedReceipt): { readonly id: Uint8Array; readonly seq: number } | undefined {
  return receipt.prev === undefined ? undefined : { id: receipt.prev, seq: receipt.seq - 1 };
}

/** When this device first saw a head reaching `seq`, or now when it never noted one. */
function firstSeen(kept: KeptLog, seq: number, now: number): number {
  return kept.heads.filter((seen) => seen.seq >= seq).reduce((earliest, seen) => Math.min(earliest, seen.at), now);
}

/**
 * What a head your Sylo lists changes in what is kept: a new storage start is a restart, with the last head matched before; a head past the
 * ones noted is noted with when it was first seen.
 */
export function noteHead(kept: KeptLog, head: ReleasesHead, now: number): KeptLog {
  let next = kept;
  if (kept.releases !== undefined && kept.releases.since !== head.since) {
    const matched = kept.releases.matched;
    const restart: Restart = { since: head.since, before: kept.releases.since, ...(matched === undefined ? {} : { matched }) };
    next = { ...next, restarts: [...next.restarts, restart], heads: [] };
  }
  if (next.releases?.since !== head.since) {
    next = { ...next, releases: { since: head.since } };
  }
  const highest = next.heads.reduce((top, seen) => Math.max(top, seen.seq), next.releases?.matched?.seq ?? 0);
  if (head.seq !== undefined && head.seq > highest) {
    next = { ...next, heads: [...next.heads, { seq: head.seq, at: now }] };
  }
  return next;
}

/** Keeps the newest head the log was found to match, and forgets when heads up to it were first seen. */
export function noteMatched(kept: KeptLog, since: number, matched: ReceiptHead | undefined): KeptLog {
  if (matched === undefined || kept.releases?.since !== since || (kept.releases.matched?.seq ?? 0) >= matched.seq) {
    return kept;
  }
  return { ...kept, releases: { since, matched }, heads: kept.heads.filter((seen) => seen.seq > matched.seq) };
}
