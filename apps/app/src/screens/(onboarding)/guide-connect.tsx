/**
 * Connect your email, from the onboarding guide: the shared connect sheet (src/features/onboarding/connect/ConnectSheet.tsx), the one
 * Settings → Connectors opens, on the same source (the person's real accounts through the connect core; the sample store in the
 * sample-data build), presented as this stack's form sheet over the guide. The guide follows how the connection goes and ends
 * (features/onboarding/guide/use-guide.ts); a sheet closed without connecting is told to the guide's creature.
 *
 * Opened with no guide under it (a reload on the web, a typed address), the sheet could only close onto nothing (it goes back, and there
 * is no back), so its Cancel and Continue would strand the person: the guide opens instead, where Connect brings the sheet back over it.
 */
import { type Href, Redirect, router } from "expo-router";
import { useState } from "react";

import { ConnectSheet } from "@/features/onboarding/connect/ConnectSheet";
import { useConnectorsSource } from "@/features/onboarding/connect/use-connectors";
import { tellGuide } from "@/features/onboarding/guide/news";

const closed = () => tellGuide({ kind: "sheet-closed" });

export default function GuideConnectRoute() {
  const source = useConnectorsSource();
  // what was under the sheet as it opened: the guide, pushed from; nothing, on a reload or a typed address
  const [under] = useState(() => router.canGoBack());
  if (!under) return <Redirect href={"/guide" as Href} />;
  // closed with nothing connected, at a provider's steps or before a mailbox was picked: the creature says the same either way
  return <ConnectSheet source={source} onCancel={closed} onCancelPick={closed} />;
}
