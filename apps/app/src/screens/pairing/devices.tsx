/**
 * Devices: a link or a notification that opened the old address lands on the one list, in Settings (src/features/settings/DevicesScreen.tsx).
 */
import { Redirect } from "expo-router";

import { DEVICES_ROUTE } from "@/features/pairing/here";

export default function PairingDevices() {
  return <Redirect href={DEVICES_ROUTE as never} />;
}
