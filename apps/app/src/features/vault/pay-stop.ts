/**
 * The one tap that stops your Sylo paying (the client protocol's rule 662), as the Wallet's switch reads and sets it: from the chat in a
 * signed-in build (core/vault/use-cards.ts `usePayStop`), so a browser's companion can stop payments too, and only a phone lets them go
 * again; the sample story keeps its own. While it's on, no purchase of any kind is approved on this phone.
 *
 *   const stop = usePayStopControl();
 *   stop.on · stop.pending · stop.canResume
 *   stop.set(true)   // stopped, on every device
 */
import { create } from "zustand";

import { MOCK } from "@/api";
import { usePayStop } from "@/core/vault/use-cards";
import { useSession } from "@/session/session";

/** The sample story's stop, in memory: a relaunch starts with it off. */
const useSampleStop = create<{ on: boolean }>()(() => ({ on: false }));

/** Dev only: the sample story's stop, set as a tap would (/settings/wallet?stop=1). */
export const payStopDev = { set: (on: boolean) => useSampleStop.setState({ on }) };

export type PayStopControl = {
  on: boolean;
  /** This device asked, and your Sylo hasn't said it back yet. */
  pending: boolean;
  /** Whether this device may let your Sylo pay again: a browser's companion may only stop it. */
  canResume: boolean;
  /** Whether there is a Sylo to tell: none before the chat is up. */
  available: boolean;
  set: (on: boolean) => void;
};

export function usePayStopControl(): PayStopControl {
  const chat = useSession((s) => s.chat);
  const live = usePayStop(chat);
  const sample = useSampleStop((s) => s.on);
  if (MOCK) return { on: sample, pending: false, canResume: true, available: true, set: (on) => useSampleStop.setState({ on }) };
  if (!chat) return { on: false, pending: false, canResume: false, available: false, set: () => {} };
  const canResume = chat.getSnapshot().isCompanion !== true;
  return { on: live.on, pending: live.pending, canResume, available: true, set: (on) => chat.setPayStop(on) };
}
