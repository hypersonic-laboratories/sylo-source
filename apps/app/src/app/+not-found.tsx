/**
 * An address nothing answers to (a typo, a stale link, a cut route's old path): go where the app
 * opens, rather than Expo's "Unmatched Route" page. Signed in -> Chat (Consent first when this build
 * asks and you haven't agreed); signed out -> signing in, the start.
 */
import { type Href, Redirect } from "expo-router";

import { entryRoute, useOnboarding } from "@/state/onboarding";

export default function NotFound() {
  const onboarded = useOnboarding((s) => s.onboarded);
  const consentedAt = useOnboarding((s) => s.consentedAt);
  return <Redirect href={entryRoute({ onboarded, consentedAt }) as Href} />;
}
