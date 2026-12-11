/**
 * Dev only: `&rm=1` on an onboarding route forces Reduce Motion (the calm twins), `&rm=0` forces it
 * off; anything else follows the system. Mirrors the lab's flag so screens verify headlessly.
 */
import { useEffect } from "react";

import { setA11yOverride } from "@/design";

export function useDevReduceMotion(flag: string | undefined) {
  useEffect(() => {
    if (!__DEV__) return;
    setA11yOverride({ reduceMotion: flag === "1" ? true : flag === "0" ? false : null });
  }, [flag]);
}
