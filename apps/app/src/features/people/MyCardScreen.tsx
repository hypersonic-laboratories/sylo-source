/**
 * My card (multiplayer phase 1, design §7.2), from Settings › People: what the person's contacts see of them. A name (needed), drawn as
 * its initials above the field or as their own photo, which is saved as it is chosen and only on a phone whose core makes one; and their birthday from Personal info if they choose to share it. The card still carries the creature the
 * spec's rule 55 asks for, the profile's own; no page draws it. Save keeps the card and
 * sends it to every contact (core/people/cards.ts); only a phone saves one. Under it, the person's own safety code, tucked away.
 *
 *   My card
 *   Your contacts see this.
 *              (HR)
 *      [Change photo] [Remove photo]      or [Add a photo]
 *   Name  ┌──────────────┐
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
import { StyleSheet, View } from "react-native";
import { useStore } from "zustand";
import type { MyPhoto, People, PeoplePlace, SafetyCode } from "@/core/people/people";
import { announce } from "@/design";
import { birthdayWords } from "@/features/settings/details/model";
import { useDetails } from "@/features/settings/details/store";
import { NOTE } from "@/features/settings/page-air";
import { ErrorLine, Group, QuietLine, SettingsPage, ToggleRow } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { useOnboarding, usePersonName } from "@/state/onboarding";
import { Button, Field, Text } from "@/ui";
import { SafetyCodeRow } from "./PeopleParts";
import { PersonDisc } from "./PersonDisc";
import { detailBirthday } from "./people-model";
import { type CardForm, createCardPage, shownBirthday } from "./people-stores";
import { PEOPLE_WORDS } from "./people-words";
import { choosePhoto } from "./photo-choose";

export type { CardForm };

export interface CardState {
  /** The person's own account, for their disc: its place is kept empty until it's read, so the disc never changes colour. */
  readonly account: string | undefined;
  readonly photo?: MyPhoto | undefined;
  readonly photoBusy?: boolean;
  readonly photoError?: string | undefined;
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
  readonly onPhoto?: () => void;
  readonly onRemovePhoto?: () => void;
}

export function MyCardScreen() {
  useLanguageUpdates();
  const links = useSession((s) => s.links);
  if (links === undefined) {
    return (
      <SettingsPage title={PEOPLE_WORDS.myCard()}>
        <QuietLine first text={PEOPLE_WORDS.notHere()} />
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
  const account = useStore(store, (s) => s.account);
  const birthday = useStore(store, shownBirthday);
  const photo = useStore(store, (s) => s.photo);
  const photoBusy = useStore(store, (s) => s.photoBusy);
  const photoError = useStore(store, (s) => s.photoError);
  useEffect(() => {
    if (saved && router.canGoBack()) router.back();
  }, [saved]);
  const page = store.getState();
  return (
    <MyCardView
      state={{ account, photo, photoBusy, photoError, place: people.place, form, birthday, nameError, error, saving, code }}
      onChange={page.change}
      onSave={() => void page.save()}
      onPhoto={() => void page.changePhoto(choosePhoto)}
      onRemovePhoto={() => void page.removePhoto()}
    />
  );
}

function speak(text: string, options?: { readonly assertive?: boolean }) {
  announce(text, options?.assertive ? { assertive: true } : { shownIn: "live-region" });
}

/** The page as drawn, from its state alone (the render tests draw every state through it). */
export function MyCardView({ state, onChange, onSave, onPhoto, onRemovePhoto }: { state: CardState } & CardHandlers) {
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
      <View style={styles.hero}>
        {state.account === undefined ? null : <PersonDisc name={form.name} account={state.account} photo={state.photo?.photo} size={CARD_DISC} />}
      </View>
      {state.photo?.canChange === true ? (
        <View style={styles.photo}>
          <View style={styles.photoActs}>
            <Button
              variant="secondary"
              block={false}
              label={state.photo.photo === undefined ? PEOPLE_WORDS.addPhoto() : PEOPLE_WORDS.changePhoto()}
              onPress={() => onPhoto?.()}
              loading={state.photoBusy === true}
            />
            {state.photo.photo === undefined ? null : (
              <Button variant="ghost" block={false} label={PEOPLE_WORDS.removePhoto()} onPress={() => onRemovePhoto?.()} disabled={state.photoBusy === true} />
            )}
          </View>
          <Text variant="footnote" color="secondary" align="center">
            {PEOPLE_WORDS.photoNote()}
          </Text>
          {state.photoError === undefined ? null : <ErrorLine text={state.photoError} />}
        </View>
      ) : null}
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

const CARD_DISC = 72;

const styles = StyleSheet.create({
  note: { ...NOTE, marginBottom: 16 },
  fields: { marginHorizontal: 16, gap: 20 },
  hero: { alignItems: "center", height: CARD_DISC, marginBottom: 20 },
  photo: { marginHorizontal: 16, marginBottom: 24, gap: 10 },
  photoActs: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 10 },
  save: { marginHorizontal: 16, marginTop: 24, gap: 10 },
});
