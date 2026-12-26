// Push tokens and notifications (docs/specs/backend-api/v1.md, rules 105 to 112): each device sets and removes its own token, with its request
// proof; your Sylo asks, naming a kind and, beside it, a sealed notice the backend cannot open. Every listed device's token is sent the same fixed
// alert, and the notice's envelope too if its app said it opens one. A chat's alert, sealed by the other person's device, goes only to the tokens
// whose app opens one (rule 238). No token is logged or answered.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { type Deployment, isLenient } from "../config.ts";
import type { Core } from "../core.ts";
import type { Logger } from "../log.ts";
import {
  type ApnsEnvironment,
  type ChatAlert,
  carriedTo,
  type NotifyKind,
  type PushResult,
  type PushSenders,
  type PushService,
  type SealedNotice,
} from "../push/notifications.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import { listedDevices } from "./devices.ts";
import type { RouteContext, RouteHandler } from "./pipeline.ts";
import { asUser } from "./transaction.ts";

type PushTokenBody = { readonly token: string; readonly sealed?: boolean; readonly chats?: boolean } & (
  | { readonly service: "apns"; readonly environment: ApnsEnvironment; readonly app?: string }
  | { readonly service: "fcm" }
);

/**
 * What a notify body holds besides its kind: the notice's id and envelope (rule 108), or a chat's alert (rule 238), none of which the backend ever
 * opens.
 */
type NotifyBody =
  | {
      readonly kind: Exclude<NotifyKind, "chat">;
      readonly notice?: { readonly id: Uint8Array; readonly envelope: Uint8Array };
    }
  | { readonly kind: "chat"; readonly alert: Uint8Array };

const setRow = z.strictObject({ device: z.instanceof(Uint8Array), push_service: z.string(), push_environment: z.string().nullable(), push_at: z.int() });
const tokenRow = z.strictObject({
  device: z.instanceof(Uint8Array),
  push_service: z.enum(["apns", "fcm"]),
  push_token: z.string(),
  push_environment: z.enum(["development", "production"]).nullable(),
  push_sealed: z.boolean(),
  push_app: z.string().nullable(),
  push_chats: z.boolean(),
});

/** What clears a registration's token and everything held with it. */
const CLEARED = "push_service = NULL, push_token = NULL, push_environment = NULL, push_at = NULL, push_sealed = false, push_app = NULL, push_chats = false";

/** Rule 106's steps 1 and 2, which rule 107 shares: a device the newest head lists, and a proof by that device itself. */
async function ownDevice(client: pg.PoolClient, core: Core, context: RouteContext): Promise<Answer | undefined> {
  const device = String(context.params.device);
  if (!(await listedDevices(client, core, context.user.id)).has(device)) {
    return refusal("unknown_device");
  }
  return context.proof === undefined || encodeBase64url(context.proof.device) !== device ? refusal("wrong_device") : undefined;
}

/** What only an APNs token holds (rule 105): the environment its build is signed for, and the app it is for where the body named one. */
function apnsMembers(body: PushTokenBody): { readonly environment: ApnsEnvironment | null; readonly app: string | null } {
  return body.service === "apns" ? { environment: body.environment, app: body.app ?? null } : { environment: null, app: null };
}

/**
 * `put_push_token` (rules 105 and 106): the token moves to this registration from any other, of any user, in the transaction that holds this
 * user's row, the lock head changes take, so a head removing the device can't land between the check and the write. `apps` are the iOS apps
 * the deployment sends to: a token for any other is refused before anything is written, as no notification could reach it.
 */
export function putPushToken(pool: pg.Pool, core: Core, apps: readonly string[]): RouteHandler {
  return (context) =>
    asUser(pool, context.user.id, async (client) => {
      const refused = await ownDevice(client, core, context);
      if (refused !== undefined) {
        return refused;
      }
      const device = context.proof?.device ?? new Uint8Array();
      const body = context.body as PushTokenBody;
      const { environment, app } = apnsMembers(body);
      if (app !== null && !apps.includes(app)) {
        return refusal("invalid_request");
      }
      // Two users setting the same token at once each hold only their own row: the token's own lock puts their moves one after the other, so
      // the second clears the first's and never meets the token's unique index with a 500.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`push-token:${body.service}:${body.token}`]);
      await client.query(`UPDATE api.devices SET ${CLEARED} WHERE push_service = $1 AND push_token = $2 AND NOT (user_id = $3 AND device = $4)`, [
        body.service,
        body.token,
        context.user.id,
        device,
      ]);
      const { rows } = await client.query(
        "UPDATE api.devices SET push_service = $1, push_token = $2, push_environment = $3, push_at = $4, push_sealed = $5, push_app = $8, push_chats = $9 " +
          "WHERE user_id = $6 AND device = $7 RETURNING device, push_service, push_environment, push_at",
        [body.service, body.token, environment, context.now, body.sealed === true, context.user.id, device, app, body.chats === true],
      );
      if (rows.length === 0) {
        return refusal("not_registered");
      }
      const row = setRow.parse(rows[0]);
      return ok({
        device: encodeBase64url(row.device),
        service: row.push_service,
        ...(row.push_environment === null ? {} : { environment: row.push_environment }),
        at: row.push_at,
      });
    });
}

