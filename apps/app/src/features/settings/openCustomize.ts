/**
 * Settings → Customize: the Name row and Appearance's avatar row open Your Sylo on its Customize tab, where the name and the avatar are
 * changed now. Settings steps aside: the phone's sheet pops back to Your Sylo (the page Settings was opened from) and shows the tab,
 * the web beside the sidebar closes the modal and opens the panel on it.
 *
 *   const open = useOpenCustomize();
 *   <Row title="Name" detail={name} chevron onPress={open} />
 */
import { type Href, router } from "expo-router";
import { useCallback } from "react";

import { duration, ms } from "@/design";
import { opensAsPanel, openYourSylo } from "@/features/sylo/open";

import { useSettingsShell } from "./shell/context";

export const CUSTOMIZE_HREF = "/sylo?section=customize" as Href;

export function useOpenCustomize(): () => void {
  const shell = useSettingsShell();
  return useCallback(() => {
    if (opensAsPanel()) {
      shell.close();
      setTimeout(() => openYourSylo({ section: "customize" }), ms(duration.quick) + 50);
      return;
    }
    router.dismissTo(CUSTOMIZE_HREF);
  }, [shell]);
}
