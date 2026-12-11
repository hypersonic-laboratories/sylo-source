/** One installed item's page: the screen lives in src/features/installed/InstalledItemScreen.tsx. It is handed the pod app's figures here, as the feature may not reach into an app's folder. */
import { usePodFigures } from "@/apps/pod-figures";
import { InstalledItemScreen } from "@/features/installed/InstalledItemScreen";

export default function SettingsInstalledItemRoute() {
  return <InstalledItemScreen usePodFigures={usePodFigures} />;
}
