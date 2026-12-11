/**
 * Before a provider's sign-in, over onboarding's connect step: the shared sheet (src/features/onboarding/connect/ConnectSheet.tsx),
 * presented as this stack's form sheet. The step is sample-only (release.ts keeps it off the required path), so its sheet connects in the
 * sample store, and a sheet closed without connecting is told to the step's own line.
 */
import { ConnectSheet } from "@/features/onboarding/connect/ConnectSheet";
import { useConnectors } from "@/features/onboarding/connect/connectors";
import { sampleProvider } from "@/features/onboarding/connect/sample";
import { sampleConnectors } from "@/features/onboarding/connect/use-connectors";

function closedWithoutConnecting(provider: string) {
  const known = sampleProvider(provider);
  if (!known) return;
  useConnectors.getState().begin(known);
  useConnectors.getState().cancel();
}

export default function OnboardingConnectSheetRoute() {
  return <ConnectSheet source={sampleConnectors} onCancel={closedWithoutConnecting} />;
}
