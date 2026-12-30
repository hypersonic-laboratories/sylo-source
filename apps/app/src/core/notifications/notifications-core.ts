// Content-free notifications on this device (backend API spec, rules 105 to 111): the OS's permission, asked when the app chooses; the
// device's own APNs or FCM token, registered at the backend whenever the permission holds and again whenever the OS gives a new one; a tap on
// a notification, which opens the conversation, the person's devices for a notice that a browser logged in or a device was added, or the
// page that approves a device for a notice that one asks to join (rules 109 and 156); and the token removed when the person signs out here. No screen of its own: the hook in
// use-notifications.ts hands it to whichever screen asks for the permission, with words of its own, and Settings.

import { appLog } from "../diagnostics/app-log.ts";
import type { AlertKeeper, AlertKeysHost } from "./alert-keys.ts";
import type { NoticeKeeper, NoticeKeysHost } from "./notice-keys.ts";
import type { PushDevice, PushService } from "./push-device.ts";

export type PushPermission = "granted" | "denied" | "undetermined";

/** What the core needs of the OS's notifications: expo-notifications on the phones (push-module.native.ts), and the tests' stand-in. */
export interface PushModule {
  permission(): Promise<{ readonly status: PushPermission; readonly canAskAgain: boolean }>;
  /** Asks the person, in the system's own prompt, whose words aren't ours. */
  ask(): Promise<PushPermission>;
  /** The OS's own token for this app: APNs's on iOS, FCM's on Android. Never an Expo push token. */
  token(): Promise<string>;
  /** Hears each new token the OS gives the app; returns the stop. */
  onToken(listener: (token: string) => void): () => void;
  /**
   * Hears a tap on one of our notifications, the one that started the app included, with the kind it carries, the notification's id (the same tap can
   * be told twice: ./tap-routing.ts opens it once) and, for an iPhone's chat alert, the link it opens (`tappedChatLink`); returns the stop.
   */
  onOpen(listener: (kind: string | undefined, id?: string, link?: string) => void): () => void;
  /** Clears the notifications shown, once the person is looking at the app. */
  dismissAll(): Promise<void>;
  /**
   * Takes the system's conversation entry for the Sylo (its name and face) away, once the person has signed out. Not part of `dismissAll`, which runs each
   * time the app comes forward: removing it then would reset the person's own settings for the conversation every time they open the app.
   */
  forgetConversations?(): void;
  /** Whether this build opens a sealed notice itself (modules/sylo-notify), which the backend is then told so it sends the message in the push. */
  readonly opensSealedNotices?: boolean;
  /** Where an iPhone's notification extension finds its notice keys (./notice-keys.ts); absent on Android, whose app opens notices itself. */
  readonly noticeKeys?: NoticeKeysHost;
  /**
   * Whether this build opens a chat's alert itself (the iPhone's extension, or Android's background task, with the alert keys of core/notifications/alert-keys.ts),
   * in a build where chats are open: the backend is then told so, and sends this phone a chat's alert. Absent or false, it sends none.
   */
  readonly opensChatAlerts?: boolean;
  /** Where the code that draws a chat's alert finds its alert keys (core/notifications/alert-keys.ts); absent in a build that opens none. */
  readonly alertKeys?: AlertKeysHost;
}

/**
 * Where a tap on a notification of `kind` opens the app (rules 109 and 156): a device asking to join opens the page that approves one, a finished
 * task the person's tasks, as a drawn task's link does (./notice-link.ts; an iPhone's extension marks an app's notice `task`, as it draws as
 * one), and a kind this version doesn't know opens the conversation, as any other.
 */
export function tappedPlace(kind: string | undefined): "conversation" | "devices" | "approve" | "tasks" {
  if (kind === "join") {
    return "approve";
  }
  if (kind === "task") {
    return "tasks";
  }
  return kind === "login" || kind === "device" ? "devices" : "conversation";
}

/**
 * The link a tap on a chat's alert opens (./notice-link.ts), from what the iPhone's extension put beside `kind` once it opened the alert: `from`, the
 * sender's account, which opens their chat, or for a group's alert `group`, the group's id, which opens the group. One the extension didn't open (the
 * fixed words) opens the Chats page; any other kind, no link.
 */
export function tappedChatLink(data: unknown, payload: unknown): string | undefined {
  if (tappedKind(data, payload) !== "chat") {
    return undefined;
  }
  const beside = (name: string): readonly unknown[] =>
    [data, payload].map((holder) => (typeof holder === "object" && holder !== null ? Reflect.get(holder, name) : undefined));
  const from = beside("from").find((each) => typeof each === "string" && /^[A-Za-z0-9_-]{43}$/.test(each));
  if (typeof from === "string") {
    return `notice?k=chat&p=${from}`;
  }
  const group = beside("group").find((each) => typeof each === "string" && /^[A-Za-z0-9_-]{22}$/.test(each));
  return typeof group === "string" ? `notice?k=chat&g=${group}` : "notice?k=chat";
}

