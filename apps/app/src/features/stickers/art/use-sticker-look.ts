import { useOnboarding } from "@/state/onboarding";

import type { Species } from "../../../presence/store";
import { stickerLook } from "./look";

/** The creature stickers are drawn in now, following the person's choice as they change it. */
export function useStickerLook(): Species {
  return useOnboarding((s) => stickerLook(s));
}
