/**
 * Account (General → Account; the founder: "your phone number, Keys & Security"). What's true about
 * how you sign in and what opens your pod, in the words the onboarding used when it made them.
 *
 *   Sign-in
 *   ┌ Email                                 Verified ┐   the address they sign in with, and that it is verified
 *   │ person@mail.example                            │
 *   │ Phone number                      Verified Oct 3 │   the number itself isn't kept, only when it was verified
 *   └────────────────────────────────────────────────┘
 *   We text you a code. We keep only that your number was verified, never the number.
 *   Keys and security
 *   ┌ Pod key        Encrypts your pod in storage.         Made Oct 3 ┐
 *   │ Passkey        Opens your pod with Face ID.      On this iPhone │
 *   │ Emergency Kit  24 words, in case you lose this iPhone. Saved Oct 3 │
 *   └──────────────────────────────────────────────────────────────────┘
 *   Your keys are made on this device.
 *   Prototype keys: nothing is encrypted yet.
 *
 * Facts, not controls: changing a passkey or reading the Kit again needs the real keys (Keys &
 * Security), so nothing here pretends to.
 *
 * Dev: /settings/account?state=fresh (keys not made, Kit not saved). In the sample-data build, ?account=loading|unavailable|unverified|no-email shows
 * the sign-in rows in that state.
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useLayoutEffect } from "react";
import { MOCK } from "@/api";
import { deviceCustodyState } from "@/core/device/custody-state";
import { tapForDeveloper } from "@/core/diagnostics/developer-entry";
import { useChat } from "@/features/chat/store";
import { dayOnly } from "@/i18n/format";
import { useLanguageUpdates } from "@/i18n/Provider";
import { deviceFamily } from "@/keys/mock";
import { useSession } from "@/session/session";
import { useOnboarding } from "@/state/onboarding";
import { useBiometryName } from "@/ui/useBiometryName";
import { emailRow, familyWord, keyRows, keysWhereOf, PHONE_NOTE, phoneRow } from "./account-lines";
import { Group, Row, SettingsPage } from "./parts";
import { LOG_OUT_ICON } from "./shell/tabs";
import { useAccountFacts } from "./useAccountFacts";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Oct 3" (a no-break space inside), with the year when it isn't this one. */
function day(ms: number): string {
  return dayOnly(ms, () => {
    const d = new Date(ms);
    const year = d.getFullYear() !== new Date().getFullYear() ? `, ${d.getFullYear()}` : "";
    return `${MONTHS[d.getMonth()]} ${d.getDate()}${year}`;
  });
}

function keyTitle(id: "device-keys" | "pod-key" | "passkey" | "kit"): string {
  switch (id) {
    case "device-keys":
      return t`Device keys`;
    case "pod-key":
      return t`Pod key`;
    case "passkey":
      return t`Passkey`;
    case "kit":
      return t`Emergency Kit`;
  }
}

function keyLine(id: "device-keys" | "pod-key" | "passkey" | "kit", bio: string, lost: string): string | undefined {
  switch (id) {
    case "device-keys":
      return t`Keep what you share with your Sylo private.`;
    case "pod-key":
      return t`Encrypts your pod in storage.`;
    case "passkey":
      return t`Opens your pod with ${bio}.`;
    case "kit":
      return t`24 words, in case you lose this ${lost}.`;
  }
}

export function AccountScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ state?: string; account?: string }>();
  // dev: seeded before the first paint (a layout effect: never a store write during a render)
  useLayoutEffect(() => {
    if (__DEV__ && params.state === "fresh") useOnboarding.getState().set({ keysMadeAt: null, kitSavedAt: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const keysMadeAt = useOnboarding((s) => s.keysMadeAt);
  const kitSavedAt = useOnboarding((s) => s.kitSavedAt);
  const account = useAccountFacts(
    useSession((s) => s.readAccount),
    __DEV__ ? params.account : undefined,
  );
  // the sign-in rows can't be read while this device is signed out at the backend's end (the chat knows)
  const signedOut = useChat((s) => s.signedOut);
  const email = emailRow(account, signedOut);
  const phone = phoneRow(account, day, signedOut);
  const bio = useBiometryName();
  const family = deviceFamily();
  const familyName = familyWord(family);
  const where = family === "browser" ? t`On this browser` : t`On this ${familyName}`;
  const lost = family === "browser" ? t`device` : familyName;
  const keys = keyRows({ sample: MOCK, keysMadeAt, kitSavedAt, keysWhere: keysWhereOf(deviceCustodyState()?.custody) }, day, where);
  const prototype = keys.some((row) => row.id !== "device-keys");
  return (
    <SettingsPage title={t`Account`} footer={prototype ? t`Prototype keys: nothing is encrypted yet.` : undefined} onTitlePress={tapForDeveloper}>
      <Group title={t`Sign-in`} plain note={PHONE_NOTE()}>
        <Row title={email.title} line={email.line} detail={email.detail} />
        <Row title={phone.title} detail={phone.detail} />
      </Group>
      {keys.length === 0 ? null : (
        <Group title={t`Keys and security`} plain note={t`Your keys are made on this device.`}>
          {keys.map((row) => (
            <Row key={row.id} title={keyTitle(row.id)} line={keyLine(row.id, bio, lost)} detail={row.detail} />
          ))}
        </Group>
      )}
      <Group>
        <Row icon={LOG_OUT_ICON} title={t`Sign out`} onPress={() => router.push("/settings/logout" as Href)} accessibilityHint={t`Asks first`} />
      </Group>
    </SettingsPage>
  );
}