/**
 * Whether a notification that arrives with the app in front is shown: a chat's alert is, unless its chat is the one open in front (`inFront`, the other
 * person's account, or a group's chat name), as the extension named its sender or group beside `kind`; every other kind isn't, since the person is looking
 * at the app already.
 */
export function shownInFront(data: unknown, payload: unknown, inFront: string | undefined): boolean {
  if (tappedKind(data, payload) !== "chat") {
    return false;
  }
  const link = tappedChatLink(data, payload);
  const open = inFront?.startsWith("g.") === true ? `notice?k=chat&g=${inFront.slice(2)}` : `notice?k=chat&p=${inFront}`;
  return inFront === undefined || link !== open;
}

/**
 * A tapped notification's kind, where rule 109 puts it: FCM's `data.kind`, which expo-notifications gives as the content's data, or APNs's
 * `kind` beside `aps`, which it gives only in the trigger's payload. Anything else, or neither, is no kind.
 */
export function tappedKind(data: unknown, payload: unknown): string | undefined {
  for (const holder of [data, payload]) {
    const kind: unknown = typeof holder === "object" && holder !== null ? Reflect.get(holder, "kind") : undefined;
    if (typeof kind === "string") {
      return kind;
    }
  }
  return undefined;
}

export interface NotificationsSnapshot {
  /** The OS's permission, once read: `unknown` before. */
  readonly permission: PushPermission | "unknown";
  /** Whether asking again shows the system's prompt: once the person said no, only the system's settings can change it. */
  readonly canAskAgain: boolean;
  /** Whether the backend holds this device's current token. */
  readonly registered: boolean;
  /** When the backend took this device's current token, this launch. */
  readonly registeredAt: number | undefined;
  /**
   * The latest registration that didn't go, this launch: the backend refused it, it couldn't be reached, or the OS gave no token (an
   * Android build without its Firebase file, a simulator). Cleared once one goes.
   */
  readonly failure: { readonly at: number; readonly code: "refused" | "network" | "no_token" } | undefined;
}

const INITIAL: NotificationsSnapshot = Object.freeze({
  permission: "unknown",
  canAskAgain: true,
  registered: false,
  registeredAt: undefined,
  failure: undefined,
});

/** How long after the first sweep of the shade on sign-out the second comes, for a draw already queued on the native side. */
const CLEAR_AGAIN_MS = 1000;

export class NotificationsCore {
  readonly #module: PushModule;
  readonly #device: PushDevice;
  readonly #service: PushService;
  readonly #onOpen: (kind: string | undefined, id?: string, link?: string) => void;
  readonly #listeners = new Set<() => void>();
  readonly #stops: (() => void)[] = [];
  #snapshot: NotificationsSnapshot = INITIAL;
  #registering: Promise<void> | undefined;
  #isDisposed: boolean = false;
  #noticeKeeper: NoticeKeeper | undefined;
  #alertKeeper: AlertKeeper | undefined;
  readonly #now: () => number;

