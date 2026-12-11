/**
 * Where a pairing link opens the app (`https://<link host>/p#<code>`, the pairing code spec, rules 9 and 12). The link was read before the
 * router saw it (+native-intent.ts): this build's own has handed its code over, and the page goes on to the pairing screens, which take it
 * from there; any other link arrives with nothing, and the page says so (rule 10). The code never rides the route.
 */

import { t } from "@lingui/core/macro";
import { type Href, Redirect, router } from "expo-router";
import { useState } from "react";
import { hasHandedCode } from "@/core/pairing/handoff";
import { PairingPage } from "@/features/pairing/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, DeclineButton } from "@/ui";

function leave() {
  router.replace("/" as Href);
}

export default function PairingLink() {
  useLanguageUpdates();
  // decided once, as the page opens: the pairing screens take the code, and this page mustn't change its mind under them
  const [isHanded] = useState(hasHandedCode);
  if (isHanded) return <Redirect href={"/pairing" as Href} />;
  return (
    <PairingPage title={t`That link didn't open here`} lede={t`It isn't a pairing link for this app, or its code didn't come through. Type the code instead.`}>
      <Button label={t`Type the code`} onPress={() => router.replace("/pairing" as Href)} />
      <DeclineButton label={t`Not now`} onPress={leave} />
    </PairingPage>
  );
}
