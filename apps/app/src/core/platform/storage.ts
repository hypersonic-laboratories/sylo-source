import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
import { Platform } from "react-native";
import { buildSettings } from "../config/build-settings.ts";
import { type Environment, environmentFor } from "../config/endpoints.ts";
import { type PinState, pinState } from "../server/install-pin.ts";
import type { Pin } from "../server/pin.ts";
import { setPinned } from "../server/pinned.ts";
import { ownServerOn } from "../server/switch.ts";
import type { DeviceStore } from "./device-store.ts";
import { type EnvironmentStore, environmentStore, namespaceName, StoreClosed } from "./environment-store.ts";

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

/**
 * The app's one pin state (core/server/install-pin.ts): read only on a phone, in a build whose environment the switch lists, from the phone's
 * store as it is, outside every namespace.
 */
export const installPins: PinState = pinState({
  offered: (Platform.OS === "ios" || Platform.OS === "android") && ownServerOn(buildSettings().env),
  environment: buildSettings().env || "local",
  raw: () => nativeStore(),
  onPin: (pin) => setPinned(pin === undefined ? "no" : "yes", pin === undefined ? undefined : edgeOriginOf(pin.connect), pin),
});
// what a pinned install hides is hidden from the first moment a build that offers a server runs, until its pin is read (core/server/pinned.ts)
if (installPins.offered) {
  setPinned("unknown");
}

/** The edge's https origin from its WebSocket address. */
function edgeOriginOf(connect: string): string | undefined {
  const url = URL.parse(connect);
  return url === null ? undefined : `https://${url.host}`;
}

/** The install's pin (core/server/install-pin.ts `PinState.read`). */
export function installPin(): Promise<Pin | undefined> {
  return installPins.read();
}

/** The phone's secure store as it is, with no namespace: where the pin lives. */
export function phoneRawStore(): DeviceStore {
  return nativeStore();
}

// One for the install: the marker is read once, whichever of the app's stores asks first, and again only when the install is rebuilt for
// another server (`replaceStore`).
let phone: LeavableStore | undefined;

type LeavableStore = EnvironmentStore & { readonly leave?: () => void };

function phoneStore(): LeavableStore {
  phone ??= installPins.offered ? pinnedStoreOf(nativeStore(), builtFor(), installPins) : environmentStoreOf(nativeStore(), builtFor());
  return phone;
}

/**
 * The person chose, changed or left their server (session/owner.ts): the next `deviceStore()` is a new store, judged for the namespace the
 * install's pin names now. A holder of the old one must take the new one; the shelf and the device key their queues by the store object.
 */
export function replaceStore(): void {
  phone = undefined;
}

/** As `replaceStore`, for a server that was left: whatever still holds its store writes nothing more under a name that may be set up again. */
export function leaveStore(): void {
  phone?.leave?.();
  phone = undefined;
}

/** The store of the server of `keyId`, before the install is pinned to it (session/owner.ts `chooseServer`). */
export function serverStore(keyId: string): DeviceStore {
  const environment = builtFor();
  if (environment === undefined) {
    throw new Error("a build that names no environment keeps no server's namespace");
  }
  const space = namespaceName(environment, keyId);
  return { ...environmentStore(nativeStore(), space).store, space };
}

/** Deletes every name the server's namespace wrote (./environment-store.ts `erase`); refused for an environment's own namespace. */
export async function eraseServerNamespace(): Promise<void> {
  const erase = phoneStore().erase;
  if (erase === undefined) {
    throw new Error("this install keeps no server's namespace");
  }
  await erase();
}

/**
 * A build that offers a server of the person's own reads the pin before the marker: the namespace is the environment's, or the environment
 * and the pinned server's key id. Until the pin is read nothing is read or kept, as while the store won't say whose it is.
 */
function pinnedStoreOf(raw: DeviceStore, environment: Environment | undefined, pins: PinState): LeavableStore {
  if (environment === undefined) {
    return environmentStoreOf(raw, undefined);
  }
  let inner: Promise<EnvironmentStore> | undefined;
  const judged = (): Promise<EnvironmentStore | undefined> => {
    if (inner === undefined) {
      const mine = pins.read().then((pin) => {
        space = namespaceName(environment, pin?.keyId);
        return environmentStore(raw, space);
      });
      inner = mine;
      mine.catch(() => {
        if (inner === mine) {
          inner = undefined;
        }
      });
    }
    return inner.catch(() => undefined);
  };
  const closed = () => new StoreClosed("the device's store didn't say which environment it is");
  let isLeft = false;
  let space: string | undefined;
  return {
    leave: () => {
      isLeft = true;
    },
    store: {
      // as judged, or as it would be now; none until the pin is read, before which the install makes nothing that writes
      get space() {
        const now = pins.now();
        return space ?? (now.known ? namespaceName(environment, now.pin?.keyId) : undefined);
      },
      get: async (key) => (await judged())?.store.get(key),
      set: async (key, value) => {
        const store = await judged();
        if (store === undefined) {
          throw closed();
        }
        if (isLeft) {
          throw new StoreClosed("this server was left");
        }
        await store.store.set(key, value);
      },
      delete: async (key) => {
        const store = await judged();
        if (store === undefined) {
          throw closed();
        }
        await store.store.delete(key);
      },
    },
    keeping: async () => (await judged())?.keeping() ?? { names: "closed" },
    leavesKept: async () => (await judged())?.leavesKept() ?? true,
    signedIn: async () => {
      const store = await judged();
      if (!isLeft) {
        await store?.signedIn();
      }
    },
    sharesPhone: async () => (await judged())?.sharesPhone() ?? true,
    erase: async () => {
      const store = await judged();
      if (store?.erase === undefined) {
        throw new Error("this install keeps no server's namespace");
      }
      await store.erase();
    },
  };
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
