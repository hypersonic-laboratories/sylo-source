/** A new coding session, as a screen of its own (src/apps/code): the field is ready the moment it opens. */
import { useLocalSearchParams } from "expo-router";

import { NewScreen } from "@/apps/code";

export default function RemoteNew() {
  const { fixture } = useLocalSearchParams<{ fixture?: string }>();
  return <NewScreen fixture={fixture} />;
}
