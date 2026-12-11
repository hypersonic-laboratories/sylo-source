// What the early open reads and reopens with on a phone: a `require` at first use, not an `import()`, so a development build fetches no bundle of
// its own for them (crypto-binding.native.ts says why that can reload the app). Still loaded only when the early open runs.
import type { Credential } from "../auth/credentials.ts";
import type { Environment } from "../config/endpoints.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import type { AppDevice, OpenOptions } from "./app-device.ts";

/** The kept sign-in, from the store's own module. */
export const loadCredential = async (store: DeviceStore): Promise<Credential | undefined> =>
  // biome-ignore lint/style/noCommonJs: a require is bundled with the app, where an import() is a bundle of its own in a development build.
  (require("../auth/credentials.ts") as typeof import("../auth/credentials.ts")).loadCredential(store);

/** Reopens the kept device, never `AppDevice.open`: nothing is made, moved or written. */
export const reopenDevice = async (store: DeviceStore, environment: Environment, options: OpenOptions): Promise<AppDevice | undefined> =>
  // biome-ignore lint/style/noCommonJs: a require is bundled with the app, where an import() is a bundle of its own in a development build.
  (require("./app-device.ts") as typeof import("./app-device.ts")).AppDevice.reopen(store, environment, options);

/** The device store, from the platform's own module. */
// biome-ignore lint/style/noCommonJs: a require is bundled with the app, where an import() is a bundle of its own in a development build.
export const loadStore = async (): Promise<DeviceStore> => (require("../platform/storage.ts") as typeof import("../platform/storage.ts")).deviceStore();
