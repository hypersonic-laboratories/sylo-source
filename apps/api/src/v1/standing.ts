// Standing, the terms record and the AI consent record (docs/specs/backend-api/v1.md, rules 184, 185, 220 and 221; docs/specs/people/v1.md, rules 13
// to 15): whether an account is
// restricted and why, its newest warning within 90 days, and the newest Terms version it accepted, a date and no word of the Terms. Only the
// account itself reads its standing in this version. A restriction makes the invite routes refuse it, and so does a terms record below the
// multiplayer terms version the deployment names, or none, or a deployment that names none: `standingRefusal` is that check, for those routes.
// A legal step and other people's protection, so the same in lab and in the default mode.
import type { ApiErrorCode } from "@sylo/protocol/api/routes";
import type pg from "pg";
import * as z from "zod";
import { deleteInBatches } from "../db/sweep.ts";
import { ok, refusal } from "./answers.ts";
import type { RouteHandler } from "./pipeline.ts";
import { asUser } from "./transaction.ts";

type Queryable = Pick<pg.Pool, "query">;

const DAY_MS = 86_400_000;
/** How long a warning is kept, and counted in an account's standing (the people spec, rule 13). */
export const WARNING_KEEP_MS = 90 * DAY_MS;

const restrictionRow = z.strictObject({ reason: z.string(), at: z.int() });
const termsRow = z.strictObject({ version: z.string(), at: z.int() });

/** An account's standing as the backend holds it (the people spec, rule 13). */
export interface Standing {
  readonly restriction: { readonly reason: string; readonly at: number } | undefined;
  readonly warning: { readonly reason: string; readonly at: number } | undefined;
  readonly terms: { readonly version: string; readonly at: number } | undefined;
  /** The newest version of the iPhone app's disclosure of what is sent to the AI services that the account said yes to (rule 220). */
  readonly aiConsent: { readonly version: string; readonly at: number } | undefined;
}

/**
 * The user's standing now: the restriction, the newest warning within 90 days, and the terms record. One read after another, so `db` may be a
 * transaction's client, which takes one query at a time.
 */
export async function standingOf(db: Queryable, userId: string, now: number): Promise<Standing> {
  const restriction = await db.query("SELECT reason, at FROM api.restrictions WHERE user_id = $1", [userId]);
  const warning = await db.query("SELECT reason, at FROM api.warnings WHERE user_id = $1 AND at > $2 ORDER BY at DESC LIMIT 1", [
    userId,
    now - WARNING_KEEP_MS,
  ]);
  const terms = await db.query("SELECT version, at FROM api.terms WHERE user_id = $1", [userId]);
  const aiConsent = await db.query("SELECT version, at FROM api.ai_consent WHERE user_id = $1", [userId]);
  return {
    restriction: restriction.rows.length === 0 ? undefined : restrictionRow.parse(restriction.rows[0]),
    warning: warning.rows.length === 0 ? undefined : restrictionRow.parse(warning.rows[0]),
    terms: terms.rows.length === 0 ? undefined : termsRow.parse(terms.rows[0]),
    aiConsent: aiConsent.rows.length === 0 ? undefined : termsRow.parse(aiConsent.rows[0]),
  };
}

/**
 * `get_standing` (rule 184): the user's own standing, and the multiplayer terms version the deployment names, if it names one. The AI consent
 * record is never answered for the deployment's review address (`REVIEW_LOGIN`), so the store's reviewers meet the screen on every device.
 */
export function getStanding(pool: pg.Pool, required: string | undefined, reviewEmail?: string): RouteHandler {
  return async ({ user, now }) => {
    const standing = await standingOf(pool, user.id, now);
    const aiConsent = standing.aiConsent !== undefined && !(await isReviewer(pool, user.id, reviewEmail)) ? standing.aiConsent : undefined;
    return ok({
      restricted: standing.restriction !== undefined,
      ...(standing.restriction === undefined ? {} : { reason: standing.restriction.reason }),
      ...(standing.warning === undefined ? {} : { warning: standing.warning }),
      ...(standing.terms === undefined ? {} : { terms: standing.terms }),
      ...(required === undefined ? {} : { required }),
      ...(aiConsent === undefined ? {} : { ai_consent: aiConsent }),
    });
  };
}

