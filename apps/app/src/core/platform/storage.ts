import { deleteItemAsync, getItemAsync, setItemAsync } from "expo-secure-store";
import { Platform } from "react-native";
import { inDesktopWindow } from "../companion/web-login.ts";
import { buildSettings } from "../config/build-settings.ts";
import { type Environment, environmentFor } from "../config/endpoints.ts";
import { windowNative } from "../desktop/native-window.ts";
import { serverTeller } from "../desktop/shown-server.ts";
import { installPinState, type PinState, pinState } from "../server/install-pin.ts";
import { PIN_KEY, type Pin } from "../server/pin.ts";
import { setPinned } from "../server/pinned.ts";
import { ownServerOn } from "../server/switch.ts";
import type { DeviceStore } from "./device-store.ts";
import { type EnvironmentStore, environmentStore, isServerNamespace, namespaceName, StoreClosed } from "./environment-store.ts";

/**
 * Where this install can keep a server of the person's own: a phone, in its secure store, or the desktop app's window, in its page storage. A
 * browser tab never: what a page keeps is any script's on its origin, and a tab's origin is Sylo's own web app.
 */
const PIN_PLACE = pinPlace();

function pinPlace(): "phone" | "window" | undefined {
  if (Platform.OS === "ios" || Platform.OS === "android") {
    return "phone";
  }
  return Platform.OS === "web" && inDesktopWindow() ? "window" : undefined;
}

/**
 * The platform's store. The web has nothing like the Keychain: what's kept there is readable by any script on the page's origin. A phone's is
 * its build's environment's alone (./environment-store.ts); a page's origin is already one environment's, and so is the desktop app's own id.
 * The desktop window pinned to a server keeps that server's names apart in its page storage; with no pin it keeps the page's storage as it is.
 */
export function deviceStore(): DeviceStore {
  return Platform.OS === "web" ? (pinnedWindow()?.store ?? webStore()) : phoneStore().store;
}

/**
 * Whether this launch leaves alone what the phone keeps outside the store, as another environment's (./environment-store.ts `leavesKept`); on the
 * web only in the desktop window pinned to a server, whose cache and bar's snapshot may be the window's own from before the pin.
 */
export function leavesKept(): Promise<boolean> {
  return Platform.OS === "web" ? (pinnedWindow()?.leavesKept() ?? Promise.resolve(false)) : phoneStore().leavesKept();
}

/** Someone signed in to this build's environment on this phone, or to its server in the pinned window (./environment-store.ts `signedIn`). Never rejects. */
export async function signedInHere(): Promise<void> {
  await (Platform.OS === "web" ? pinnedWindow() : phoneStore())?.signedIn().catch(() => undefined);
}

/** Whether another environment's state is on this phone, or may be (./environment-store.ts `sharesPhone`); on the web only in the pinned window. */
export function sharesPhone(): Promise<boolean> {
  return Platform.OS === "web" ? (pinnedWindow()?.sharesPhone() ?? Promise.resolve(false)) : phoneStore().sharesPhone();
}

/** Whether this install can keep a server of the person's own, whatever the build: a phone or the desktop window, never a browser tab. */
export function keepsPin(): boolean {
  return PIN_PLACE !== undefined;
}

/** Whether this build offers a server of the person's own on this install: a phone or the desktop window, in a build the switch lists. */
const OFFERED = PIN_PLACE !== undefined && ownServerOn(buildSettings().env);
// what a pinned install hides is hidden from the first moment a build that offers a server runs, until its pin is read (core/server/pinned.ts)
if (OFFERED) {
  setPinned("unknown");
}

// the desktop window's native side shows the server the window is on where the page doesn't paint (core/desktop/shown-server.ts); nothing else is told
const tellServer = PIN_PLACE === "window" ? serverTeller(() => windowNative()?.invoke) : undefined;

/**
 * The app's one pin state (core/server/install-pin.ts): read only on a phone or in the desktop window, in a build whose environment the switch
 * lists, from the install's store as it is, outside every namespace. The window's page storage answers at once, so its pin is known before
 * anything starts, and a window with no pin starts in the same turn as it always did.
 */
export const installPins: PinState = pinState({
  offered: OFFERED,
  environment: buildSettings().env || "local",
  raw: () => rawStore(),
  ...(PIN_PLACE === "window" ? { readNow: () => pageStorage()?.getItem(PIN_KEY) ?? undefined } : {}),
  onPin: (pin) => {
    setPinned(pin === undefined ? "no" : "yes", pin === undefined ? undefined : edgeOriginOf(pin.connect), pin);
    tellServer?.(pin);
  },
});
installPinState(installPins);

/** The edge's https origin from its WebSocket address. */
function edgeOriginOf(connect: string): string | undefined {
  const url = URL.parse(connect);
  return url === null ? undefined : `https://${url.host}`;
}

