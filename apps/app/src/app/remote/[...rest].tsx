/**
 * /remote/<id>, /remote/new and /remote/settings are Code's old addresses (Remote became Code): they kept working for good, with their query and hash.
 * Code's pages: app/(app)/code.
 */
import { type Href, Redirect, useLocalSearchParams } from "expo-router";
import { Platform } from "react-native";

import { codeHref } from "@/apps/code/code-route";

export default function RemotePageRoute() {
  const { rest, ...query } = useLocalSearchParams<{ rest: string[] }>();
  const hash = Platform.OS === "web" && typeof window !== "undefined" ? window.location.hash : "";
  return <Redirect href={codeHref(rest, query, hash) as Href} />;
}
