/**
 * Use another device, on a device with no account yet: the shared pairing screen (PairingScreen), the using side. Everything comes from
 * `useJoinPairing` (src/core/pairing/use-pairing.ts); it decides nothing.
 */
import type { JoinPairingState } from "@/core/pairing/use-pairing";

import { PairingScreen } from "./PairingScreen";

export function JoinPairingScreen({ state, onLeave, onScan }: { state: JoinPairingState; onLeave: () => void; onScan?: () => void }) {
  return <PairingScreen side="use" state={state} onLeave={onLeave} onScan={onScan} />;
}
