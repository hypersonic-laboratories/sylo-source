// What a relay wipes once the computer took a move's tail (the home spec, rules 11 and 13; the client protocol, rule 960): every data table
// and key of the person's Sylo as the cloud kept it, and nothing a relay keeps. What stays is rule 13's list: the pinned chain and its cancel
// records, the relay's own records (the binding, the state, the mailbox, the manifests, the counts), the day's ledger, the week's Sparks and the plan,
// the HMACs of the refresh tokens our clients issued the account, what the account's purge deletes elsewhere (its Composio user, the Composio accounts
// waiting for deletion, what names the person's voice clones at the line), what an earlier move back has yet to put back or set aside, and what the route
// between two people's Sylos is answered by: the blocked, muted and contacts lists, the ids taken, the counts, and the envelopes other people's Sylos
// left, whose senders were told they are held. All of it is content-free but the mailbox and those envelopes, which the relay can't open.
//
// The object goes on after the wipe, and what it holds in memory made its tables when the object started: the calls it runs for the computer, the
// route between two people's Sylos, the voice clones an account's purge asks after. So each table that goes is made again in the same transaction
// from its own statement in the storage, as the next start would make it, and nothing that lives on is ever without its own.
//
// The approvals' uses go with the tables (`approval_uses`, the calls desk's rows), so the storage's start (crypto objects spec, rule 79) moves to
// the wipe: an approval made before it is refused from then on, as after any loss of storage, and one already used can't be used again here. Left
// as it was, a restart would take the start as 0 (the owner is still known) and every unexpired approval would pass once more.
import { STORAGE_START_KEY } from "../approvals.ts";
import { nameClone, RELAY_VOICE_TABLES } from "../call-voice.ts";
import { OWN_CHAT_KEY_PREFIX, OWN_CHAT_TABLES } from "../chat/own-store.ts";
import { COMPOSIO_USER_KEY } from "../connectors/composio/accounts.ts";
import { RELAY_PEER_TABLES } from "../peer-store.ts";
import { RELAY_PEER_KEYS } from "../peers.ts";
import { ISSUED_KEY_PREFIX } from "./issued.ts";

/** The tables a relay keeps: the chain, the cancel records, the mailbox, the Composio accounts and the voice clones a purge still has to delete, a
 * move's tail until the computer takes it (the home spec, rule 52), its calls' endings held for the computer, envelope uses and stops' nonces, what
 * it answers the route between two people's Sylos by, the peer line among it (rule 13), and the person's list of chats, which their devices ask
 * this object for wherever the Sylo lives (rule 79). */
export const RELAY_TABLES: readonly string[] = Object.freeze([
  "chain_heads",
  "cancel_records",
  "relay_mailbox",
  "composio_deletions",
  "relay_tail",
  "relay_call_endings",
  "relay_call_envelopes",
  "relay_call_stops",
  ...RELAY_VOICE_TABLES,
  ...RELAY_PEER_TABLES,
  ...OWN_CHAT_TABLES,
]);
/**
 * What a Sylo back from a computer has yet to put back or set aside (./back.ts): sealed envelopes and content-free rows, this object's own, which no
 * package carries. A move to a computer waits for them (`CloudBack.unsettled`); a head that moves the Sylo anyway still leaves them here, for its
 * next return to the cloud to put back (rule 13).
 */
export const BACK_TABLES: readonly string[] = ["back_records", "back_blobs", "back_records_aside", "back_blobs_aside"] as const;
/**
 * The keys a relay keeps, by prefix or whole: its own, the ledger's, the Sparks' and the plan its gateway goes by, the HMACs of the refresh tokens
 * our clients issued the account, which its gateway renews (./issued.ts), the Composio user, and what the route between two people's Sylos counts.
 */
const KEPT_KEY_PREFIXES: readonly string[] = Object.freeze(["relay.", "account.", "sparks.", "plan.", ISSUED_KEY_PREFIX, OWN_CHAT_KEY_PREFIX]);
const KEPT_KEYS: readonly string[] = [COMPOSIO_USER_KEY, "userId", ...RELAY_PEER_KEYS] as const;

/** Wipes everything but what a relay keeps; answers how many tables and keys were emptied or went, for a content-free log line. */
export function wipeAllButRelay(storage: DurableObjectStorage): { readonly tables: number; readonly keys: number } {
  const { kv, sql } = storage;
  // Tables before the indexes over them. An index SQLite makes by itself has no statement and comes with its table.
  const wiped = sql
    .exec("SELECT type, tbl_name, sql FROM sqlite_master WHERE type IN ('table', 'index') AND sql IS NOT NULL ORDER BY type DESC, name")
    .toArray()
    .map((row) => ({ isTable: row.type === "table", table: String(row.tbl_name), statement: String(row.sql) }))
    // The runtime's own tables (`_cf_`) and SQLite's are never the person's, and can't be dropped.
    .filter(({ table }) => !table.startsWith("_cf_") && !table.startsWith("sqlite_") && !RELAY_TABLES.includes(table) && !BACK_TABLES.includes(table));
  const tables = wiped.filter(({ isTable }) => isTable);
  // One transaction, its foreign keys checked at its end: a table another one references (the turn queue's transcript) drops with it.
  storage.transactionSync(() => {
    sql.exec("PRAGMA defer_foreign_keys = ON");
    if (tables.some(({ table }) => table === "call_voice")) {
      nameClone(sql, Date.now());
    }
    for (const { table } of tables) {
      sql.exec(`DROP TABLE "${table.replaceAll('"', '""')}"`);
    }
    for (const { statement } of wiped) {
      sql.exec(statement);
    }
  });
  let keys = 0;
  for (const [key] of kv.list()) {
    if (!KEPT_KEYS.includes(key) && !KEPT_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      kv.delete(key);
      keys += 1;
    }
  }
  kv.put(STORAGE_START_KEY, Date.now());
  return { tables: tables.length, keys };
}
