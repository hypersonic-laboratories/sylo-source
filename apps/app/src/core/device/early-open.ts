// The kept device opened while the app boots: its one slow step is a hardware-backed key agreement the JS thread only waits on, so it starts at entry
// instead of when the first screen asks. It can only reopen what is kept (nothing is made, moved or written), and only once a kept sign-in is read.
import type { Credential } from "../auth/credentials.ts";
import type { Environment } from "../config/endpoints.ts";
import type { DeviceStore } from "../platform/device-store.ts";
import type { AppDevice, OpenOptions } from "./app-device.ts";
// biome-ignore lint/correctness/useImportExtensions: Metro takes early-load.native.ts over this name on a phone, and an explicit extension would skip it.
import { loadCredential, loadStore, reopenDevice } from "./early-load";

export interface EarlyDeps {
  readonly readCredential: () => Promise<Credential | undefined>;
  readonly reopen: () => Promise<AppDevice | undefined>;
}

interface Slot {
  readonly environment: Environment;
  readonly opening: Promise<AppDevice | undefined>;
}

let slot: Slot | undefined;

/** The deps over a store: reads the kept sign-in and reopens the kept device only, never `AppDevice.open`. Loaded when used, so entry stays light. */
export function earlyDeps(store: () => Promise<DeviceStore>, environment: Environment, options: OpenOptions = {}): EarlyDeps {
  return {
    readCredential: async () => loadCredential(await store()),
    reopen: async () => reopenDevice(await store(), environment, options),
  };
}

function defaultDeps(environment: Environment): EarlyDeps {
  return earlyDeps(loadStore, environment);
}

/** Starts reading the kept sign-in, and reopens the kept device when it is a session's. A second call does nothing. */
export function startEarlyOpen(environment: Environment, deps: EarlyDeps = defaultDeps(environment)): void {
  if (slot !== undefined) {
    return;
  }
  const opening = deps
    .readCredential()
    .then((credential) => (credential?.kind === "session" ? deps.reopen() : undefined))
    .catch(() => undefined);
  slot = { environment, opening };
}

/** The early open, once: a later call gets nothing. For another environment than the one it opened for, the device is closed and nothing is returned. */
export function takeEarlyOpen(environment: Environment): Promise<AppDevice | undefined> | undefined {
  const taken = slot;
  slot = undefined;
  if (taken === undefined) {
    return undefined;
  }
  if (taken.environment !== environment) {
    closeOpening(taken.opening);
    return undefined;
  }
  return taken.opening;
}

/** Lets go of the early open: the device it opened, if any, is closed (its keys leave memory). */
export function dropEarlyOpen(): void {
  const taken = slot;
  slot = undefined;
  if (taken !== undefined) {
    closeOpening(taken.opening);
  }
}

function closeOpening(opening: Promise<AppDevice | undefined>): void {
  void opening.then((device) => device?.close());
}
