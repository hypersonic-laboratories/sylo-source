/**
 * The backdrop targets: the tab content that SyloNav's glass samples.
 * On Android NavTarget nests two recorders around <TabSlot/>: expo-blur's BlurTargetView (FROST,
 * `blur`) and sylo-glass's GlassTarget (GLASS, `glass`). Both stay mounted whatever the tier, so a
 * tier change (Battery Saver, Reduce Transparency) never remounts a tab; each only re-records the
 * children's display lists by reference, so the second costs next to nothing. The capsule, circle
 * and accessory are LATER SIBLINGS of NavTarget (never inside it: glass inside its own target would
 * sample itself).
 *
 *   const targets = useNavTargets();
 *   <NavTargetContext value={targets}> <NavTarget blurRef={targets.blur} glassRef={targets.glass}>…TabSlot…</NavTarget> <SyloNav /> </NavTargetContext>
 */
import { createContext, createRef, type ReactNode, type RefObject, useState } from "react";

import type { ViewStyleProp } from "@/design";
import type { ViewRef } from "@/fx/glass";

export type NavTargets = { blur: RefObject<ViewRef | null>; glass: RefObject<ViewRef | null> };

/** One props type for every NavTarget variant (iOS/web ignore `glassRef`; Android records into it). */
export type NavTargetProps = { blurRef: NavTargets["blur"]; glassRef: NavTargets["glass"]; style?: ViewStyleProp; children: ReactNode };

/** The id of the app's one <main> on web (NavTarget). */
export const MAIN_ID = "sylo-main";

export const NavTargetContext = createContext<NavTargets | null>(null);

export function useNavTargets(): NavTargets {
  // one stable pair for the layout's life (state, not a ref: it is handed to children during render)
  const [targets] = useState<NavTargets>(() => ({ blur: createRef<ViewRef>(), glass: createRef<ViewRef>() }));
  return targets;
}
