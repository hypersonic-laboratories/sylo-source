// Where the devices' own diagnostic log is kept (client protocol, rules 809 to 814): one sealed record for each entry a device sent, its words
// content-free but for a `detail` the person let in, always on. Every store implements it, the sealed one for an account and the plaintext one
// for local development. A store keeps an entry for `CLIENT_LOG_DAYS` days, at most `MAX_CLIENT_LOG_ENTRIES` of them and at most
// `MAX_CLIENT_LOG_BYTES` of them all, the oldest dropped first. What a store keeps in the clear is content-free: a number, a time and a size.
import { CLIENT_LOG_DAYS, type ClientLogRecord, clientLogRecordSchema, MAX_CLIENT_LOG_BYTES, MAX_CLIENT_LOG_ENTRIES } from "@sylo/protocol/client/client-log";

export { CLIENT_LOG_DAYS, MAX_CLIENT_LOG_BYTES, MAX_CLIENT_LOG_ENTRIES };

/** How long an entry is kept, in milliseconds. */
export const CLIENT_LOG_AGE_MS = CLIENT_LOG_DAYS * 24 * 60 * 60_000;

/** An entry as the server keeps it, before the log gives it its number. */
export type KeptClientLog = Omit<ClientLogRecord, "seq">;

/** What an entry counts against the log's bytes (rule 809): the UTF-8 length of the entry as a page lists it. */
export function clientLogBytes(entry: KeptClientLog, seq: number): number {
  return new TextEncoder().encode(JSON.stringify({ ...entry, seq })).length;
}

/** The entry as a page lists it, or undefined for one that isn't (a row of another version): such a row is never sent. */
export function clientLogRecordOf(value: unknown): ClientLogRecord | undefined {
  const parsed = clientLogRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export interface ClientLogStore {
  /** Keeps the entries as the next ones of the log, in order, and drops what is past its age or its caps. How many it kept. */
  append(entries: readonly KeptClientLog[], now: number): Promise<number>;
  /**
   * Up to `limit` entries newest first, those below number `before` (the newest when absent) and kept at `since` or after, and whether older
   * ones remain within `since`. Needs the key.
   */
  page(
    before: number | undefined,
    since: number | undefined,
    limit: number,
    now: number,
  ): Promise<{ readonly entries: readonly ClientLogRecord[]; readonly more: boolean }>;
  /** How many entries the log holds, and their bytes. */
  usage(): Promise<{ readonly count: number; readonly bytes: number }>;
}
