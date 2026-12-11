/** The custom connectors' core while the person is signed in and your Sylo speaks `custom_connectors`; undefined elsewhere. */

import { Platform } from "react-native";
import type { SessionTokenSource } from "@/core/auth/session-tokens";
import type { ChatStore } from "@/core/chat/store";
import { namedScheme, ownApplicationId } from "@/core/config/build-identity";
import type { Endpoints } from "@/core/config/endpoints";
import type { ConnectDevice } from "@/core/connect/accounts";
import { consentBrowser } from "@/core/connect/browser";
import type { ThisDevice } from "@/core/device/this-device";
import { newId } from "@/core/platform/random";
import type { Hooks, Rest } from "@/session/host";
import { reactHooks } from "@/session/react-hooks";
import { consentCheck } from "./consent-check";
import { CustomCore } from "./custom-core";
import { customChatOf } from "./custom-live";

export function customCore(
  h: Hooks,
  input: {
    chat: ChatStore | undefined;
    device: ThisDevice | undefined;
    endpoints: Endpoints | undefined;
    sessions: SessionTokenSource | undefined;
  },
): CustomCore | undefined {
  const { chat, device, endpoints, sessions } = input;
  const core = h.memo(() => {
    const own: ConnectDevice | undefined =
      sessions === undefined || chat?.getSnapshot().isCompanion === true ? undefined : device?.connections(() => sessions.backendToken());
    if (chat === undefined || own?.listCustom === undefined || endpoints === undefined) return undefined;
    const list = own.listCustom.bind(own);
    return new CustomCore({
      chat: customChatOf(chat),
      device: {
        ensureEpoch: () => own.ensureEpoch(),
        read: () => list().catch(() => undefined),
        ...(own.signPermissions === undefined ? {} : { signPermissions: own.signPermissions.bind(own) }),
      },
      browser: consentBrowser(),
      callback: endpoints.connectCallback,
      returnTo: Platform.OS === "web" ? "web" : "native",
      scheme: namedScheme(ownApplicationId()),
      newId,
      check: consentCheck,
    });
  }, [chat, device, endpoints, sessions]);
  h.effect(() => {
    if (core === undefined) return;
    void core.refresh();
    const stop = chat?.subscribe(() => core.sync());
    return () => {
      stop?.();
      core.dispose();
    };
  }, [core, chat]);
  return core;
}

export const useCustomCore = (...rest: Rest<typeof customCore>): ReturnType<typeof customCore> => customCore(reactHooks, ...rest);
