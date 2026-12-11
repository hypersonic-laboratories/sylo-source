/**
 * /remote is Code's old address (Remote became Code): it kept working for good, with its query and hash. Code's page: app/(app)/code/index.tsx.
 */
import { type Href, Redirect, useLocalSearchParams } from "expo-router";
import { Platform } from "react-native";

import { codeHref } from "@/apps/code/code-route";

export default function RemoteRoute() {
  const query = useLocalSearchParams();
  const hash = Platform.OS === "web" && typeof window !== "undefined" ? window.location.hash : "";
  return <Redirect href={codeHref(undefined, query, hash) as Href} />;
}
