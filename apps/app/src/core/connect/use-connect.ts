// The hooks a screen that connects accounts uses: the connect core for the signed-in session, and what it shows (the connection being made, the
// person's connections, whether they could be read). The core connects, removes and reads; the screen only calls it and shows the snapshot.
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import type { ChatStore } from "../chat/store.ts";
import { namedScheme, ownApplicationId } from "../config/build-identity.ts";
import type { Endpoints } from "../config/endpoints.ts";
import type { ThisDevice } from "../device/this-device.ts";
import { newId } from "../platform/random.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes browser.native.ts on phones and browser.ts on the web.
import { consentBrowser } from "./browser";
import { companionConnectDevice } from "./companion-connections.ts";
import { ConnectCore, type ConnectSnapshot } from "./connect-core.ts";

export interface ConnectInput {
  /** The chat's connection, once the person is signed in and this device is on the account. */
  readonly chat: ChatStore | undefined;
  readonly device: ThisDevice | undefined;
  readonly endpoints: Endpoints | undefined;
  /** The session's tokens: the backend token reads the person's connection records. */
  readonly sessions: SessionTokenSource | undefined;
}

/**
 * The connect core while the person is signed in, or undefined where accounts can't be connected (no chat yet, no backend, a device that can't
 * run the crypto core, unless it is a browser's companion). It reads the person's connections once it starts, and again whenever one is connected or removed on any device.
 */
export function connectCore(h: Hooks, { chat, device, endpoints, sessions }: ConnectInput): ConnectCore | undefined {
  const core = h.memo(() => {
    // a browser's companion holds no key: it connects through the keys your Sylo holds for its login, and lists what your Sylo says it holds
    const own = sessions === undefined ? undefined : device?.connections(() => sessions.backendToken());
    const connections = chat?.getSnapshot().isCompanion === true ? companionConnectDevice(chat) : own;
    if (chat === undefined || connections === undefined || endpoints === undefined) {
      return undefined;
    }
    return new ConnectCore({
      chat,
      device: connections,
      browser: consentBrowser(),
      callback: endpoints.connectCallback,
      returnTo: Platform.OS === "web" ? "web" : "native",
      scheme: namedScheme(ownApplicationId()),
      newId,
      companion: chat.getSnapshot().isCompanion === true,
    });
  }, [chat, device, endpoints, sessions]);
  h.effect(() => {
    if (core === undefined) {
      return;
    }
    void core.refresh();
    return () => core.dispose();
  }, [core]);
  return core;
}

export const useConnectCore = (...rest: Rest<typeof connectCore>): ReturnType<typeof connectCore> => connectCore(reactHooks, ...rest);

const EMPTY: ConnectSnapshot = Object.freeze({ attempt: undefined, accounts: [], status: "loading", offered: undefined, preapprovals: [] });
const NO_CORE = (): (() => void) => () => undefined;

/**
 * What the screen shows: the connection being made from this device (`attempt`, with its phase), the person's connections (`accounts`: provider,
 * label, level, lapsed, backend, never a token), `status` (`loading`, `ready`, or `unavailable` while they can't be read), and the
 * connectors your Sylo offers (`offered`: name, backend, levels, whether Composio's name shows on consent; undefined until it says).
 * Connect with `core.connect(provider, level)` straight from the tap, connect a lapsed one again with `core.reconnect(id)`, remove with
 * `core.disconnect(id)`, read again with `core.refresh()`.
 */
export function useConnections(core: ConnectCore | undefined): ConnectSnapshot {
  const snapshot = () => core?.getSnapshot() ?? EMPTY;
  return useSyncExternalStore(core?.subscribe ?? NO_CORE, snapshot, snapshot);
}
