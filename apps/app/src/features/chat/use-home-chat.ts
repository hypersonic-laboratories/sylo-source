/**
 * The computer's name for the chat's words of a Sylo on the person's computer (./home-chat.ts): from the device list this device keeps
 * reading while signed in (core/devices), the way the person named it there, and in its own window as its system does ("this Mac", "this
 * PC"). In the prototype, the sample computer's.
 */

import { useSyncExternalStore } from "react";
import { MOCK } from "@/api";
import { thisComputer } from "@/core/home/copy";
import { thisSystem } from "@/features/onboarding/where/host";
import { useSession } from "@/session/session";

import { computerName } from "./home-chat";
import { useChat } from "./store";

/** The prototype's computer, for the `?state=home-*` dev states: a label as a Mac gives it, "MacBook Air on macOS 27", up to what it runs on. */
export const SAMPLE_COMPUTER = "MacBook Air";

const NO_UPDATES = (): (() => void) => () => undefined;

/**
 * The computer's name, and nothing else of the device list: a string, so the chat screen and every message's foot that read it draw again when the
 * name changes, not with each change of a list they do not draw.
 */
export function useComputerName(): string {
  const device = useChat((s) => s.home?.device);
  const core = useSession((s) => s.devices);
  const fallback = thisComputer(thisSystem);
  const read = (): string => computerName(device, core?.getSnapshot().devices ?? [], fallback);
  const name = useSyncExternalStore(core?.subscribe ?? NO_UPDATES, read, read);
  return MOCK ? SAMPLE_COMPUTER : name;
}
