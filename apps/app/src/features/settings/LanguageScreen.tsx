/**
 * Language (Settings → Language): System, English, 한국어 and Español, the one in use checked. A choice applies at once, on this device only; each
 * language is written in its own name so a person who cannot read the current one still finds theirs.
 */
import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { LANGUAGE_CHOICES } from "@/i18n/locales";
import { useActiveLocale } from "@/i18n/updates";
import { useLook } from "@/state/look";
import { ChoiceRow, RadioRows, SettingsPage } from "./parts";
import { LOOK_LINES, languageWord } from "./words";

// the compiler keeps the words this page made once (the back label, "Match your device", the footer) for the life of the component, and the page stays mounted
// while its own rows change the language: its body starts over then, in place (the route and the scroll of the stack are not touched)
export function LanguageScreen() {
  return <LanguageBody key={useActiveLocale()} />;
}

function LanguageBody() {
  const { t } = useLingui();
  const language = useLook((s) => s.language);
  const set = useLook((s) => s.set);
  const uid = useId();
  return (
    <SettingsPage title={t`Language`}>
      <RadioRows
        id={`${uid}language`}
        label={t`Language`}
        title={t`Language`}
        note={LOOK_LINES.language()}
        values={LANGUAGE_CHOICES}
        value={language}
        onChange={(v) => set({ language: v })}
      >
        {LANGUAGE_CHOICES.map((choice) => (
          <ChoiceRow
            key={choice}
            id={`${uid}language-${choice}`}
            title={languageWord(choice)}
            selected={language === choice}
            onPress={() => set({ language: choice })}
          />
        ))}
      </RadioRows>
    </SettingsPage>
  );
}
