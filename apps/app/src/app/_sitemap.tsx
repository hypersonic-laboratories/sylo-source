/**
 * Overrides Expo Router's generated `/_sitemap` (a list of every route, cut ones included). Only a
 * dev build shows it; a production build sends the address to the start like any unknown one.
 */
import { type Href, Redirect } from "expo-router";

import { entryRoute, useOnboarding } from "@/state/onboarding";

export default function Sitemap() {
  const onboarded = useOnboarding((s) => s.onboarded);
  const consentedAt = useOnboarding((s) => s.consentedAt);
  if (__DEV__) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Sitemap: Dev } = require("expo-router/build/views/Sitemap") as { Sitemap: () => React.JSX.Element };
    return <Dev />;
  }
  return <Redirect href={entryRoute({ onboarded, consentedAt }) as Href} />;
}
