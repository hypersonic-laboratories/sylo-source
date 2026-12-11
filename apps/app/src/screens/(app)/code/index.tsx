/** Remote's list (src/apps/code). */
import { useLocalSearchParams } from "expo-router";

import { CodeScreen } from "@/apps/code";

export default function RemoteIndex() {
  // the app writes the open session as `/code?id=…` (data/sessions.ts), so a reload of that address lands here and must open the session it names
  const { fixture, id } = useLocalSearchParams<{ fixture?: string; id?: string }>();
  return <CodeScreen sessionKey={id} fixture={fixture} />;
}