  constructor(
    module: PushModule,
    device: PushDevice,
    service: PushService,
    onOpen: (kind: string | undefined, id?: string, link?: string) => void,
    now: () => number = Date.now,
  ) {
    this.#module = module;
    this.#device = device;
    this.#service = service;
    this.#onOpen = onOpen;
    this.#now = now;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): NotificationsSnapshot => this.#snapshot;

  /** Hears taps and new tokens, reads the permission, and registers this device's token if the person already allowed notifications. */
  async start(): Promise<void> {
    this.#stops.push(
      this.#module.onOpen((kind, id, link) => this.#onOpen(kind, id, link)),
      this.#module.onToken((token) => {
        void this.#register(token);
      }),
    );
    await this.#read();
    await this.registerIfAllowed();
  }

  /** Asks the person for the permission, with the system's prompt when it can still show, then registers once they allowed it. */
  async ask(): Promise<PushPermission> {
    const asked = await this.#module.ask().catch((): PushPermission => "denied");
    appLog.record("push.asked", { result: asked });
    await this.#read();
    await this.registerIfAllowed();
    return asked;
  }

  /** The person is looking at the app: what was shown is cleared, and a token the backend didn't take yet goes again. */
  async foreground(): Promise<void> {
    await this.#module.dismissAll().catch(() => undefined);
    await this.#read();
    await this.registerIfAllowed();
  }

  /** Registers this device's token while the permission holds and the backend doesn't hold it yet. */
  async registerIfAllowed(): Promise<void> {
    if (this.#snapshot.permission !== "granted" || this.#snapshot.registered) {
      return;
    }
    let token: string;
    try {
      token = await this.#module.token();
    } catch {
      // No token from the OS (an Android build without its Firebase file, a simulator): nothing to register, and nothing goes wrong.
      appLog.record("push.registered", { service: this.#service, outcome: "no_token" });
      this.#set({ failure: { at: this.#now(), code: "no_token" } });
      return;
    }
    await this.#register(token);
  }

  /** Holds what keeps an iPhone's notice keys (./notice-keys.ts) for this session: stopped with it, and the one that wipes them at sign-out. */
  holdNoticeKeeper(keeper: NoticeKeeper): void {
    this.#noticeKeeper?.stop();
    this.#noticeKeeper = keeper;
  }

  /** Holds what keeps the alert keys of the person's chats (core/notifications/alert-keys.ts) for this session: stopped with it, and the one that wipes them at sign-out. */
  holdAlertKeeper(keeper: AlertKeeper): void {
    this.#alertKeeper?.stop();
    this.#alertKeeper = keeper;
  }

  /** The person signs out here: the backend forgets this device's token first, so nothing reaches it once the session ends. */
  async forget(): Promise<void> {
    this.dispose();
    // The extension's notice keys go first: no notice of this account's opens here once the person has signed out. The keeper stops before it
    // wipes, and wipes again after a write already under way, so nothing it was writing lands after the wipe.
    try {
      if (this.#noticeKeeper === undefined) {
        this.#module.noticeKeys?.wipe();
      } else {
        this.#noticeKeeper.wipe();
      }
    } catch {
      // a key module that fails here doesn't keep the person signed in; the backend forgets the token below, so no notice reaches this phone
    }
    // The alert keys go the same way: no chat's alert of this account's opens here once the person has signed out.
    try {
      if (this.#alertKeeper === undefined) {
        this.#module.alertKeys?.wipe();
      } else {
        this.#alertKeeper.wipe();
      }
    } catch {
      // as above: the token goes below, so no alert reaches this phone
    }
    // What this account's notifications said must not stay in the shade for whoever signs in next.
    await this.#module.dismissAll().catch(() => undefined);
    // A registration still in flight lands first, then goes: signing out never leaves a token behind that the snapshot didn't know of yet.
    await this.#registering?.catch(() => undefined);
    await this.#device.remove();
    // Once more at the end: a notice opened while the sign-out was under way must not stay behind it.
    await this.#module.dismissAll().catch(() => undefined);
    this.#forgetConversations();
  }

  /**
   * Takes every notification of the app away, now and once more a moment later: called once the person's credential is gone, so a notice a
   * task drew while the sign-out was under way (or a draw still queued on the native side) doesn't stay for whoever uses the phone next.
   */
  async clearShade(): Promise<void> {
    await this.#module.dismissAll().catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, CLEAR_AGAIN_MS));
    await this.#module.dismissAll().catch(() => undefined);
    this.#forgetConversations();
  }

  // The system keeps a conversation entry with the Sylo's name once a notice was drawn: it goes with the account. Safe to fail: nothing waits on it.
  #forgetConversations(): void {
    try {
      this.#module.forgetConversations?.();
    } catch {
      // the entry stays until the system drops it; the account is out either way
    }
  }

  dispose(): void {
    this.#isDisposed = true;
    this.#noticeKeeper?.stop();
    this.#alertKeeper?.stop();
    for (const stop of this.#stops.splice(0)) {
      stop();
    }
  }

  async #register(token: string): Promise<void> {
    if (this.#isDisposed) {
      return;
    }
    // One registration at a time: a new token the OS gives meanwhile goes after it.
    const before = this.#registering ?? Promise.resolve();
    const registering = before.then(async () => {
      const sent = this.#isDisposed
        ? "refused"
        : await this.#device.register(this.#service, token, {
            sealed: this.#module.opensSealedNotices === true,
            chats: this.#module.opensChatAlerts === true,
          });
      const at = this.#now();
      this.#set(sent === "ok" ? { registered: true, registeredAt: at, failure: undefined } : { registered: false, failure: { at, code: sent } });
    });
    this.#registering = registering;
    await registering;
  }

  async #read(): Promise<void> {
    const read = await this.#module.permission().catch(() => undefined);
    if (read !== undefined) {
      if (read.status !== this.#snapshot.permission) {
        appLog.record("push.permission", { status: read.status, can_ask_again: read.canAskAgain });
      }
      this.#set({ permission: read.status, canAskAgain: read.canAskAgain });
    }
  }

  #set(patch: Partial<NotificationsSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...patch };
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
