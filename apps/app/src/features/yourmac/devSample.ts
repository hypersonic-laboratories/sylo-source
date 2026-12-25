/**
 * Your Mac's sample looks, for the lab and headless looks (`/settings/your-mac?macs=working`, and `/settings?macs=working` for the new-link
 * banner). Dev only: a release never reaches `seedMacs`.
 *
 *   on        one Mac, ready, linked a month ago
 *   working   one Mac working in Mail (Stop shows), linked an hour ago (the new-link banner shows)
 *   paused    one Mac paused (no Pause: only the Mac resumes)
 *   locked    one Mac locked, working in Notes
 *   asleep    one Mac asleep since this morning, listed without its name
 *   two       a Mac working in Mail and one asleep
 *   bison     "Bison", ready, on the computer ?state=machine of Devices samples (features/pairing/device-samples.ts)
 *   pc        a Windows PC "Desk", ready, linked an hour ago (the new-link banner shows), beside a Mac
 */
import type { ListedHost } from "@sylo/protocol/client/frames";
import { useGlobalSearchParams } from "expo-router";
import { useEffect } from "react";

import { useSampleMacs } from "./live";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const SAMPLE_MACHINE = __DEV__ ? (require("../pairing/device-samples") as typeof import("../pairing/device-samples")).SAMPLE_MACHINE : undefined;

export const MAC_LOOKS = ["on", "working", "paused", "locked", "asleep", "two", "bison", "pc"] as const;
export type MacLook = (typeof MAC_LOOKS)[number];

export function seedMacs(now: number, look: MacLook): void {
  const hour = 3_600_000;
  const mac = (hostId: string, extra: Partial<ListedHost>): ListedHost =>
    ({ hostId, platform: "macos", state: "ready", since: now - hour, linkedAt: now - 30 * 24 * hour, label: "Studio", ...extra }) as ListedHost;
  const asleep = (hostId: string) => mac(hostId, { state: "offline", since: now - 6 * hour, label: undefined });
  const looks: Record<MacLook, ListedHost[]> = {
    on: [mac("mac-1", {})],
    working: [mac("mac-1", { acting: "mail", linkedAt: now - hour, label: "MacBook Air" })],
    paused: [mac("mac-1", { state: "paused" })],
    locked: [mac("mac-1", { state: "locked", acting: "notes" })],
    asleep: [asleep("mac-1")],
    two: [mac("mac-1", { acting: "mail" }), asleep("mac-2")],
    bison: [mac("mac-1", { label: "Bison", machine: SAMPLE_MACHINE ?? "", linkedAt: now - 12 * 24 * hour })],
    pc: [mac("mac-1", {}), mac("pc-1", { platform: "windows", label: "Desk", linkedAt: now - hour })],
  };
  useSampleMacs.setState({ hosts: looks[look] });
}

/** Dev: `?macs=<look>` on the page shows that sample in place of the account's Macs. */
export function useDevMacs(): void {
  const { macs } = useGlobalSearchParams<{ macs?: string }>();
  useEffect(() => {
    const look = MAC_LOOKS.find((each) => each === macs);
    if (__DEV__ && look) seedMacs(Date.now(), look);
  }, [macs]);
}
