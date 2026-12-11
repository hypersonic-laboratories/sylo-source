/** The pill the person chose, kept for the session: a card opened and closed again, or another tab visited, leaves the list as it was. */
import { create } from "zustand";

import type { Pill } from "./model";

export const useIdeaPill = create<{ pill: Pill; choose: (pill: Pill) => void }>()((set) => ({ pill: "all", choose: (pill) => set({ pill }) }));
