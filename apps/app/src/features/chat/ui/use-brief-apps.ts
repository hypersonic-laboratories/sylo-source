/** The apps a brief's items came from, as this device's connected accounts tell (./brief-marks.ts): read once per card, not once per item. */
import { useMemo } from "react";
import { useConnectorsSource, useConnectorsState } from "@/features/onboarding/connect/use-connectors";
import { type BriefApps, briefApps } from "./brief-marks";

export function useBriefApps(): BriefApps {
  const { accounts } = useConnectorsState(useConnectorsSource());
  return useMemo(() => briefApps(accounts), [accounts]);
}
