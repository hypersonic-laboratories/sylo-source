// The Slack gateway's links (the Slack agent gateway spec, 2.6; backend rule 219): `api.slack_links` is the one way from a Slack identity to an account,
// and `api.slack_link_states` the flow that makes a row.
// - The signed-in device asks for a single-use state (ten minutes), bound to its account. The browser goes through Sign in with Slack at the edge, which
//   stores the Slack half under the state's hash: the workspace and person Slack's own verified ID token names, once.
// - The device then reads what Slack said and confirms. The row is written only then, only when both halves exist for the same unused state, and the
//   ids come from the Slack half and never from the device. Email, names and anything typed in Slack are never consulted.
// - The edge reads a link by its workspace and Slack user and nothing else; an uninstall deletes that workspace's links and no other's.

import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { postSlackLinkVerifyBodySchema, putSlackLinkHalfBodySchema } from "@sylo/protocol/api/routes";
import type pg from "pg";
import * as z from "zod";
import { ok, refusal } from "./answers.ts";
import type { RouteHandler, SlackHandler } from "./pipeline.ts";

type Queryable = Pick<pg.Pool, "query">;
export type SlackLinkHalf = z.infer<typeof putSlackLinkHalfBodySchema>;

/** How long a link state is good for: the install state's ten minutes. */
export const SLACK_LINK_STATE_MS = 10 * 60_000;
/** How many unexpired states one account may hold at once. */
export const SLACK_LINK_STATES_OPEN = 5;
/** Wrong codes a state takes before it is burned. */
export const SLACK_LINK_CODE_TRIES = 5;
const UNIQUE_VIOLATION = "23505";

const hashOf = (state: string): string => createHash("sha256").update(state).digest("base64url");
const codeHashOf = (stateHash: string, code: string): string => createHash("sha256").update(`${stateHash}:${code}`).digest("base64url");
const teamOf = (params: Readonly<Record<string, string | number>>): string => String(params.team);

const stateRow = z.strictObject({
  team_id: z.string().nullable(),
  slack_user_id: z.string().nullable(),
  slack_name: z.string().nullable(),
  team_name: z.string().nullable(),
});
const linkRow = z.strictObject({ account: z.instanceof(Uint8Array), slack_name: z.string() });
const listedRow = z.strictObject({
  team_id: z.string(),
  team_name: z.string().nullable(),
  slack_user_id: z.string(),
  slack_name: z.string(),
  linked_at: z.coerce.number().int(),
});

/**
 * A new state for an account: the state and its one-time code (given once, to the device, which alone shows the code) and when they stop being good.
 * Undefined while the account holds too many open. Only the code's hash is kept.
 */
export async function issueLinkState(
  db: Queryable,
  userId: string,
  now: number,
): Promise<{ readonly state: string; readonly code: string; readonly expiresAt: number } | undefined> {
  await db.query("DELETE FROM api.slack_link_states WHERE user_id = $1 AND expires_at <= $2", [userId, now]);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM api.slack_link_states WHERE user_id = $1", [userId]);
  if (Number(rows[0]?.n) >= SLACK_LINK_STATES_OPEN) {
    return undefined;
  }
  const state = randomBytes(32).toString("base64url");
  const code = String(randomInt(0, 100_000_000)).padStart(8, "0");
  const expiresAt = now + SLACK_LINK_STATE_MS;
  const hash = hashOf(state);
  await db.query("INSERT INTO api.slack_link_states (state_hash, user_id, expires_at, code_hash) VALUES ($1, $2, $3, $4)", [
    hash,
    userId,
    expiresAt,
    codeHashOf(hash, code),
  ]);
  return { state, code, expiresAt };
}

/**
 * Checks the code typed into the edge's start page against a state's: `ok` marks the state verified; a wrong one counts, and the fifth burns the state
 * (deletes it, and answers `gone`); a state that is gone, expired or already verified is `gone`.
 */
export async function verifyLinkCode(db: Queryable, hash: string, code: string, now: number): Promise<"ok" | "wrong" | "gone"> {
  const { rows } = await db.query(
    "UPDATE api.slack_link_states SET attempts = attempts + 1 WHERE state_hash = $1 AND expires_at > $2 AND NOT verified AND attempts < $3 RETURNING code_hash, attempts",
    [hash, now, SLACK_LINK_CODE_TRIES],
  );
  const row = rows[0];
  if (row === undefined) {
    return "gone";
  }
  const given = Buffer.from(codeHashOf(hash, code));
  const stored = Buffer.from(String(row.code_hash));
  if (given.length === stored.length && timingSafeEqual(given, stored)) {
    await db.query("UPDATE api.slack_link_states SET verified = TRUE WHERE state_hash = $1", [hash]);
    return "ok";
  }
  if (Number(row.attempts) >= SLACK_LINK_CODE_TRIES) {
    await db.query("DELETE FROM api.slack_link_states WHERE state_hash = $1", [hash]);
    return "gone";
  }
  return "wrong";
}