/** Whether the user signs in with the deployment's review address. */
async function isReviewer(db: Queryable, userId: string, reviewEmail: string | undefined): Promise<boolean> {
  if (reviewEmail === undefined) {
    return false;
  }
  const { rows } = await db.query("SELECT email FROM api.users WHERE id = $1", [userId]);
  return (rows[0] as { email?: unknown } | undefined)?.email === reviewEmail;
}

/**
 * `put_terms` (rule 185): refuses a version later than both the multiplayer terms version the deployment names and the day it is now in UTC
 * (the later of the two caps it; the day alone where the deployment names none), so Terms published after the named version are taken from
 * the day they apply, and no record can be dated ahead to meet a version the deployment names later. Otherwise records `version` and the time
 * when none is recorded or `version` is later, in the transaction holding the user's row, and answers the record as it stands after. A version
 * written `YYYY-MM-DD` orders as its text does.
 */
export function putTerms(pool: pg.Pool, required: string | undefined): RouteHandler {
  return ({ user, body, now }) => {
    const { version } = z.strictObject({ version: z.string() }).parse(body);
    const today = new Date(now).toISOString().slice(0, 10);
    const latest = required !== undefined && required > today ? required : today;
    if (version > latest) {
      return Promise.resolve(refusal("invalid_request"));
    }
    return asUser(pool, user.id, async (client) => {
      await client.query(
        "INSERT INTO api.terms (user_id, version, at) VALUES ($1, $2, $3) " +
          "ON CONFLICT (user_id) DO UPDATE SET version = EXCLUDED.version, at = EXCLUDED.at WHERE api.terms.version < EXCLUDED.version",
        [user.id, version, now],
      );
      const { rows } = await client.query("SELECT version, at FROM api.terms WHERE user_id = $1", [user.id]);
      return ok(termsRow.parse(rows[0]));
    });
  };
}

/**
 * `put_ai_consent` (rule 220): refuses a version later than the day it is now in UTC, so no record is dated ahead of the disclosure it answers.
 * Otherwise records `version` and the time when none is recorded or `version` is later, in the transaction holding the user's row, and answers the
 * record as it stands after. A version written `YYYY-MM-DD` orders as its text does.
 */
export function putAiConsent(pool: pg.Pool): RouteHandler {
  return ({ user, body, now }) => {
    const { version } = z.strictObject({ version: z.string() }).parse(body);
    if (version > new Date(now).toISOString().slice(0, 10)) {
      return Promise.resolve(refusal("invalid_request"));
    }
    return asUser(pool, user.id, async (client) => {
      await client.query(
        "INSERT INTO api.ai_consent (user_id, version, at) VALUES ($1, $2, $3) " +
          "ON CONFLICT (user_id) DO UPDATE SET version = EXCLUDED.version, at = EXCLUDED.at WHERE api.ai_consent.version < EXCLUDED.version",
        [user.id, version, now],
      );
      const { rows } = await client.query("SELECT version, at FROM api.ai_consent WHERE user_id = $1", [user.id]);
      return ok(termsRow.parse(rows[0]));
    });
  };
}

/** `delete_ai_consent` (rule 221): the person withdrew their yes; the record goes, and it answers alike whether there was one. */
export function deleteAiConsent(pool: pg.Pool): RouteHandler {
  return ({ user }) =>
    asUser(pool, user.id, async (client) => {
      await client.query("DELETE FROM api.ai_consent WHERE user_id = $1", [user.id]);
      return ok({});
    });
}

/**
 * What the invite routes refuse an account for before anything of the invite (rules 186 and 188, steps 1 and 2; the people spec, rules 13 and
 * 15): restricted, then a terms record below the multiplayer terms version, or none, or a deployment that names none. Undefined when neither.
 */
export function standingRefusal(standing: Standing, required: string | undefined): ApiErrorCode | undefined {
  if (standing.restriction !== undefined) {
    return "restricted";
  }
  return required === undefined || standing.terms === undefined || standing.terms.version < required ? "terms_required" : undefined;
}

/** Deletes the warnings kept 90 days (the people spec, rule 13), and answers how many went. */
export function sweepWarnings(db: Pick<pg.Pool, "query">, now: number): Promise<number> {
  return deleteInBatches(db, "DELETE FROM api.warnings WHERE ctid IN (SELECT ctid FROM api.warnings WHERE at <= $1 LIMIT $2)", now - WARNING_KEEP_MS);
}
