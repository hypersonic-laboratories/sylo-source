// The plan a person is on (docs/specs/backend-api/v1.md, rule 174). It is not the person's data: it opens no record and no blob, so it takes no intent,
// no Unlock Log entry and no read budget, and a Sylo can read it with nobody connected. No route writes it.
import { ACCOUNT_PLANS } from "@sylo/protocol/api/rules";
import type pg from "pg";
import * as z from "zod";
import { ok } from "./answers.ts";
import type { RouteHandler } from "./pipeline.ts";

const planRow = z.strictObject({ plan: z.enum(ACCOUNT_PLANS) });

/** `get_plan` (rule 174): the plan of the user the request acts for; no request names another. */
export function getPlan(pool: Pick<pg.Pool, "query">): RouteHandler {
  return async ({ user }) => {
    const { rows } = await pool.query("SELECT plan FROM api.users WHERE id = $1", [user.id]);
    return ok(planRow.parse(rows[0]));
  };
}
