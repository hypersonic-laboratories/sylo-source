/**
 * Add a device, on a device signed in (Settings, Devices): its own first page (AddIntro: what adding does and how each kind of device starts),
 * then the shared pairing screen (PairingScreen), the adding side. Back from a code on show or the field comes to the first page again.
 * Everything comes from `useApprovePairing` (src/core/pairing/use-pairing.ts); it decides nothing.
 */
import type { ApprovePairingState } from "@/core/pairing/use-pairing";

import { AddIntro } from "./AddIntro";
import type { AddWay } from "./add-ways";
import { PairingScreen } from "./PairingScreen";

export function AddPairingScreen({
  state,
  onLeave,
  onScan,
  onDevices,
  asked,
  intro,
}: {
  state: ApprovePairingState;
  onLeave: () => void;
  onScan?: () => void;
  /** Opens Devices, where an ending that needs one removed says to go (PairingScreen). */
  onDevices?: () => void;
  /** Opened from a join notice: the page says a device asked (PairingScreen). */
  asked?: boolean;
  /**
   * The first page's ways, and Chrome's own steps where this build has them. Left out where the page goes straight on (a code the extension
   * or a link handed over, which is read at once).
   */
  intro?: { readonly ways: readonly AddWay[]; readonly onChrome?: (() => void) | undefined };
}) {
  if (intro !== undefined && asked !== true && state.isAvailable && state.step === "idle") {
    return <AddIntro ways={intro.ways} onScan={onScan} onShow={state.show} onType={state.type} onChrome={intro.onChrome} onLeave={onLeave} />;
  }
  return (
    <PairingScreen
      side="add"
      state={state}
      onLeave={onLeave}
      onScan={onScan}
      onDevices={onDevices}
      asked={asked === true}
      {...(intro === undefined || asked === true ? {} : { onBackToStart: state.stop })}
    />
  );
}