/** `delete_push_token` (rule 107): only by the device itself; a device with no registration, or no token, is answered `{}` all the same. */
export function deletePushToken(pool: pg.Pool, core: Core): RouteHandler {
  return (context) =>
    asUser(pool, context.user.id, async (client) => {
      const refused = await ownDevice(client, core, context);
      if (refused !== undefined) {
        return refused;
      }
      await client.query(`UPDATE api.devices SET ${CLEARED} WHERE user_id = $1 AND device = $2`, [context.user.id, context.proof?.device]);
      return ok({});
    });
}

/**
 * `post_notify` (rules 108 to 110): one notification to each token of a device the newest head lists, through its service's sender, all at
 * once; the notice's envelope goes only to a token whose app opens one. A dead token is removed only if its registration still holds it; a
 * service without a sender sends nothing and keeps its tokens. A chat's alert (rule 238) goes only to the tokens whose app opens one, and
 * nothing of it is kept; it is refused where no chat is open, on every deployment held as `production` is, a standalone one too (rule 228).
 */
export function postNotify(notifier: Notifier, deployment: Deployment): RouteHandler {
  return async ({ user, body }) => {
    const asked = body as NotifyBody;
    if (asked.kind !== "chat") {
      const { kind, notice } = asked;
      const sealed = notice === undefined ? undefined : { id: encodeBase64url(notice.id), envelope: encodeBase64url(notice.envelope) };
      return ok(await notifyDevices(notifier, user.id, kind, sealed));
    }
    if (!isLenient(deployment)) {
      return refusal("invalid_request");
    }
    return ok(await notifyDevices(notifier, user.id, "chat", { alert: encodeBase64url(asked.alert) }));
  };
}

/** What sends notifications: the store, the core that reads the newest head, the push services' senders, and the log. */
export interface Notifier {
  readonly pool: pg.Pool;
  readonly core: Core;
  readonly senders: PushSenders;
  readonly log: Logger;
}

/**
 * One notification of `kind` to each push token of a registration whose device the newest head lists, through its service's sender, all at
 * once (rules 108 to 110 and 139): how many it tried and how many their services took. A token whose app opens no chat's alert is no target of
 * one: it isn't tried, and gets nothing (rule 238).
 */
export async function notifyDevices(
  notifier: Notifier,
  userId: string,
  kind: NotifyKind,
  carried?: SealedNotice | ChatAlert,
): Promise<{ readonly tokens: number; readonly sent: number }> {
  const { pool, core, senders, log } = notifier;
  const listed = await listedDevices(pool, core, userId);
  const { rows } = await pool.query(
    "SELECT device, push_service, push_token, push_environment, push_sealed, push_app, push_chats FROM api.devices " +
      "WHERE user_id = $1 AND push_token IS NOT NULL ORDER BY device",
    [userId],
  );
  const targets = rows
    .map((row: unknown) => tokenRow.parse(row))
    .filter((row) => listed.has(encodeBase64url(row.device)) && (kind !== "chat" || row.push_chats));
  const results = await Promise.all(
    targets.map(async (target): Promise<PushResult | "off"> => {
      const sender = senders[target.push_service as PushService];
      if (sender === undefined) {
        return "off";
      }
      // Only an APNs token has an app: one left beside an FCM token by a backend from before the column is nothing.
      const named = target.push_service !== "apns" || target.push_app === null ? {} : { app: target.push_app };
      const to = { token: target.push_token, environment: target.push_environment ?? undefined, sealed: target.push_sealed, ...named };
      return sender.send(to, kind, carriedTo(to, carried)).catch(() => "failed" as const);
    }),
  );
  const dead = targets.filter((_, index) => results[index] === "dead");
  for (const target of dead) {
    await pool.query(`UPDATE api.devices SET ${CLEARED} WHERE user_id = $1 AND device = $2 AND push_service = $3 AND push_token = $4`, [
      userId,
      target.device,
      target.push_service,
      target.push_token,
    ]);
  }
  const sent = results.filter((result) => result === "sent").length;
  const off = results.filter((result) => result === "off").length;
  const sealed = carried === undefined ? 0 : targets.filter((target) => kind === "chat" || target.push_sealed).length;
  log.event("notify", { kind, tokens: targets.length, sent, dead: dead.length, off, sealed });
  return { tokens: targets.length, sent };
}