/**
 * Stores the Slack half under a state's hash: true once, for a state whose code was verified, that has not expired and has no half yet. The state names the account;
 * nothing of the half names one.
 */
export async function putLinkHalf(db: Queryable, hash: string, half: SlackLinkHalf, now: number): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE api.slack_link_states SET team_id = $2, slack_user_id = $3, slack_name = $4, team_name = $5
     WHERE state_hash = $1 AND verified AND team_id IS NULL AND expires_at > $6`,
    [hash, half.team_id, half.slack_user_id, half.slack_name, half.team_name, now],
  );
  return (rowCount ?? 0) > 0;
}

/** What Slack said for an account's own state: undefined for a state that is not this account's, is spent or has expired. */
export async function readLinkState(db: Queryable, userId: string, state: string, now: number) {
  const { rows } = await db.query(
    "SELECT team_id, slack_user_id, slack_name, team_name FROM api.slack_link_states WHERE state_hash = $1 AND user_id = $2 AND expires_at > $3",
    [hashOf(state), userId, now],
  );
  return rows[0] === undefined ? undefined : stateRow.parse(rows[0]);
}

export type Confirmed =
  | { readonly linked: { readonly team_id: string; readonly slack_user_id: string; readonly slack_name: string } }
  | { readonly refused: "no_state" | "no_half" | "taken" };

/**
 * The confirm: the account's own state, verified and with Slack's half in it (an earlier confirm spends nothing), is spent (the delete is the take, so two confirms of one state cannot both win) and
 * the row is written. A Slack identity already linked to another account, or an account already linked to another identity in that workspace, writes
 * nothing: the person unlinks first.
 */
export async function confirmLink(pool: pg.Pool, userId: string, state: string, now: number): Promise<Confirmed> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      "DELETE FROM api.slack_link_states WHERE state_hash = $1 AND user_id = $2 AND expires_at > $3 AND verified AND team_id IS NOT NULL RETURNING team_id, slack_user_id, slack_name",
      [hashOf(state), userId, now],
    );
    const half = rows[0] === undefined ? undefined : stateRow.omit({ team_name: true }).parse(rows[0]);
    if (half === undefined || half.team_id === null || half.slack_user_id === null || half.slack_name === null) {
      await client.query("COMMIT");
      return { refused: half === undefined ? "no_state" : "no_half" };
    }
    const { team_id: teamId, slack_user_id: slackUser, slack_name: slackName } = half;
    const held = await client.query("SELECT user_id FROM api.slack_links WHERE (team_id = $1 AND slack_user_id = $2) OR (team_id = $1 AND user_id = $3)", [
      teamId,
      slackUser,
      userId,
    ]);
    // The same person confirming again (an identical row) is the link they already made; anything else held is a conflict.
    const same = await client.query("SELECT 1 FROM api.slack_links WHERE team_id = $1 AND slack_user_id = $2 AND user_id = $3", [teamId, slackUser, userId]);
    if (held.rows.length > 0 && same.rows.length === 0) {
      await client.query("COMMIT");
      return { refused: "taken" };
    }
    await client.query(
      `INSERT INTO api.slack_links (team_id, slack_user_id, user_id, slack_name, linked_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (team_id, slack_user_id) DO UPDATE SET slack_name = EXCLUDED.slack_name`,
      [teamId, slackUser, userId, slackName, now],
    );
    await client.query("COMMIT");
    return { linked: { team_id: teamId, slack_user_id: slackUser, slack_name: slackName } };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    // Two confirms for one identity at once: the second finds the row the first made.
    if (error instanceof Error && Reflect.get(error, "code") === UNIQUE_VIOLATION) {
      return { refused: "taken" };
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * The account a Slack identity is linked to (its id, b64u of 32 bytes), by the composite key alone: the only way from a Slack identity to an account.
 * An account that has not made its genesis yet has none to name, so it has no link to read.
 */
export async function getLink(
  db: Queryable,
  teamId: string,
  slackUser: string,
): Promise<{ readonly account: string; readonly slack_name: string } | undefined> {
  const { rows } = await db.query(
    `SELECT u.account, l.slack_name FROM api.slack_links l JOIN api.users u ON u.id = l.user_id
     WHERE l.team_id = $1 AND l.slack_user_id = $2 AND u.account IS NOT NULL`,
    [teamId, slackUser],
  );
  const row = rows[0] === undefined ? undefined : linkRow.parse(rows[0]);
  return row === undefined ? undefined : { account: Buffer.from(row.account).toString("base64url"), slack_name: row.slack_name };
}

/** Deletes every link of one workspace and no other; how many there were. */
export async function deleteLinksOfTeam(db: Queryable, teamId: string): Promise<number> {
  const { rowCount } = await db.query("DELETE FROM api.slack_links WHERE team_id = $1", [teamId]);
  return rowCount ?? 0;
}

/** An account's own links, with each workspace's name while it is installed. */
export async function listLinks(db: Queryable, userId: string) {
  const { rows } = await db.query(
    `SELECT l.team_id, i.team_name, l.slack_user_id, l.slack_name, l.linked_at FROM api.slack_links l
     LEFT JOIN api.slack_installs i ON i.team_id = l.team_id WHERE l.user_id = $1 ORDER BY l.linked_at`,
    [userId],
  );
  return rows.map((row) => listedRow.parse(row));
}

/** Unlinks an account from one workspace: its own row only. */
export async function deleteLink(db: Queryable, userId: string, teamId: string): Promise<void> {
  await db.query("DELETE FROM api.slack_links WHERE user_id = $1 AND team_id = $2", [userId, teamId]);
}

/** How an account is named to the person about to type its code: a dev name as it is, an email with all but its first letter hidden. Nothing else of it. */
export function labelOf(email: string | null, devName: string | null): string {
  if (email === null) {
    return devName ?? "a Sylo account";
  }
  const at = email.lastIndexOf("@");
  return at < 1 ? "a Sylo account" : `${email.slice(0, 1)}***${email.slice(at)}`;
}

/**
 * The label of the account a live, unverified state is for, which the edge's start page shows before it asks for the code, so a person sent a link
 * sees whose account it would join. Only the label leaves: no id, no account, no email.
 */
export async function linkStateLabel(db: Queryable, hash: string, now: number): Promise<string | undefined> {
  const { rows } = await db.query(
    `SELECT u.email, u.dev_name FROM api.slack_link_states s JOIN api.users u ON u.id = s.user_id
     WHERE s.state_hash = $1 AND s.expires_at > $2 AND NOT s.verified AND s.attempts < $3`,
    [hash, now, SLACK_LINK_CODE_TRIES],
  );
  return rows[0] === undefined ? undefined : labelOf(rows[0].email ?? null, rows[0].dev_name ?? null);
}

/** Drops the states nobody confirmed. */
export async function sweepSlackLinkStates(db: Queryable, now: number): Promise<number> {
  const { rowCount } = await db.query("DELETE FROM api.slack_link_states WHERE expires_at <= $1", [now]);
  return rowCount ?? 0;
}

/** The edge's side of the link routes (rule 219): the slack class's. They name no account; the state's hash and the Slack ids only key rows. */
export function slackLinkEdgeHandlers(pool: pg.Pool): Record<string, SlackHandler> {
  return {
    get_slack_link_label: async ({ params, now }) => {
      const label = await linkStateLabel(pool, String(params.state), now);
      return ok(label === undefined ? {} : { label });
    },
    post_slack_link_verify: async ({ params, body, now }) => {
      const hash = String(params.state);
      const verdict = await verifyLinkCode(pool, hash, postSlackLinkVerifyBodySchema.parse(body).code, now);
      return ok({ verified: verdict === "ok", burned: verdict === "gone" });
    },
    put_slack_link_half: async ({ params, body, now }) =>
      ok({ stored: await putLinkHalf(pool, String(params.state), putSlackLinkHalfBodySchema.parse(body), now) }),
    get_slack_link: async ({ params }) => {
      const found = await getLink(pool, teamOf(params), String(params.slack_user));
      return ok(found === undefined ? {} : { link: found });
    },
    delete_slack_links: async ({ params }) => ok({ removed: await deleteLinksOfTeam(pool, teamOf(params)) }),
  };
}

/** The device's side (rule 219): the person's own routes, each acting for the account of the request and no other. */
export function slackLinkDeviceHandlers(pool: pg.Pool): Record<string, RouteHandler> {
  return {
    post_slack_link_state: async ({ user, now }) => {
      const issued = await issueLinkState(pool, user.id, now);
      return issued === undefined ? refusal("rate_limited") : ok({ state: issued.state, code: issued.code, expires_at: issued.expiresAt });
    },
    get_slack_link_state: async ({ user, params, now }) => {
      const found = await readLinkState(pool, user.id, String(params.state), now);
      if (found === undefined) {
        return refusal("wrong_state");
      }
      if (found.team_id === null || found.slack_user_id === null || found.slack_name === null) {
        return ok({ status: "waiting" });
      }
      return ok({
        status: "ready",
        team_id: found.team_id,
        slack_user_id: found.slack_user_id,
        slack_name: found.slack_name,
        ...(found.team_name === null || found.team_name === "" ? {} : { team_name: found.team_name }),
      });
    },
    post_slack_link_confirm: async ({ user, params, now }) => {
      const confirmed = await confirmLink(pool, user.id, String(params.state), now);
      return "linked" in confirmed ? ok(confirmed.linked) : refusal("wrong_state");
    },
    get_slack_links: async ({ user }) => ok({ links: await listLinks(pool, user.id) }),
    delete_slack_link: async ({ user, params }) => {
      await deleteLink(pool, user.id, teamOf(params));
      return ok({});
    },
  };
}
