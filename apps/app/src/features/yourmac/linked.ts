/**
 * Whether this window lists the Macs linked to your Sylo (in Devices, with Pause and Remove): a build that has them (`RELEASE.yourMac`), and
 * a window without hands of its own, where Computer use stands in their place.
 */
import { useHands } from "@/features/hands/store";
import { RELEASE } from "@/release";

export function useShowsMacs(): boolean {
  const hasHands = useHands((s) => !!s.state);
  return RELEASE.yourMac && !hasHands;
}
