import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
import { Platform } from "react-native";
import { buildSettings } from "../config/build-settings.ts";
import { type Environment, environmentFor } from "../config/endpoints.ts";
import type { DeviceStore } from "./device-store.ts";
import { type EnvironmentStore, environmentStore } from "./environment-store.ts";

/**
 * The platform's store. The web has nothing like the Keychain: what's kept there is readable by any script on the page's origin. A phone's is
 * its build's environment's alone (./environment-store.ts); a page's origin is already one environment's, and so is the desktop app's own id.
 */
export function deviceStore(): DeviceStore {
  return Platform.OS === "web" ? webStore() : phoneStore().store;
}

/** Whether this launch leaves alone what the phone keeps outside the store, as another environment's (./environment-store.ts `leavesKept`); never on the web. */
export function leavesKept(): Promise<boolean> {
  return Platform.OS === "web" ? Promise.resolve(false) : phoneStore().leavesKept();
}

/** Someone signed in to this build's environment on this phone (./environment-store.ts `signedIn`). Never rejects. */
export async function signedInHere(): Promise<void> {
  if (Platform.OS !== "web") {
    await phoneStore()
      .signedIn()
      .catch(() => undefined);
  }
}

/** Whether another environment's state is on this phone, or may be (./environment-store.ts `sharesPhone`); never on the web. */
export function sharesPhone(): Promise<boolean> {
  return Platform.OS === "web" ? Promise.resolve(false) : phoneStore().sharesPhone();
}

// One for the app's run: the marker is read once, whichever of the app's stores asks first.
let phone: EnvironmentStore | undefined;

function phoneStore(): EnvironmentStore {
  phone ??= environmentStoreOf(nativeStore(), builtFor());
  return phone;
}

/** A build whose settings name no environment starts nothing (the app says so): its store is the phone's as it is. */
function environmentStoreOf(raw: DeviceStore, environment: Environment | undefined): EnvironmentStore {
  if (environment !== undefined) {
    return environmentStore(raw, environment);
  }
  return {
    store: raw,
    keeping: async () => ({ names: "own" }),
    leavesKept: async () => false,
    signedIn: async () => undefined,
    sharesPhone: async () => false,
  };
}

function builtFor(): Environment | undefined {
  try {
    return environmentFor(buildSettings());
  } catch {
    return undefined;
  }
}

function nativeStore(): DeviceStore {
  return {
    get: async (key) => (await getItemAsync(key)) ?? undefined,
    set: (key, value) => setItemAsync(key, value),
    delete: (key) => deleteItemAsync(key),
  };
}

function webStore(): DeviceStore {
  // Storage can be switched off (private modes, blocked site data): the app then keeps nothing between visits.
  const storage = (): Storage | undefined => {
    try {
      return globalThis.localStorage;
    } catch {
      return undefined;
    }
  };
  return {
    get: async (key) => storage()?.getItem(key) ?? undefined,
    set: async (key, value) => storage()?.setItem(key, value),
    delete: async (key) => storage()?.removeItem(key),
  };
}
