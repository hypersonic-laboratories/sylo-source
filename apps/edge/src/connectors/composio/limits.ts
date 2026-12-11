// The person's own caps on calls to Composio (connectors spec, rule 61), on top of the account's day of paid work and the week's Sparks (every
// request is booked at `COMPOSIO_PRICE_USD`, so those bound the cost): a minute's, so one person can't use up the organisation's shared rate
// limit. There is no count of data requests or Connect Links for a day. The minute lives in this object's memory and holds nothing of what was called.

/**
 * Composio requests a person's Sylo may make in any minute (provisional): Composio's limit is per organisation, shared by everyone. Kept as it
 * was, with the requests a command makes cut instead: a Gmail search is a list and one batch read of the headers of the messages listed (2, whatever
 * the count of rows; 12 at the worst, when a batch is refused and each of 10 rows is read alone); a count is 1 to 6 (the inbox, drafts, spam and trash totals are
 * 1, any other search a page of conversation ids, three at most, and a mailbox's unread too large to list three label reads more); a calendar list is 1 + one per calendar read, at most 9 for an account, and
 * over several accounts the sum: three accounts at their largest are 27, so two such lists fill the minute (a person's usual one or two
 * calendars on one or two accounts is 4 to 6); reading an event that isn't on the main calendar looks through the others.
 */
export const COMPOSIO_MINUTE_CAP = 60;
/**
 * What an action costs in Composio requests (the price list, held by `mail-cost.test.ts` in packages/cli), each booked at `COMPOSIO_PRICE_USD`
 * and counted in the minute above:
 *
 * - `sylo mail search`: 2 (the list, then one batch for the headers of every row, up to 10), per account searched; a batch Gmail refuses falls back to
 *   a request for each row it did not answer, 12 at the worst (connectors spec, rule 57).
 * - `sylo mail count`: 1 for the inbox, drafts, spam, trash (one label read) and for a count of up to 500 conversations; up to 3 pages, or 3 label
 *   reads for a large unread count, at the most 6 when every page is answered; `--senders` adds one batch for each 15 of the newest 30 conversations.
 * - `sylo mail read`, a draft, a send: 1 each (a reply, drafted or sent, reads the message first: 2).
 * - `sylo calendar list`: 1 + one for each calendar read, so 2 for a Google account with one calendar, at most 9 for an account; the sum over accounts.
 * - A tool of `sylo app` (Notion, GitHub, Drive and the rest): 1 each, except `slack.channels`, which reads a page of 500 conversations at a time and goes on
 *   by Slack's cursor: 1 for a workspace of up to 500 conversations, 8 at the most.
 */
const MINUTE_MS = 60_000;

/** The part of a Durable Object's synchronous storage the day is kept in. */
export interface DayStore {
  get(key: string): unknown;
  put(key: string, value: unknown): void;
}

export class ComposioLimits {
  readonly #now: () => number;
  /** When each request of the last minute left. */
  #minute: number[] = [];

  /** `kv` is unread: no count is kept for a day. */
  constructor(_kv: DayStore | undefined, now: () => number) {
    this.#now = now;
  }

  /** What stops another data request now, if anything: the minute's cap. */
  refusal(): "minute" | undefined {
    const now = this.#now();
    this.#minute = this.#minute.filter((at) => now - at < MINUTE_MS);
    return this.#minute.length >= COMPOSIO_MINUTE_CAP ? "minute" : undefined;
  }

  /**
   * What stops a request of connecting an account (a Connect Link, or the read that names the account it made), which no account's day
   * may hold up: the minute's cap, which keeps the organisation's shared rate limit whole.
   */
  setupRefusal(_link: boolean): "minute" | undefined {
    const now = this.#now();
    this.#minute = this.#minute.filter((at) => now - at < MINUTE_MS);
    return this.#minute.length >= COMPOSIO_MINUTE_CAP ? "minute" : undefined;
  }

  /** Counts a request that is about to leave, in the minute. */
  count(): void {
    this.#minute.push(this.#now());
  }
}
