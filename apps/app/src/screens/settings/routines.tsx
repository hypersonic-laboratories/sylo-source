/**
 * Routines used to be a plain list here, and then a tab of Your Sylo. They live in Tasks now (features/things/RoutinesSection.tsx), so an old link or
 * address lands there. A build without that section goes to Chat.
 */
import { type Href, Redirect } from "expo-router";

import { RELEASE } from "@/release";

export default function RoutinesRoute() {
  return <Redirect href={(RELEASE.yourSylo.routines ? "/things" : "/chat") as Href} />;
}
