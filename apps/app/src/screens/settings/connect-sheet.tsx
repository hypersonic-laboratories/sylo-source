/**
 * Before a provider's sign-in opens, over Settings → Connectors: the shared sheet (src/features/onboarding/connect/ConnectSheet.tsx),
 * presented as this stack's form sheet, on this build's accounts.
 *
 * Dev (the sample-data build): ?state=<one of Connectors' dev states>&provider=<id>, to look at the sheet for a provider only a dev state
 * offers (/settings/connect-sheet?state=offered&provider=notion).
 */
import { useLocalSearchParams } from "expo-router";
import { useLayoutEffect } from "react";

import { ConnectSheet } from "@/features/onboarding/connect/ConnectSheet";
import { setDevConnectors, useConnectorsSource } from "@/features/onboarding/connect/use-connectors";

export default function SettingsConnectSheetRoute() {
  const params = useLocalSearchParams<{ state?: string }>();
  // dev: in place before the first paint, as Connectors' own
  useLayoutEffect(() => {
    if (__DEV__ && params.state) setDevConnectors(params.state);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <ConnectSheet source={useConnectorsSource()} />;
}
