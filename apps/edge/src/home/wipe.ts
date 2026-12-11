// What a relay wipes once the computer took a move's tail (the home spec, rules 11 and 13; the client protocol, rule 960): every data table
// and key of the person's Sylo as the cloud kept it, and nothing a relay keeps. What stays is rule 13's list: the pinned chain and its cancel
// records, the relay's own records (the binding, the state, the mailbox, the manifests, the counts), the day's ledger, the week's Sparks and the plan,
// the HMACs of the refresh tokens our clients issued the account, the account's Composio user and the Composio accounts waiting for deletion, and
// what an earlier move back has yet to put back or set aside. All of it is content-free but the mailbox and those envelopes, which the relay can't open.
//
// The approvals' uses go with the tables (`approval_uses`, the calls desk's rows), so the storage's start (crypto objects spec, rule 79) moves to
// the wipe: an approval made before it is refused from then on, as after any loss of storage, and one already used can't be used again here. Left
// as it was, a restart would take the start as 0 (the owner is still known) and every unexpired approval would pass once more.
import { STORAGE_START_KEY } from "../approvals.ts";
import { COMPOSIO_USER_KEY } from "../connectors/composio/accounts.ts";
import { ISSUED_KEY_PREFIX } from "./issued.ts";

/** The tables a relay keeps: the chain, the cancel records, the mailbox, the Composio accounts a purge still has to delete, a move's tail
 * until the computer takes it (the home spec, rule 52), and its calls' endings held for the computer, envelope uses and stops' nonces (rule 13). */
export const RELAY_TABLES: readonly string[] = [
  "chain_heads",
  "cancel_records",
  "relay_mailbox",
  "composio_deletions",
  "relay_tail",
  "relay_call_endings",
  "relay_call_envelopes",
  "relay_call_stops",
] as const;
/**
 * What a Sylo back from a computer has yet to put back or set aside (./back.ts): sealed envelopes and content-free rows, this object's own, which no
 * package carries. A move to a computer waits for them (`CloudBack.unsettled`); a head that moves the Sylo anyway still leaves them here, for its
 * next return to the cloud to put back (rule 13).
 */
export const BACK_TABLES: readonly string[] = ["back_records", "back_blobs", "back_records_aside", "back_blobs_aside"] as const;
/**
 * The keys a relay keeps, by prefix or whole: its own, the ledger's, the Sparks' and the plan its gateway goes by, the HMACs of the refresh tokens
 * our clients issued the account, which its gateway renews (./issued.ts), and the Composio user.
 */
const KEPT_KEY_PREFIXES: readonly string[] = ["relay.", "account.", "sparks.", "plan.", ISSUED_KEY_PREFIX] as const;
const KEPT_KEYS: readonly string[] = [COMPOSIO_USER_KEY, "userId"] as const;

/** Wipes everything but what a relay keeps; answers how many tables and keys went, for a content-free log line. */
export function wipeAllButRelay(storage: DurableObjectStorage): { readonly tables: number; readonly keys: number } {
  const tables = storage.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table'")
    .toArray()
    .map((row) => String(row.name))
    // The runtime's own tables (`_cf_`) and SQLite's are never the person's, and can't be dropped.
    .filter((name) => !name.startsWith("_cf_") && !name.startsWith("sqlite_") && !RELAY_TABLES.includes(name) && !BACK_TABLES.includes(name));
  // One transaction, its foreign keys checked at its end: a table another one references (the turn queue's transcript) drops with it.
  storage.transactionSync(() => {
    storage.sql.exec("PRAGMA defer_foreign_keys = ON");
    for (const name of tables) {
      storage.sql.exec(`DROP TABLE IF EXISTS "${name.replaceAll('"', '""')}"`);
    }
  });
  let keys = 0;
  for (const [key] of storage.kv.list()) {
    if (!KEPT_KEYS.includes(key) && !KEPT_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      storage.kv.delete(key);
      keys += 1;
    }
  }
  storage.kv.put(STORAGE_START_KEY, Date.now());
  return { tables: tables.length, keys };
}
