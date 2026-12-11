/** Keeps the host told where the Sylo's computer is called, in the desktop window only (./place.ts). */
import { useEffect } from "react";

import { useDevices } from "@/core/devices/use-devices";
import { useChat } from "@/features/chat/store";
import { useSession } from "@/session/session";

import { homePlace } from "./place";
import { HANDS_HERE, hands } from "./store";

export function useHomePlace(): void {
  const device = useChat((s) => (s.home?.where === "home" ? s.home.device : undefined));
  const { devices } = useDevices(useSession((s) => s.devices));
  const place = homePlace(device, devices);
  const id = place?.device;
  const name = place?.name;
  useEffect(() => {
    if (HANDS_HERE && id !== undefined && name !== undefined) void hands.place(id, name);
  }, [id, name]);
}
