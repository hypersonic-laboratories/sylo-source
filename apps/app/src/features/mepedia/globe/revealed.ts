/**
 * Whether this install has seen its globe arrive: Mepedia's first moment plays once (MepediaScreen), and a globe born during onboarding
 * (features/onboarding/born) is that first moment, so Mepedia doesn't play its own after it. MMKV; localStorage on the web.
 */
import { kv } from "@/state/storage";

const REVEALED = "sylo.mepedia.revealed";

export function globeRevealed(): boolean {
  return kv.getBoolean(REVEALED) === true;
}

export function markGlobeRevealed(): void {
  kv.set(REVEALED, true);
}
