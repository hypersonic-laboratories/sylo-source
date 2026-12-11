// The hooks the web build's session and screens use for a browser's companion login: the core for this browser, the login as a screen shows
// it, and the chat's input for a login that is kept. The core keeps and proves the login; a screen only shows what these give.

import { Platform } from "react-native";
import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { SignInClient } from "../auth/sign-in-client.ts";
import { NoCredentials } from "../chat/connection.ts";
import type { ChatInput } from "../chat/use-chat.ts";
import type { Endpoints } from "../config/endpoints.ts";
// biome-ignore lint/correctness/useImportExtensions: without an extension, Metro takes crypto.native.ts on phones and crypto.ts on the web.
import { openCrypto } from "../device/crypto";
import type { DeviceStore } from "../platform/device-store.ts";
import { indexedDbCacheKeys } from "./companion-cache.ts";
import { CompanionCore, type CompanionSnapshot } from "./companion-core.ts";
import { browserIndexedDb, indexedDbShelf } from "./session-key.ts";

/** The companion core of this browser, reading what it kept at once, or undefined off the web or where the build reaches no backend. */
export function companionCore(h: Hooks, store: DeviceStore, endpoints: Endpoints | undefined, client: SignInClient | undefined): CompanionCore | undefined {
  const core = h.memo(() => {
    if (Platform.OS !== "web" || endpoints === undefined || client === undefined) {
      return undefined;
    }
    const env = endpoints.env;
    return new CompanionCore({
      store,
      shelf: indexedDbShelf(browserIndexedDb()),
      cacheKeys: indexedDbCacheKeys(browserIndexedDb()),
      crypto: () => openCrypto(env),
      client,
    });
  }, [store, endpoints, client]);
  h.effect(() => {
    void core?.load();
  }, [core]);
  return core;
}

export const useCompanionCore = (...rest: Rest<typeof companionCore>): ReturnType<typeof companionCore> => companionCore(reactHooks, ...rest);

export interface CompanionState {
  /** `loading` until what the browser kept is read; `none` with how the last login ended in this visit; `kept` with its end. */
  readonly login: CompanionSnapshot;
  /** Logs this browser out: its key, its grant and its session go, and the session is signed out at the backend (client protocol, rule 255). */
  signOut(): Promise<void>;
}

const NO_STORE = (): (() => void) => () => undefined;
const NONE: CompanionSnapshot = Object.freeze({ state: "none" });

/** The browser's login as a screen shows it, re-rendered when it changes. */
export function companion(h: Hooks, core: CompanionCore | undefined): CompanionState {
  const snapshot = () => core?.getSnapshot() ?? NONE;
  const login = h.external(core?.subscribe ?? NO_STORE, snapshot);
  return h.memo(() => ({ login, signOut: () => core?.end({ reason: "signed_out" }) ?? Promise.resolve() }), [login, core]);
}

export const useCompanion = (...rest: Rest<typeof companion>): ReturnType<typeof companion> => companion(reactHooks, ...rest);

/**
 * What the chat connects with for a kept login: the companion session's edge token, and the core proving each connection. A session the
 * backend no longer takes ended with its grant, so the login ends here too and the browser shows its login page.
 */
export function companionChatInput(core: CompanionCore, url: string): ChatInput {
  return {
    url,
    token: async () => {
      const tokens = core.tokens();
      if (tokens === undefined) {
        throw new NoCredentials("signed_out");
      }
      try {
        return await tokens.edgeToken();
      } catch (error) {
        if (error instanceof NoCredentials && error.reason === "signed_out") {
          await core.end({ reason: "ended" });
        }
        throw error;
      }
    },
    tokenFailed: (failed) => core.tokens()?.letGo(failed),
    companion: { prove: (activationKey, challenge) => core.prove(activationKey, challenge), ended: (how) => void core.end(how), home: () => core.home() },
  };
}
