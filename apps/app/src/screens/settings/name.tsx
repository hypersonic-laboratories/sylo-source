/** Sylo's name moved to Customize: the old link lands there (Your Sylo, the Customize tab). */
import { Redirect } from "expo-router";

import { CUSTOMIZE_HREF } from "@/features/settings/openCustomize";

export default function SettingsName() {
  return <Redirect href={CUSTOMIZE_HREF} />;
}
