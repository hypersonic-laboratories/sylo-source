/**
 * My card (multiplayer phase 1, design §7.2), from Settings › People: what the person's contacts see of them. A name (needed), one of the
 * six creatures (the profile's to start with), and their birthday from Personal info if they choose to share it. Save keeps the card and
 * sends it to every contact (core/people/cards.ts); only a phone saves one. Under it, the person's own safety code, tucked away.
 *
 *   My card
 *   Your contacts see this.
 *   Name  ┌──────────────┐
 *   Creature   (🦔) (🦊) (🐰)
 *              (🐻) (🐧) (🦉)
 *   ┌ Share my birthday                         (  ) ┐
 *   │ March 14, from your personal info              │
 *   └────────────────────────────────────────────────┘
 *   [ Save ]
 *   ┌ ✓ Your safety code                           ⌄ ┐
 *   └────────────────────────────────────────────────┘
 */
import { Trans } from "@lingui/react/macro";
import { router } from "expo-router";
import { useEffect, useMemo } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import { characterLabel } from "@/core/onboarding/profile";
import { CARD_CREATURES, type CardCreature } from "@/core/people/contact-store";
import type { People, PeoplePlace, SafetyCode } from "@/core/people/people";
import { announce, useTheme } from "@/design";
import { birthdayWords } from "@/features/settings/details/model";
import { useDetails } from "@/features/settings/details/store";
import { ErrorLine, Group, QuietLine, SettingsPage, ToggleRow } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { useOnboarding, usePersonName } from "@/state/onboarding";
import { Button, Field, PressableScale, Text } from "@/ui";
import { useFontScale } from "@/ui/useFontScale";
import { CreatureDisc, SafetyCodeRow } from "./PeopleParts";
import { detailBirthday } from "./people-model";
import { type CardForm, createCardPage, shownBirthday } from "./people-stores";
import { PEOPLE_WORDS } from "./people-words";

export type { CardForm };

export interface CardState {
  readonly place: PeoplePlace;
  readonly form: CardForm;
  /** The birthday a share would send (`MM-DD` or `YYYY-MM-DD`), or none to share. */
  readonly birthday: string | undefined;
  readonly nameError: string | undefined;
  readonly error: string | undefined;
  readonly saving: boolean;
  readonly code: SafetyCode | undefined;
}

export interface CardHandlers {
  readonly onChange: (form: CardForm) => void;
  readonly onSave: () => void;
}

export function MyCardScreen() {
  useLanguageUpdates();
  const links = useSession((s) => s.links);
  if (links === undefined) {
    return (
      <SettingsPage title={PEOPLE_WORDS.myCard()}>
        <QuietLine text={PEOPLE_WORDS.notHere()} />
      </SettingsPage>
    );
  }
  return <MyCardLive people={links} />;
}

function MyCardLive({ people }: { people: People }) {
  const store = useMemo(() => createCardPage(people, { say: speak }), [people]);
  useEffect(() => store.getState().start(), [store]);
  const personName = usePersonName();
  const species = useOnboarding((s) => s.species);
  // the profile fills the form until the card is read or the person types, and again when it comes later
  useEffect(() => store.getState().profile(personName ?? undefined, species), [store, personName, species]);
  const detail = useDetails((s) => s.details.find((each) => each.type === "birthday")?.value);
  const detailsStatus = useDetails((s) => s.status);
  useEffect(() => {
    if (detailsStatus === "idle" && people.place === "phone") void useDetails.getState().load();
  }, [detailsStatus, people.place]);
  // Personal info's birthday counts once it's read: a read with none means no birthday to share, never the card's old one
  useEffect(() => store.getState().heard(detailsStatus === "ready" ? { ready: true, value: detail } : { ready: false }), [store, detailsStatus, detail]);
  const form = useStore(store, (s) => s.form);
  const nameError = useStore(store, (s) => s.nameError);
  const error = useStore(store, (s) => s.error);
  const saving = useStore(store, (s) => s.saving);
  const saved = useStore(store, (s) => s.saved);
  const code = useStore(store, (s) => s.code);
  const birthday = useStore(store, shownBirthday);
  useEffect(() => {
    if (saved && router.canGoBack()) router.back();
  }, [saved]);
  const page = store.getState();
  return <MyCardView state={{ place: people.place, form, birthday, nameError, error, saving, code }} onChange={page.change} onSave={() => void page.save()} />;
}

function speak(text: string, options?: { readonly assertive?: boolean }) {
  announce(text, options?.assertive ? { assertive: true } : { shownIn: "live-region" });
}

