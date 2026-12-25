// How often a redeemer's or an inviter's record is read while a link waits for it (the people spec, rule 51): at most once in `PERSON_READ_EVERY_MS` for
// one account, across app starts.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { LinksContext } from "./link-context.ts";

/** How often one person's record is read at most while a link with them waits: four times an hour. */
export const PERSON_READ_EVERY_MS = 900_000;

function readsKey(me: Uint8Array): string {
  return `sylo.people.reads.${encodeBase64url(me)}`;
}

async function readsOf(ctx: LinksContext, me: Uint8Array): Promise<Record<string, number>> {
  try {
    const value: unknown = JSON.parse((await ctx.store.get(readsKey(me))) ?? "{}");
    return typeof value === "object" && value !== null ? (value as Record<string, number>) : {};
  } catch {
    return {};
  }
}

/** Whether the record of someone a link waits for may be read again now: at most once in `PERSON_READ_EVERY_MS`, across app starts. */
export async function mayRead(ctx: LinksContext, me: Uint8Array, account: string): Promise<boolean> {
  const last = (await readsOf(ctx, me))[account];
  const now = ctx.now();
  return last === undefined || now < last || now - last >= PERSON_READ_EVERY_MS;
}

/** Notes that a link with `account` waits, so their record isn't read again for a while; notes older than a day go. */
export async function noteWait(ctx: LinksContext, me: Uint8Array, account: string): Promise<void> {
  const now = ctx.now();
  const reads = await readsOf(ctx, me);
  const last = reads[account];
  if (last !== undefined && now >= last && now - last < PERSON_READ_EVERY_MS) {
    // a pass that didn't read keeps the time of the read before it
    return;
  }
  const kept = Object.fromEntries(Object.entries(reads).filter(([, at]) => now - at < 86_400_000));
  await ctx.store.set(readsKey(me), JSON.stringify({ ...kept, [account]: now }));
}
