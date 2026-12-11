// Notifications (docs/specs/backend-api/v1.md, rules 108 to 110): what each one holds, and how a push service's sender reports what became of
// one. The alert is the same for every person; a sealed notice rides beside it only as the envelope your Sylo sealed, which nothing here opens.
// Nothing here ever holds a word of the person's in the clear.
import { type apnsEnvironments, JOIN_NOTICE_MS, type notifyKinds, type pushServices } from "@sylo/protocol/api/routes";

export type PushService = (typeof pushServices)[number];
export type ApnsEnvironment = (typeof apnsEnvironments)[number];
/**
 * What your Sylo asks to notify of (rule 108), the notices the backend sends itself after a pairing (rule 139), the join notice a signed-in
 * device not yet listed asks for (rule 154), and from 1.50 the note a reviewer's warning sends the warned account (rule 189).
 */
export type NotifyKind = (typeof notifyKinds)[number] | "login" | "device" | "join" | "review" | PeopleKind;
/**
 * The kinds rule 189 reserves for other people: `people`, a peer item that arrived while your Sylo held no keys; `ask` and `group`, for later
 * phases. Nothing sends them yet (`post_notify` refuses them, as `notifyKinds` leaves them out); their words are here so the apps' native
 * strings carry them before anything does. `keys` is the rotation notice's, and comes with it.
 */
export type PeopleKind = "people" | "ask" | "group";

/** Where one notification goes: a device's push token, and for APNs the environment its app's build is signed for. */
export interface PushTarget {
  readonly token: string;
  readonly environment: ApnsEnvironment | undefined;
  /** Whether the app opens a sealed notice (rule 105): only such a target is ever sent one. */
  readonly sealed: boolean;
  /** For APNs, the bundle id of the app the token is for, where its registration named one (rule 105); absent, the deployment's default app. */
  readonly app?: string;
}

/** A notice your Sylo sealed to the person's devices (rule 108): its id and its envelope, both base64url, which the backend carries unopened. */
export interface SealedNotice {
  readonly id: string;
  readonly envelope: string;
}

/** What became of one notification: its service took it, refused it because the token reaches no app any more (rule 110), or failed. */
export type PushResult = "sent" | "dead" | "failed";

export interface PushSender {
  /** `notice` is sent only to a `sealed` target; any other gets the fixed alert alone. */
  send(target: PushTarget, kind: NotifyKind, notice?: SealedNotice): Promise<PushResult>;
  /** Closes what the sender keeps open between sends. */
  close(): void;
}

/** The senders of the push services this environment has credentials for; a service without one sends nothing (rule 108). */
export type PushSenders = Readonly<Partial<Record<PushService, PushSender>>>;

/** Each kind's alert, the same for everyone and every time (rule 109). Provisional copy, until the apps settle theirs. */
export const ALERTS: Readonly<Record<NotifyKind, string>> = Object.freeze({
  message: "Your Sylo has a message",
  card: "Your Sylo needs you",
  task: "Your Sylo finished a task",
  login: "A browser logged in to your Sylo",
  device: "A device was added to your Sylo",
  join: "A device wants to join your Sylo",
  review: "A note from Sylo about your account",
  people: "Someone sent you something",
  ask: "Someone asked you something",
  group: "New in a group",
});

/**
 * The key an APNs alert names its words by in the app's `Localizable.strings` (`aps.alert.loc-key`): the English words themselves, so a build
 * whose strings lack it (any before the one that added them) shows those words, as iOS shows a key it can't find.
 */
export function apnsLocKey(kind: NotifyKind): string {
  return ALERTS[kind];
}

/**
 * The string resource an FCM notification names its words by (`android.notification.body_loc_key`), from the app's `strings.xml`
 * (modules/sylo-notify). The message keeps `body` beside it: the Firebase SDK draws `body` when both are there, so these words reach the shade
 * only once `body` goes. That waits for follow-up 21b, which drops `body` per token once the registration's recorded core version (PR 4,
 * `put_device`) says its build carries the resources; builds before N don't, and would show nothing.
 */
export function fcmLocKey(kind: NotifyKind): string {
  return `sylo_alert_${kind}`;
}

/**
 * The collapse key a notification carries, so a newer one replaces an older one on the device: a message never hides a devices' notice, nor the
 * `review` note about the account (rule 189), and another person's item never hides your Sylo's own message, nor it theirs.
 */
export function collapseKey(kind: NotifyKind): string {
  if (kind === "review") {
    return "sylo-account";
  }
  if (kind === "people" || kind === "ask" || kind === "group") {
    return "sylo-people";
  }
  return kind === "login" || kind === "device" || kind === "join" ? "sylo-devices" : "sylo";
}

/**
 * How long the push services keep a notification of `kind` for a device that is off, in seconds, where it is shorter than their own default:
 * a join notice 5 minutes, the most a pairing it could be for lives (rules 128 and 156). Undefined for every other kind.
 */
export function keptSeconds(kind: NotifyKind): number | undefined {
  return kind === "join" ? JOIN_NOTICE_MS / 1000 : undefined;
}

/**
 * An APNs notification's payload: the alert (its English words and the key the phone finds them by in its own language), a sound, and the kind
 * beside `aps`. For a sealed target with a notice, `mutable-content` lets a notification service extension swap the alert for the notice's
 * words, and `nid` and `notice` ride beside `aps`; a device that can't still shows the alert.
 */
export function apnsPayload(kind: NotifyKind, notice?: SealedNotice): string {
  const alert = { body: ALERTS[kind], "loc-key": apnsLocKey(kind) };
  if (notice === undefined) {
    return JSON.stringify({ aps: { alert, sound: "default" }, kind });
  }
  return JSON.stringify({ aps: { alert, sound: "default", "mutable-content": 1 }, kind, nid: notice.id, notice: notice.envelope });
}

/**
 * An FCM HTTP v1 message to one registration token: the alert as the notification's body, with the string resource that holds it in the phone's
 * language, and the kind as its data. For a sealed target with a
 * notice, a data-only message instead (the app draws the notification from the opened notice, and groups by conversation itself), at high
 * priority and kept an hour, with no collapse key, so a second message never replaces the first before the phone has opened it.
 */
export function fcmMessage(token: string, kind: NotifyKind, notice?: SealedNotice): string {
  if (notice !== undefined) {
    return JSON.stringify({
      message: { token, data: { kind, nid: notice.id, notice: notice.envelope }, android: { priority: "HIGH", ttl: "3600s" } },
    });
  }
  const kept = keptSeconds(kind);
  return JSON.stringify({
    message: {
      token,
      notification: { body: ALERTS[kind] },
      data: { kind },
      android: {
        priority: "HIGH",
        collapse_key: collapseKey(kind),
        ...(kept === undefined ? {} : { ttl: `${kept}s` }),
        notification: { tag: collapseKey(kind), body_loc_key: fcmLocKey(kind) },
      },
    },
  });
}
