/**
 * Devices' items for a screen: the device list's own state and the Macs your Sylo works on, as device-items.ts makes them, with the two
 * questions a page asks (which device's Remove is asked about, and which one's name is being written) held here.
 *
 *   const { items, ready } = useDeviceItems(state);
 *
 * Opening the page counts as seeing a new Mac link: the banner in Settings isn't told again on this device.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { appById } from "@/apps/registry";
import type { DevicesState } from "@/core/devices/use-devices";
import { useNow } from "@/features/things/useNow";
import { useDevMacs } from "@/features/yourmac/devSample";
import { useShowsMacs } from "@/features/yourmac/linked";
import { pauseMac, removeMac, sawLinks, stopOnMac, useMacs, useMacWork, useNotSent, usePausing, useSent } from "@/features/yourmac/live";
import { sentenceCase, useAgentName } from "@/state/onboarding";

import { type DeviceItems, deviceItems, type MacInput } from "./device-items";
import { useOpenPlace } from "./shell/context";

export function useDeviceItems(state: DevicesState, first: { asking?: string; renaming?: string } = {}): { items: DeviceItems; now: number } {
  const now = useNow();
  const [asking, ask] = useState<string | undefined>(first.asking);
  const [renaming, rename] = useState<string | undefined>(first.renaming);
  const shows = useShowsMacs();
  useDevMacs();
  const macs = useMacs();
  const work = useMacWork();
  const pausing = usePausing(macs);
  const failed = useSent((s) => s.failed);
  useNotSent();
  const sylo = sentenceCase(useAgentName());
  // read when tapped: the shell's functions are new on every render, which would rebuild the Mac items each time
  const openPlace = useOpenPlace();
  const open = useRef(openPlace);
  open.current = openPlace;
  // the page itself shows every Mac: a new link is seen
  useEffect(() => {
    if (shows && macs.length > 0) sawLinks(macs.map((mac) => mac.hostId));
  }, [shows, macs]);
  const mac = useMemo<MacInput | undefined>(
    () =>
      shows
        ? {
            macs,
            pausing,
            work,
            failed,
            syloName: sylo,
            pause: pauseMac,
            stop: stopOnMac,
            forget: removeMac,
            ...(appById("remote") ? { coding: () => open.current("/code") } : {}),
          }
        : undefined,
    [shows, macs, pausing, work, failed, sylo],
  );
  const items = deviceItems({ state, now, asking: { id: asking, ask }, renaming: { id: renaming, ask: rename }, ...(mac ? { mac } : {}) });
  return { items, now };
}
