// What the early open reads and reopens with, loaded at its first use so entry stays light. Node and the tests take this file; a phone build takes
// early-load.native.ts, which keeps them in the app's bundle (crypto-binding.native.ts says why an `import()` can reload a development build).
import type { Credential } from "../auth/credentials.ts";
import type { Environment } from "../config/endpoints.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import type { AppDevice, OpenOptions } from "./app-device.ts";

/** The kept sign-in, from the store's own module. */
export const loadCredential = async (store: DeviceStore): Promise<Credential | undefined> => (await import("../auth/credentials.ts")).loadCredential(store);

/** Reopens the kept device, never `AppDevice.open`: nothing is made, moved or written. */
export const reopenDevice = async (store: DeviceStore, environment: Environment, options: OpenOptions): Promise<AppDevice | undefined> =>
  (await import("./app-device.ts")).AppDevice.reopen(store, environment, options);

/** The device store, from the platform's own module. */
export const loadStore = async (): Promise<DeviceStore> => (await import("../platform/storage.ts")).deviceStore();