/** The page as drawn, from its state alone (the render tests draw every state through it). */
export function MyCardView({ state, onChange, onSave }: { state: CardState } & CardHandlers) {
  useLanguageUpdates();
  const { form } = state;
  const phone = state.place === "phone";
  const code = state.code?.ok === true ? { text: state.code.text } : { why: PEOPLE_WORDS.codeUnavailable() };
  return (
    <SettingsPage title={PEOPLE_WORDS.myCard()}>
      <Text variant="footnote" color="secondary" style={styles.note}>
        <Trans>Your contacts see this.</Trans>
      </Text>
      {phone ? null : <QuietLine text={PEOPLE_WORDS.cardOnPhone()} />}
      <View style={styles.fields}>
        <Field
          label={PEOPLE_WORDS.name()}
          value={form.name}
          onChangeText={(name) => onChange({ ...form, name })}
          error={state.nameError ?? null}
          editable={phone}
          autoComplete="name"
          textContentType="name"
          maxLength={64}
          returnKeyType="done"
          accessibilityLabel={PEOPLE_WORDS.name()}
        />
        <CreaturePicker value={form.creature} onChange={(creature) => onChange({ ...form, creature })} disabled={!phone} />
      </View>
      <Group>
        <ToggleRow
          title={PEOPLE_WORDS.shareBirthday()}
          line={state.birthday === undefined ? PEOPLE_WORDS.noBirthday() : PEOPLE_WORDS.birthdayFrom(birthdayWords(detailBirthday(state.birthday)))}
          value={form.shareBirthday && state.birthday !== undefined}
          onChange={(shareBirthday) => onChange({ ...form, shareBirthday })}
          disabled={!phone || state.birthday === undefined}
        />
      </Group>
      {phone ? (
        <View style={styles.save}>
          <Button label={PEOPLE_WORDS.save()} onPress={onSave} loading={state.saving} accessibilityHint={PEOPLE_WORDS.saveHint()} />
          {state.error !== undefined ? <ErrorLine text={state.error} /> : null}
        </View>
      ) : null}
      <Group>
        <SafetyCodeRow title={PEOPLE_WORDS.ownCode()} code={code} lines={[PEOPLE_WORDS.ownCodeLine(), PEOPLE_WORDS.checkChanges()]} />
      </Group>
    </SettingsPage>
  );
}

/** The six creatures, three to a row (an even grid at every width), the chosen one ringed. One Tab stop on the web; the arrows move the choice. */
function CreaturePicker({ value, onChange, disabled }: { value: CardCreature; onChange: (creature: CardCreature) => void; disabled: boolean }) {
  const { colors } = useTheme();
  // a cell grows with the text, so a name is never cut; three to a row at most, and fewer (2, then 1) where three don't fit: 6 always fills its rows
  const cell = CELL * Math.min(useFontScale(), 1.6);
  const at = CARD_CREATURES.indexOf(value);
  const choose = (i: number) => {
    const next = CARD_CREATURES[(i + CARD_CREATURES.length) % CARD_CREATURES.length] ?? value;
    if (next !== value) onChange(next);
    if (Platform.OS === "web") document.getElementById(`card-creature-${next}`)?.focus();
  };
  const onKeyDown = (e: { key: string; preventDefault: () => void }) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step || disabled) return;
    e.preventDefault();
    choose(at + step);
  };
  return (
    <View style={styles.picker}>
      <Text variant="footnote" color="secondary" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {PEOPLE_WORDS.creature()}
      </Text>
      <View style={[styles.grid, { maxWidth: cell * 3 }]} accessibilityRole="radiogroup" aria-label={PEOPLE_WORDS.creature()} {...({ onKeyDown } as object)}>
        {CARD_CREATURES.map((creature, i) => {
          const on = creature === value;
          return (
            <PressableScale
              key={creature}
              nativeID={`card-creature-${creature}`}
              onPress={() => choose(i)}
              disabled={disabled}
              haptic="select"
              pressScale="pressSmall"
              accessibilityRole="radio"
              accessibilityState={{ checked: on, disabled }}
              accessibilityLabel={characterLabel(creature)}
              {...(Platform.OS === "web" ? ({ focusable: on, tabIndex: on ? 0 : -1 } as object) : null)}
              style={[styles.cell, { width: cell }]}
              testID={`card-creature-${creature}`}
            >
              <View style={[styles.ring, { boxShadow: on ? `0 0 0 2.5px ${colors.accent.solid}` : `inset 0 0 0 1px ${colors.border.subtle}` }]}>
                <CreatureDisc creature={creature} size={56} />
              </View>
              <Text variant="footnote" style={{ color: on ? colors.accent.text : colors.text.primary }} wholeWords numberOfLines={1}>
                {characterLabel(creature)}
              </Text>
            </PressableScale>
          );
        })}
      </View>
    </View>
  );
}

/** A creature's cell at 1x text. */
const CELL = 96;

const styles = StyleSheet.create({
  note: { marginHorizontal: 16, marginBottom: 16 },
  fields: { marginHorizontal: 16, gap: 20 },
  picker: { gap: 8 },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 12 },
  cell: { alignItems: "center", gap: 6 },
  ring: { borderRadius: 999 },
  save: { marginHorizontal: 16, marginTop: 24, gap: 10 },
});
