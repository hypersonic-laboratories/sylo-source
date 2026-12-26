// The hooks a screen uses for notifications: the core for the signed-in session, and its state. The core never asks the OS's permission by
// itself, on a timer or at a screen: the app asks at a moment the person chose something that needs notifications (./ask-on-routine.ts, ./offer.ts, ./settings-row.ts), and the
// core then registers the token, and opens the conversation on a tap. Settings can read the permission here, and send the person to the system's.
import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import type { Endpoints } from "../config/endpoints.ts";
import { devicePlatform } from "../device/enroll.ts";
import type { ThisDevice } from "../device/this-device.ts";
import { appLog } from "../diagnostics/app-log.ts";
import { keepNoticeKeys } from "./notice-keys.ts";
import { NotificationsCore, type NotificationsSnapshot } from "./notifications-core.ts";
import { pushServiceOf } from "./push-device.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes push-module.native.ts on phones and push-module.ts on the web.
import { pushModule } from "./push-module";

export interface NotificationsInput {
  /** Whether the person is signed in and this device is on the account: the chat's own condition. */
  readonly isSignedIn: boolean;
  readonly device: ThisDevice | undefined;
  readonly endpoints: Endpoints | undefined;
  readonly sessions: SessionTokenSource | undefined;
  /**
   * What a tap on a notification does, given the kind it carried and the notification's id: opens the conversation, the person's tasks, or the person's
   * devices (`tappedPlace`), once the app can (./tap-routing.ts).
   */
  readonly openThread: (kind: string | undefined, id?: string, link?: string) => void;
  /** The install is pinned to a person's server, which can send no push: no token is registered and no permission asked. */
  readonly pinned?: boolean;
  /** Whether chats are open in this build (`RELEASE.chats`): only then is the backend told this phone opens a chat's alert, where it does. */
  readonly chats?: boolean;
}

/** The notifications core while the person is signed in on a phone, or undefined (the web, no backend, nobody signed in). */
export function notificationsCore(h: Hooks, input: NotificationsInput): NotificationsCore | undefined {
  const { isSignedIn, device, endpoints, sessions } = input;
  // A tap's target can change with the screens; the core keeps calling the newest.
  const openThread = h.ref(input.openThread);
  h.effect(() => {
    openThread.current = input.openThread;
  });
  const made = h.memo(() => {
    const module = pushModule(input.chats === true);
    const service = pushServiceOf(devicePlatform(Platform.OS));
    const push = sessions === undefined || endpoints === undefined ? undefined : device?.push(() => sessions.backendToken());
    if (!isSignedIn || input.pinned === true || module === undefined || service === undefined || push === undefined) {
      return undefined;
    }
    const core = new NotificationsCore(module, push, service, (kind, id, link) => openThread.current(kind, id, link));
    // An iPhone's notification extension opens notices with the keys this keeps for it (./notice-keys.ts), for the session's account alone.
    const host = module.noticeKeys;
    const forNotices = sessions === undefined ? undefined : device?.noticeKeys?.(() => sessions.backendToken());
    const keepNotices =
      host === undefined || forNotices === undefined
        ? undefined
        : () => keepNoticeKeys(host, forNotices.device, (failure) => appLog.record("push.notice_keys", { failure }));
    return { core, keepNotices };
  }, [isSignedIn, device, endpoints, sessions, input.pinned, input.chats]);
  const core = made?.core;
  h.effect(() => {
    if (made === undefined) {
      return;
    }
    const started = made.core;
    void started.start();
    const notices = made.keepNotices?.();
    if (notices !== undefined) {
      started.holdNoticeKeeper(notices);
    }
    // An app that starts in front gets no change to "active": what its notifications said is cleared here, as it is when the app comes forward.
    if (AppState.currentState === "active") {
      void started.foreground();
    }
    const foreground = AppState.addEventListener("change", (appState) => {
      if (appState === "active") {
        void started.foreground();
        notices?.refresh();
      }
    });
    return () => {
      foreground.remove();
      started.dispose();
    };
  }, [made]);
  return core;
}

export const useNotificationsCore = (...rest: Rest<typeof notificationsCore>): ReturnType<typeof notificationsCore> => notificationsCore(reactHooks, ...rest);

const NO_STORE = (): (() => void) => () => undefined;
const NO_CORE: NotificationsSnapshot = Object.freeze({
  permission: "unknown",
  canAskAgain: false,
  registered: false,
  registeredAt: undefined,
  failure: undefined,
});

/** The permission and whether this device is registered, re-rendered when they change; nothing while there's no core. */
export function useNotifications(core: NotificationsCore | undefined): NotificationsSnapshot {
  const snapshot = () => core?.getSnapshot() ?? NO_CORE;
  return useSyncExternalStore(core?.subscribe ?? NO_STORE, snapshot, snapshot);
}
