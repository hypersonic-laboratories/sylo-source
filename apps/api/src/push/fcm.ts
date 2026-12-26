// Notifications through Firebase Cloud Messaging's HTTP v1 API, with no SDK: an OAuth access token from Google for our service account (a JWT
// it signs, exchanged at Google's token endpoint), kept until shortly before it ends, then one POST per notification.
import type { KeyObject } from "node:crypto";
import * as z from "zod";
import type { Logger } from "../log.ts";
import { signJwt } from "./jwt.ts";
import { carriedTo, fcmMessage, type PushResult, type PushSender } from "./notifications.ts";

/** The service account FCM sends as: its Firebase project, its email, its private key and that key's id. */
export interface FcmConfig {
  readonly projectId: string;
  readonly clientEmail: string;
  readonly key: KeyObject;
  readonly keyId: string | undefined;
}

export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const FCM_ORIGIN = "https://fcm.googleapis.com";
/** The one scope the access token asks for: sending messages, and nothing else of the project's. */
export const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

const SEND_TIMEOUT_MS = 10_000;
const ASSERTION_LIFE_S = 3600;
// An access token is given up this long before Google says it ends, so none expires on the way.
const TOKEN_MARGIN_MS = 60_000;
const ERROR_CODE = /^[A-Z_]{1,64}$/;

export interface FcmOptions {
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  /** Google's token endpoint and FCM's origin, in their place for tests. */
  readonly tokenUrl?: string;
  readonly origin?: string;
}

const accessSchema = z.looseObject({ access_token: z.string().min(1).max(4096), expires_in: z.int().min(1) });
const errorSchema = z.looseObject({
  error: z.looseObject({ details: z.array(z.looseObject({ errorCode: z.string() })).catch([]) }),
});

export function fcmSender(config: FcmConfig, log: Logger, options: FcmOptions = {}): PushSender {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? SEND_TIMEOUT_MS;
  const tokenUrl = options.tokenUrl ?? GOOGLE_TOKEN_URL;
  const messagesUrl = `${options.origin ?? FCM_ORIGIN}/v1/projects/${config.projectId}/messages:send`;
  let access: { readonly token: string; readonly until: number } | undefined;
  let fetching: Promise<string | undefined> | undefined;

  async function requestAccess(): Promise<string | undefined> {
    const iat = Math.floor(now() / 1000);
    const claims = { iss: config.clientEmail, scope: FCM_SCOPE, aud: tokenUrl, iat, exp: iat + ASSERTION_LIFE_S };
    const assertion = signJwt("RS256", config.key, claims, { typ: "JWT", ...(config.keyId === undefined ? {} : { kid: config.keyId }) });
    try {
      const response = await send(tokenUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }).toString(),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const parsed = accessSchema.safeParse(await response.json().catch(() => undefined));
      if (response.status !== 200 || !parsed.success) {
        log.event("push.sent", { service: "fcm", step: "token", status: response.status, outcome: "failed" });
        return undefined;
      }
      access = { token: parsed.data.access_token, until: now() + parsed.data.expires_in * 1000 - TOKEN_MARGIN_MS };
      return access.token;
    } catch (error) {
      log.event("push.sent", { service: "fcm", step: "token", status: 0, err_name: error instanceof Error ? error.name : "NonError", outcome: "failed" });
      return undefined;
    }
  }

  function accessToken(): Promise<string | undefined> {
    if (access !== undefined && now() < access.until) {
      return Promise.resolve(access.token);
    }
    fetching ??= requestAccess().finally(() => {
      fetching = undefined;
    });
    return fetching;
  }

  return {
    async send(target, kind, sealed) {
      const started = performance.now();
      const token = await accessToken();
      if (token === undefined) {
        return "failed";
      }
      let status = 0;
      let code: string | undefined;
      try {
        const response = await send(messagesUrl, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: fcmMessage(target.token, kind, carriedTo(target, sealed)),
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = response.status;
        // Only FCM's error code is read: its message can quote the token.
        const parsed = status === 200 ? undefined : errorSchema.safeParse(await response.json().catch(() => undefined));
        code = parsed?.success === true ? parsed.data.error.details.map((detail) => detail.errorCode).find((each) => ERROR_CODE.test(each)) : undefined;
      } catch {
        status = 0;
      }
      if (status === 401) {
        access = undefined;
      }
      const outcome = outcomeOf(status, code);
      log.event("push.sent", { service: "fcm", status, reason: code, outcome, ms: Math.round(performance.now() - started) });
      return outcome;
    },
    close() {
      access = undefined;
    },
  };
}

// Rule 110: only FCM's own word that the token is unregistered makes it dead, never a 404 alone, which a wrong project id would give too.
function outcomeOf(status: number, code: string | undefined): PushResult {
  if (status === 200) {
    return "sent";
  }
  return status === 404 && code === "UNREGISTERED" ? "dead" : "failed";
}
