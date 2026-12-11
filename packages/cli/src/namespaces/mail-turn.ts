// The rows `sylo mail` has read in a turn (in memory, with the turn's `ctx.connectors`, never shared between people), so a search that meets the
// same message asks Gmail nothing for it. Lists are never kept: a list changes as mail arrives, a message's sender, subject and date do not.
import type { ConnectedAccount, SyloContext } from "../context.ts";
import type { MailClient, MessageSummary } from "./mail-client.ts";

const turns = new WeakMap<object, Map<string, Promise<MessageSummary | undefined>>>();

/** The rows of `ids`, each read once in a turn, and those not yet read together in one request: a later search is given the rows an earlier one read. */
export async function rowsIn(
  ctx: SyloContext,
  account: ConnectedAccount,
  staged: NonNullable<MailClient["staged"]>,
  ids: readonly string[],
  signal: AbortSignal,
): Promise<(MessageSummary | undefined)[]> {
  const rows = turns.get(ctx.connectors) ?? new Map<string, Promise<MessageSummary | undefined>>();
  turns.set(ctx.connectors, rows);
  const key = (id: string): string => `${account.id}\n${id}`;
  const missing = ids.filter((id, at) => !rows.has(key(id)) && ids.indexOf(id) === at);
  if (missing.length > 0) {
    const read = staged.rows(account, missing, signal);
    for (const [at, id] of missing.entries()) {
      rows.set(
        key(id),
        read.then((all) => all[at]),
      );
    }
    // A read that failed is not kept, so the next search asks again.
    read.catch(() => {
      for (const id of missing) {
        rows.delete(key(id));
      }
    });
  }
  return Promise.all(ids.map((id) => rows.get(key(id)) ?? staged.rows(account, [id], signal).then((all) => all[0])));
}
