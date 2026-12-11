// The Slack gateway's install record (the Slack agent gateway spec, 2.2): `api.slack_installs` holds each workspace's sealed bot token beside its
// ids, and `api.slack_install_states` the install flow's single-use states. The backend never sees a token's plaintext: the edge seals it under
// its own key with the team id as associated data before it is sent, and opens it only as that team. A reinstall replaces its own workspace's row
// and no other; an uninstall deletes it.

import { putSlackInstallBodySchema, putSlackStateBodySchema } from "@sylo/protocol/api/routes";
import type pg from "pg";
import * as z from "zod";
import { ok, refusal } from "./answers.ts";
import type { SlackHandler } from "./pipeline.ts";

export type SlackInstallBody = z.infer<typeof putSlackInstallBodySchema>;

export interface SlackInstallRecord extends SlackInstallBody {
  readonly team_id: string;
  readonly installed_at: number;
}

const TEAM = /^T[A-Z0-9]{2,20}$/u;

const row = z.strictObject({
  team_id: z.string(),
  team_name: z.string(),
  app_id: z.string(),
  bot_user_id: z.string(),
  bot_token_ct: z.string(),
  scopes: z.array(z.string()),
  installed_at: z.coerce.number().int(),
});

/** Stores a workspace's install under its own team id, replacing that workspace's row and no other. */
export async function putSlackInstall(db: Pick<pg.Pool, "query">, teamId: string, body: SlackInstallBody, now: number): Promise<void> {
  if (!TEAM.test(teamId)) {
    throw new RangeError("not a Slack team id");
  }
  await db.query(
    `INSERT INTO api.slack_installs (team_id, team_name, app_id, bot_user_id, bot_token_ct, scopes, installed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (team_id) DO UPDATE SET team_name = EXCLUDED.team_name, app_id = EXCLUDED.app_id, bot_user_id = EXCLUDED.bot_user_id,
       bot_token_ct = EXCLUDED.bot_token_ct, scopes = EXCLUDED.scopes, installed_at = EXCLUDED.installed_at`,
    [teamId, body.team_name, body.app_id, body.bot_user_id, body.bot_token_ct, body.scopes, now],
  );
}

export async function getSlackInstall(db: Pick<pg.Pool, "query">, teamId: string): Promise<SlackInstallRecord | undefined> {
  const { rows } = await db.query("SELECT * FROM api.slack_installs WHERE team_id = $1", [teamId]);
  return rows[0] === undefined ? undefined : row.parse(rows[0]);
}

/** Deletes a workspace's install; whether there was one. */
export async function deleteSlackInstall(db: Pick<pg.Pool, "query">, teamId: string): Promise<boolean> {
  const { rowCount } = await db.query("DELETE FROM api.slack_installs WHERE team_id = $1", [teamId]);
  return (rowCount ?? 0) > 0;
}

export async function issueSlackState(db: Pick<pg.Pool, "query">, hash: string, expiresAt: number): Promise<void> {
  await db.query("INSERT INTO api.slack_install_states (state_hash, expires_at) VALUES ($1, $2)", [hash, expiresAt]);
}

/** True once for a state that has not expired: the delete is the take, so two callbacks with one state cannot both win. */
export async function takeSlackState(db: Pick<pg.Pool, "query">, hash: string, now: number): Promise<boolean> {
  const { rows } = await db.query("DELETE FROM api.slack_install_states WHERE state_hash = $1 RETURNING expires_at", [hash]);
  return rows[0] !== undefined && Number(rows[0].expires_at) > now;
}

/** Drops the states nobody came back with. */
export async function sweepSlackStates(db: Pick<pg.Pool, "query">, now: number): Promise<number> {
  const { rowCount } = await db.query("DELETE FROM api.slack_install_states WHERE expires_at <= $1", [now]);
  return rowCount ?? 0;
}

/** How long an install state may be good for (rule 218): the edge's ten minutes, with no room to ask for longer. */
export const SLACK_STATE_MAX_MS = 10 * 60_000;

const teamOf = (params: Readonly<Record<string, string | number>>): string => String(params.team);

/**
 * The Slack gateway's routes (rules 216 to 218). A Slack request acts for no account: these read and write the install rows and states they name and
 * nothing else, and the team and state in a path are untrusted text that only ever key a row (the schema checks their shape before a handler runs).
 */
export function slackHandlers(pool: pg.Pool): Record<string, SlackHandler> {
  return {
    put_slack_install: async ({ params, body, now }) => {
      await putSlackInstall(pool, teamOf(params), putSlackInstallBodySchema.parse(body), now);
      return ok({});
    },
    get_slack_install: async ({ params }) => {
      const found = await getSlackInstall(pool, teamOf(params));
      if (found === undefined) {
        return ok({});
      }
      const { team_id: _team, ...install } = found;
      return ok({ install });
    },
    delete_slack_install: async ({ params }) => ok({ removed: await deleteSlackInstall(pool, teamOf(params)) }),
    put_slack_state: async ({ params, body, now }) => {
      const { expires_at: expiresAt } = putSlackStateBodySchema.parse(body);
      if (expiresAt > now + SLACK_STATE_MAX_MS) {
        return refusal("invalid_request");
      }
      await issueSlackState(pool, String(params.state), expiresAt);
      return ok({});
    },
    take_slack_state: async ({ params, now }) => ok({ taken: await takeSlackState(pool, String(params.state), now) }),
  };
}
