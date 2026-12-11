/** One coding session, open (src/apps/code); on a wide window beside the list. */
import { useLocalSearchParams } from "expo-router";

import { CodeScreen } from "@/apps/code";

export default function RemoteSession() {
  const { id, fixture } = useLocalSearchParams<{ id: string; fixture?: string }>();
  return <CodeScreen sessionKey={id} fixture={fixture} />;
}
