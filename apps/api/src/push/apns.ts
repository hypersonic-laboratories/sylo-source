// Notifications through Apple Push Notification service: HTTP/2 straight to Apple, authenticated with a provider token signed by our APNs key
// (token-based authentication), with Node's own http2 and crypto. One connection per APNs environment, kept open between sends, as Apple asks.
import type { KeyObject } from "node:crypto";
import { type ClientHttp2Session, connect, constants } from "node:http2";
import type { Logger } from "../log.ts";
import { signJwt } from "./jwt.ts";
import {
  type ApnsEnvironment,
  apnsPayload,
  type ChatAlert,
  carriedTo,
  collapseKey,
  keptSeconds,
  type NotifyKind,
  type PushResult,
  type PushSender,
  type PushTarget,
  type SealedNotice,
} from "./notifications.ts";

/**
 * The APNs key that signs provider tokens: its id, our team's id, the key itself, the bundle id a notification names as its topic when its
 * token's registration named no app, and every app a notification may name (the default among them).
 */
export interface ApnsConfig {
  readonly keyId: string;
  readonly teamId: string;
  readonly key: KeyObject;
  readonly topic: string;
  readonly apps: readonly string[];
}

export const APNS_ORIGINS: Readonly<Record<ApnsEnvironment, string>> = Object.freeze({
  production: "https://api.push.apple.com",
  development: "https://api.sandbox.push.apple.com",
});

const SEND_TIMEOUT_MS = 10_000;
// Apple refuses a provider token more than an hour old, and one renewed more often than every 20 minutes: each is kept for 50.
const TOKEN_LIFE_MS = 50 * 60_000;
const REASON = /^[A-Za-z]{1,64}$/;

export interface ApnsOptions {
  /** Where each environment's notifications go: Apple's unless given. */
  readonly origins?: Readonly<Record<ApnsEnvironment, string>>;
  readonly now?: () => number;
  readonly timeoutMs?: number;
}

interface Answered {
  readonly status: number;
  /** Apple's reason for a refusal, one word from its fixed list: content-free. */
  readonly reason: string | undefined;
}

export function apnsSender(config: ApnsConfig, log: Logger, options: ApnsOptions = {}): PushSender {
  const origins = options.origins ?? APNS_ORIGINS;
  const now = options.now ?? Date.now;
  const timeoutMs = options.timeoutMs ?? SEND_TIMEOUT_MS;
  const sessions = new Map<string, ClientHttp2Session>();
  let provider: { readonly token: string; readonly at: number } | undefined;

  function providerToken(): string {
    const at = now();
    if (provider === undefined || at - provider.at >= TOKEN_LIFE_MS) {
      provider = { token: signJwt("ES256", config.key, { iss: config.teamId, iat: Math.floor(at / 1000) }, { kid: config.keyId }), at };
    }
    return provider.token;
  }

  function session(origin: string): ClientHttp2Session {
    const open = sessions.get(origin);
    if (open !== undefined && !open.closed && !open.destroyed) {
      return open;
    }
    const created = connect(origin);
    // The server keeps the process alive; an idle connection to Apple shouldn't.
    created.unref();
    const forget = (): void => {
      if (sessions.get(origin) === created) {
        sessions.delete(origin);
      }
    };
    created.on("error", forget);
    created.on("goaway", forget);
    created.on("close", forget);
    sessions.set(origin, created);
    return created;
  }

  function post(origin: string, topic: string, target: PushTarget, kind: NotifyKind, sealed: SealedNotice | ChatAlert | undefined): Promise<Answered> {
    return new Promise((resolve) => {
      let status = 0;
      const chunks: Buffer[] = [];
      try {
        const stream = session(origin).request({
          ":method": "POST",
          // The token is lowercase hex, which the route checked (rule 105), so it can't change the path.
          ":path": `/3/device/${target.token}`,
          authorization: `bearer ${providerToken()}`,
          "apns-topic": topic,
          "apns-push-type": "alert",
          "apns-priority": "10",
          ...collapse(kind),
          // A sealed notice is kept an hour at most, as on FCM (rule 109): the phone shows no words of one much older anyway. A join
          // notice is kept 5 minutes, the most a pairing it could be for lives (rule 156).
          ...expiration(kind, sealed !== undefined, now()),
          "content-type": "application/json",
        });
        stream.setTimeout(timeoutMs, () => stream.close(constants.NGHTTP2_CANCEL));
        stream.on("response", (headers) => {
          status = Number(headers[":status"] ?? 0);
        });
        stream.on("data", (chunk: Buffer) => chunks.push(chunk));
        // Every failure ends in close too, which answers it.
        stream.on("error", () => undefined);
        stream.on("close", () => resolve({ status, reason: reasonOf(chunks) }));
        stream.end(apnsPayload(kind, sealed));
      } catch {
        resolve({ status: 0, reason: undefined });
      }
    });
  }

  return {
    async send(target, kind, sealed) {
      const started = performance.now();
      const environment = target.environment ?? "production";
      const topic = target.app ?? config.topic;
      // An app the deployment listed when the token was set and no longer does: nothing is sent under its name, and the token stays.
      if (!config.apps.includes(topic)) {
        log.event("push.sent", { service: "apns", environment, status: 0, reason: "app_not_listed", outcome: "failed", ms: 0 });
        return "failed";
      }
      const answered = await post(origins[environment], topic, target, kind, carriedTo(target, sealed));
      // A provider token Apple stopped taking is made again for the next send.
      if (answered.reason === "ExpiredProviderToken" || answered.reason === "InvalidProviderToken") {
        provider = undefined;
      }
      const outcome = outcomeOf(answered);
      log.event("push.sent", {
        service: "apns",
        environment,
        status: answered.status,
        reason: answered.reason,
        outcome,
        ms: Math.round(performance.now() - started),
      });
      return outcome;
    },
    close() {
      for (const open of sessions.values()) {
        open.destroy();
      }
      sessions.clear();
    },
  };
}

/** The `apns-collapse-id` header a notification carries, when a newer one may replace it. */
function collapse(kind: NotifyKind): { readonly "apns-collapse-id"?: string } {
  const key = collapseKey(kind);
  return key === undefined ? {} : { "apns-collapse-id": key };
}

/** The `apns-expiration` header a notification carries, when it is kept less than Apple's default. */
function expiration(kind: NotifyKind, sealed: boolean, at: number): { readonly "apns-expiration"?: string } {
  const kept = keptSeconds(kind) ?? (sealed ? 3600 : undefined);
  return kept === undefined ? {} : { "apns-expiration": String(Math.floor(at / 1000) + kept) };
}

// Rule 110: a token Apple says reaches no app any more is dead; any other refusal or failure leaves it. A token refused for its topic
// (`DeviceTokenNotForTopic`, `BadTopic`, `TopicDisallowed`) is another app's, alive there: it stays, and each later notification asks Apple once.
function outcomeOf(answered: Answered): PushResult {
  if (answered.status === 200) {
    return "sent";
  }
  return answered.status === 410 || (answered.status === 400 && answered.reason === "BadDeviceToken") ? "dead" : "failed";
}

function reasonOf(chunks: readonly Buffer[]): string | undefined {
  try {
    const reason: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8")).reason;
    return typeof reason === "string" && REASON.test(reason) ? reason : undefined;
  } catch {
    return undefined;
  }
}
