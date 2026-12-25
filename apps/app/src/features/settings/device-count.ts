/** How many computers, phones and Macs are on the account, for Settings' Devices row: a Mac and its device are one computer. Undefined until this device has read the list. */
import { MOCK } from "@/api/config";
import { useDevices } from "@/core/devices/use-devices";
import { useShowsMacs } from "@/features/yourmac/linked";
import { useMacs } from "@/features/yourmac/live";
import { useSession } from "@/session/session";
import { countEntries } from "./device-items";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const samples = __DEV__ && MOCK ? (require("@/features/pairing/device-samples") as typeof import("@/features/pairing/device-samples")) : undefined;

export function useDeviceCount(): number | undefined {
  const state = useDevices(useSession((s) => s.devices));
  const macs = useMacs();
  const counted = useShowsMacs() ? macs : [];
  if (samples) return countEntries(samples.sampleDevices(undefined, 0), counted);
  return state.state === "ready" ? countEntries(state, counted) : undefined;
}