/** The install's pin (core/server/install-pin.ts `PinState.read`). */
export function installPin(): Promise<Pin | undefined> {
  return installPins.read();
}

/** The install's store as it is, with no namespace: where the pin lives. A phone's secure store, or the desktop window's page storage. */
export function rawStore(): DeviceStore {
  return Platform.OS === "web" ? webStore() : nativeStore();
}

// One for the install: the marker is read once, whichever of the app's stores asks first, and again only when the install is rebuilt for
// another server (`replaceStore`).
let phone: LeavableStore | undefined;
// The desktop window's, for as long as it is pinned to one server: none with no pin, whose store is the page's storage as it always was.
let page: LeavableStore | undefined;

type LeavableStore = EnvironmentStore & { readonly leave?: () => void };

function phoneStore(): LeavableStore {
  phone ??= installPins.offered ? pinnedStoreOf(nativeStore(), builtFor(), installPins) : environmentStoreOf(nativeStore(), builtFor());
  return phone;
}

/**
 * The desktop window's store while it is pinned to a server, or may be (a page storage that refused the pin's read): that server's namespace,
 * kept apart under its own names. Undefined in a browser tab, in a build that offers no server, and in a window whose pin is read and is none.
 */
function pinnedWindow(): LeavableStore | undefined {
  if (PIN_PLACE !== "window" || !installPins.offered) {
    return undefined;
  }
  const now = installPins.now();
  if (now.known && now.pin === undefined) {
    return undefined;
  }
  page ??= windowStoreOf(webStore());
  return page;
}

function windowStoreOf(raw: DeviceStore): LeavableStore {
  return pinnedStoreOf(raw, builtFor(), installPins, (namespace) =>
    isServerNamespace(namespace) ? environmentStore(raw, namespace, { apart: true }) : plainStoreOf(raw),
  );
}

/**
 * The person chose, changed or left their server (session/owner.ts): the next `deviceStore()` is a new store, judged for the namespace the
 * install's pin names now. A holder of the old one must take the new one; the shelf and the device key their queues by the store object.
 */
export function replaceStore(): void {
  phone = undefined;
  page = undefined;
}

/** As `replaceStore`, for a server that was left: whatever still holds its store writes nothing more under a name that may be set up again. */
export function leaveStore(): void {
  phone?.leave?.();
  page?.leave?.();
  phone = undefined;
  page = undefined;
}

/** The store of the server of `keyId`, before the install is pinned to it (session/owner.ts `chooseServer`). */
export function serverStore(keyId: string): DeviceStore {
  const environment = builtFor();
  if (environment === undefined) {
    throw new Error("a build that names no environment keeps no server's namespace");
  }
  const space = namespaceName(environment, keyId);
  const kept = Platform.OS === "web" ? environmentStore(webStore(), space, { apart: true }) : environmentStore(nativeStore(), space);
  return { ...kept.store, space };
}

/** Deletes every name the server's namespace wrote (./environment-store.ts `erase`); refused for an environment's own namespace. */
export async function eraseServerNamespace(): Promise<void> {
  const erase = Platform.OS === "web" ? pinnedWindow()?.erase : phoneStore().erase;
  if (erase === undefined) {
    throw new Error("this install keeps no server's namespace");
  }
  await erase();
}

/**
 * A build that offers a server of the person's own reads the pin before the marker: the namespace is the environment's, or the environment
 * and the pinned server's key id. Until the pin is read nothing is read or kept, as while the store won't say whose it is. `storeOf` makes
 * the namespace's store: the phone's judges the marker; the window's keeps a server's names apart and its own plain.
 */
function pinnedStoreOf(
  raw: DeviceStore,
  environment: Environment | undefined,
  pins: PinState,
  storeOf: (namespace: string) => EnvironmentStore = (namespace) => environmentStore(raw, namespace),
): LeavableStore {
  if (environment === undefined) {
    return environmentStoreOf(raw, undefined);
  }
  let inner: Promise<EnvironmentStore> | undefined;
  const judged = (): Promise<EnvironmentStore | undefined> => {
    if (inner === undefined) {
      const mine = pins.read().then((pin) => {
        space = namespaceName(environment, pin?.keyId);
        return storeOf(space);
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
  return environment === undefined ? plainStoreOf(raw) : environmentStore(raw, environment);
}

/** A store as it is, every name its own: a phone's in a build that names no environment, and the desktop window's page storage with no pin. */
function plainStoreOf(raw: DeviceStore): EnvironmentStore {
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
  return {
    get: async (key) => pageStorage()?.getItem(key) ?? undefined,
    set: async (key, value) => pageStorage()?.setItem(key, value),
    delete: async (key) => pageStorage()?.removeItem(key),
  };
}

// Storage can be switched off (private modes, blocked site data): the app then keeps nothing between visits.
function pageStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
