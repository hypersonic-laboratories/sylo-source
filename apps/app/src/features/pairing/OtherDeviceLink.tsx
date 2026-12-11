/**
 * The one line Join carries back to pairing with a device that has Sylo: Use another device, which is the new-device page Join was opened
 * from (its own code for a device on the account to approve), on a phone, a browser and the desktop app alike. Every device signs in
 * first, so this is offered once signed in, never before; the desktop app's own QR page (/pairing/here) is not part of its first run.
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { PAIR } from "./pair-words";

export function OtherDeviceLink() {
  useLanguageUpdates();
  return (
    <PressableScale
      accessibilityRole="link"
      accessibilityHint={t`Shows this device's code, for a phone or computer that's signed in to approve`}
      // back to the page under Join where it is there, and in Join's place where Join was opened by itself (a reload on the web)
      onPress={() => router.dismissTo("/new-device" as Href)}
    >
      <Text variant="subheadline.strong" color="accent" align="center">
        {PAIR.title.use}
      </Text>
    </PressableScale>
  );
}
