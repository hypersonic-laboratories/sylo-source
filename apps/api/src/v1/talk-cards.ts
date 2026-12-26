// Talk cards (docs/specs/backend-api/v1.md, rule 236; docs/specs/chats/v1.md): the public card that says which keys an account's chats with
// other people are sealed to, checked by the crypto core against the stored chain before it is stored. The backend holds no key and no secret
// of one, and no contact relies on these checks: each checks the card it is served itself (crypto objects rule 376). `get_person` serves the
// newest one (person-record.ts, rule 237). Every rule here is the same in lab and in the default mode.
import { PERSON_LIMITS } from "@sylo/protocol/api/routes";
import type pg from "pg";
import * as z from "zod";
import { type Deployment, isLenient } from "../config.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import type { ChainCache, StoredChain } from "./chains.ts";
import { dayStart, hasLine, sameBytes } from "./person-record.ts";
import type { RouteHandler } from "./pipeline.ts";
import { asUser, withChain } from "./transaction.ts";

const talkRow = z.strictObject({ n: z.int(), card: z.instanceof(Uint8Array), stored: z.int() });

export interface TalkDeps {
  readonly pool: pg.Pool;
  readonly chains: ChainCache;
  readonly deployment: Deployment;
}

/**
 * `put_talk_card` (rule 236): the account's talk card, checked against its stored chain while the account's row is held. Closed on every
 * deployment held as `production` is, a standalone one too (rule 228), before anything is read.
 */
export function putTalkCard(deps: TalkDeps): RouteHandler {
  return ({ user, body, now }) => {
    if (!isLenient(deps.deployment)) {
      return Promise.resolve(refusal("card_refused", "closed"));
    }
    const { card } = z.strictObject({ card: z.instanceof(Uint8Array) }).parse(body);
    return asUser(deps.pool, user.id, (client) =>
      withChain(deps.chains, client, user.id, (chain) => takeTalkCard(client, chain, { userId: user.id, bytes: card, now })),
    );
  };
}

// Rule 236's steps 1 to 5 and the store, in the transaction holding the account's row. What it reads is by the chain's count of rotations,
// which only a rotation changes, so a new identity counts its day and numbers its cards from the start.
async function takeTalkCard(
  client: pg.PoolClient,
  chain: StoredChain,
  sent: { readonly userId: string; readonly bytes: Uint8Array; readonly now: number },
): Promise<Answer> {
  const { userId, bytes, now } = sent;
  const { rotations } = chain.lineState();
  const today = await client.query("SELECT count(*)::int AS n FROM api.talk_cards WHERE user_id = $1 AND stored >= $2 AND rotations = $3", [
    userId,
    dayStart(now),
    rotations,
  ]);
  if (Number(today.rows[0]?.n ?? 0) >= PERSON_LIMITS.talkCardsPerDay) {
    return refusal("rate_limited");
  }
  if (!(await hasLine(client, userId))) {
    return refusal("card_refused", "no_line");
  }
  const verified = chain.verifyOwnTalkCard(bytes);
  if (!verified.ok) {
    return refusal("card_refused", verified.code);
  }
  const { n } = verified;
  const held = await client.query("SELECT n, card, stored FROM api.talk_cards WHERE user_id = $1 AND rotations = $2 ORDER BY n DESC LIMIT 1", [
    userId,
    rotations,
  ]);
  const newest = held.rows.length === 0 ? undefined : talkRow.parse(held.rows[0]);
  if (newest !== undefined && newest.n === n) {
    return sameBytes(newest.card, bytes) ? ok({ rotations, n, at: newest.stored }) : refusal("card_refused", "card_taken");
  }
  if (newest !== undefined && newest.n > n) {
    return refusal("card_refused", "stale_card");
  }
  if (n !== (newest?.n ?? 0) + 1) {
    return refusal("card_refused", "not_next");
  }
  await client.query("UPDATE api.talk_cards SET replaced = $2 WHERE user_id = $1 AND replaced IS NULL", [userId, now]);
  await client.query("INSERT INTO api.talk_cards (user_id, rotations, n, card, stored) VALUES ($1, $2, $3, $4, $5)", [userId, rotations, n, bytes, now]);
  return ok({ rotations, n, at: now });
}
