/**
 * Your name (Settings → Your name): what your Sylo calls you, asked on Make it yours right after you named it
 * (features/onboarding/name/YourName) and changed here. Your Sylo's own Name page's quiet editor (features/sylo/NameScreen
 * `PlateEditor`): the plate, no suggestions, one button.
 *
 *   What Juno calls you, everywhere.
 *   ┌──────────── Hamed ────────────┐
 *   [ Call me Hamed ]
 *
 * At most 40 characters. Emptied, saving takes the name away: your Sylo is told it has none (the client protocol, rule 234) and calls
 * you nothing in particular. Saving writes the onboarding store, which sends it with the profile (auth/profile.ts).
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { Platform } from "react-native";
import { cleanPersonName, MAX_PERSON_NAME, shortName } from "@/features/onboarding/name/names";
import { SettingsPage } from "@/features/settings/parts";
import { PlateEditor } from "@/features/sylo/NameScreen";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName, useOnboarding, usePersonName } from "@/state/onboarding";

export function YourNameScreen() {
  useLanguageUpdates();
  const sylo = useAgentName();
  const current = usePersonName();
  return (
    <SettingsPage title={t`Your name`}>
      <PlateEditor
        current={current}
        settle={cleanPersonName}
        lede={t`What ${sylo} calls you, everywhere.`}
        // a long name is saved whole, so the button never says only part of it
        label={(next) => (!next ? t`Use no name` : shortName(next) === next ? t`Call me ${next}` : t`Use this name`)}
        hint={(changed) => (changed ? t`${sylo} calls you this from now on` : t`Keeps your name`)}
        // emptied, it is taken away (null), never left to whatever your Sylo held
        save={(next) => useOnboarding.getState().set({ personName: next || null })}
        // the web's pages appear without a push, so the field takes focus at once there
        onDone={() => router.back()}
        focusAfter={Platform.OS === "web" ? 0 : 400}
        plate={{
          placeholder: t`Your name`,
          maxLength: MAX_PERSON_NAME,
          label: t`Your name`,
          hint: t`What ${sylo} calls you`,
          contentType: "givenName",
        }}
      />
    </SettingsPage>
  );
}
