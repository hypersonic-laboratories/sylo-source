/**
 * Where a pairing link opens the app (the link handler hands the code over first, src/core/pairing/handoff.ts): approving on a device on
 * the account, joining on any other, once the session knows which this is. The code never rides the route; the screen takes it from the
 * handoff.
 */
import { type Href, Redirect } from "expo-router";

import { sessionPhase, useSession } from "@/session/session";

export default function PairingEntry() {
  const isLoading = useSession((s) => sessionPhase(s) === "loading");
  const isOnAccount = useSession((s) => s.pairing?.backendToken !== undefined);
  if (isLoading) return null;
  return <Redirect href={(isOnAccount ? "/pairing/add" : "/pairing/join") as Href} />;
}
