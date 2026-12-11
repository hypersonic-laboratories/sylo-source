/**
 * Add or edit one of the person's details (over Settings → Personal Info): a form sheet on the phone, a dialog on the web.
 *
 *   Add a detail                         Edit email
 *   What are you adding?                 Email address  [ ana@example.com ]
 *   ┌ Email address                  › ┐ Label          [ Personal ]   Personal · Work
 *   ├ Phone number                   › ┤ [on] Use first
 *   └ …                                ┘ [ Save ]  [ Cancel ]   Delete
 *
 * Nothing is kept until Save. The value is checked here the way the server checks it and the shape it wants is said next to the field; a refusal the
 * server gives (a card number, a full list) is said there too. Opened with `?id=` for a detail of the list.
 */

import { t } from "@lingui/core/macro";
import { detailTypes } from "@sylo/protocol/client/details";
import { useLocalSearchParams } from "expo-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, type TextInput, View } from "react-native";
import { announce, haptic, useTheme } from "@/design";
import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, DeclineButton, Field, PressableScale, Text, useSheetClose } from "@/ui";
import { Group, Row, ToggleRow } from "../parts";
import { SettingsDialog, useWellFill } from "../shell/dialog";
import {
  ADD_TITLE,
  blankDraft,
  checkDraft,
  type Detail,
  type DetailType,
  type Draft,
  type DraftProblem,
  detailsWords,
  draftOf,
  failureWords,
  isFull,
  isProblem,
  LABEL_CHOICES,
  MAX_DETAIL_COUNTRY,
  MAX_DETAIL_LABEL,
  MAX_DETAIL_VALUE,
  VALUE_FIELD,
} from "./model";
import { useDetails } from "./store";

export function DetailEditor() {
  useLanguageUpdates();
  const { id, type: asked } = useLocalSearchParams<{ id?: string; type?: string }>();
  const name = useAgentName();
  const locale = i18n.locale;
  // the words are made once per name and language: a change of language makes them again
  const words = useMemo(() => detailsWords(name), [name, locale]);
  const details = useDetails((s) => s.kept);
  const status = useDetails((s) => s.status);
  const load = useDetails((s) => s.load);
  const { leaving, close } = useSheetClose("/settings/details");
  // a link straight to the editor finds the list unread
  useEffect(() => {
    void load();
  }, [load]);
  const found = id === undefined ? undefined : details.find((each) => each.id === id);
  const [picked, setPicked] = useState<DetailType | undefined>(detailTypes.find((each) => each === asked));
  const label = found === undefined ? (picked === undefined ? words.addTitle : words.newTitle(picked)) : words.editTitle(found.type);

  let body: ReactNode;
  if (id !== undefined && found === undefined) {
    body = <Quiet text={status === "ready" ? words.gone : words.loading} onClose={status === "ready" ? () => close() : undefined} />;
  } else if (found === undefined && picked === undefined) {
    body = status === "ready" ? <Pick full={isFull(details)} words={words} onPick={setPicked} onCancel={() => close()} /> : <Quiet text={words.loading} />;
  } else {
    const type = found?.type ?? (picked as DetailType);
    body = <Form key={found?.id ?? type} type={type} found={found} words={words} close={close} />;
  }
  return (
    <SettingsDialog label={label} leaving={leaving} onDismiss={() => close()}>
      <Text variant="title.1" accessibilityRole="header">
        {label}
      </Text>
      {body}
    </SettingsDialog>
  );
}

/** The accessibility label of Delete, per type of detail. */
function deleteLabel(type: DetailType): string {
  switch (type) {
    case "email":
      return t`Delete this email`;
    case "phone":
      return t`Delete this phone`;
    case "address":
      return t`Delete this address`;
    case "name":
      return t`Delete this name`;
    case "birthday":
      return t`Delete this birthday`;
    case "id":
      return t`Delete this ID`;
    default:
      return t`Delete this detail`;
  }
}

function Quiet({ text, onClose }: { text: string; onClose?: () => void }) {
  useLanguageUpdates();
  return (
    <View style={styles.form}>
      <Text variant="body" color="secondary" accessibilityLiveRegion="polite">
        {text}
      </Text>
      {onClose === undefined ? null : <Button label={t`Close`} onPress={onClose} />}
    </View>
  );
}

/** The first step of adding: which kind of detail. */
function Pick({
  full,
  words,
  onPick,
  onCancel,
}: {
  full: boolean;
  words: ReturnType<typeof detailsWords>;
  onPick: (type: DetailType) => void;
  onCancel: () => void;
}) {
  useLanguageUpdates();
  return (
    <View style={styles.form}>
      <Text variant="subheadline" color="secondary">
        {full ? words.full : words.addPick}
      </Text>
      {full ? null : (
        <Group plain>
          {detailTypes.map((type) => (
            <Row key={type} title={ADD_TITLE[type]} chevron onPress={() => onPick(type)} />
          ))}
        </Group>
      )}
      <DeclineButton label={words.cancel} onPress={onCancel} />
    </View>
  );
}

function Form({
  type,
  found,
  words,
  close,
}: {
  type: DetailType;
  found: Detail | undefined;
  words: ReturnType<typeof detailsWords>;
  close: (then?: () => void) => void;
}) {
  useLanguageUpdates();
  const name = useAgentName();
  const details = useDetails((s) => s.kept);
  const busy = useDetails((s) => s.busy);
  const change = useDetails((s) => s.change);
  const [draft, setDraft] = useState<Draft>(() => (found === undefined ? blankDraft(type, details) : draftOf(found)));
  // the type's first (or its current primary) is the primary whatever the toggle says: the switch is on and fixed
  const fixed = useRef(draft.primary).current;
  const [shown, setShown] = useState<DraftProblem | undefined>();
  const [failed, setFailed] = useState<string | undefined>();
  const labelField = useRef<TextInput>(null);
  const field = VALUE_FIELD[type];

  const edit = (next: Partial<Draft>) => {
    setDraft({ ...draft, ...next });
    setShown(undefined);
    setFailed(undefined);
  };

  const save = async () => {
    if (busy) return;
    const checked = checkDraft(draft);
    if (isProblem(checked)) {
      setShown(checked);
      haptic("warning");
      return;
    }
    const wantsPrimary = draft.primary && !fixed;
    const result = await change({
      op: "put",
      ...(found === undefined ? {} : { id: found.id }),
      // an edit keeps whose the detail is: one of someone they book for stays theirs
      detail: found?.for === undefined ? checked.value : { ...checked.value, for: found.for },
      ...(wantsPrimary ? { primary: true as const } : {}),
    });
    if (!result.ok) {
      haptic("error");
      const text = failureWords(result.failure, name, type);
      if (result.failure === "invalid" || result.failure === "card") setShown({ field: "value", text });
      else setFailed(text);
      return;
    }
    haptic("commit");
    announce(found === undefined ? t`Detail added` : t`Detail saved`);
    close();
  };

  const remove = async () => {
    if (found === undefined || busy) return;
    const result = await change({ op: "remove", id: found.id });
    if (!result.ok && result.failure !== "unknown") {
      haptic("error");
      setFailed(failureWords(result.failure, name, type));
      return;
    }
    haptic("commit");
    announce(t`Detail deleted`);
    close();
  };

  const valueProblem = shown?.field === "value" ? shown.text : undefined;
  const labelProblem = shown?.field === "label" ? shown.text : undefined;
  const expiresProblem = shown?.field === "expires" ? shown.text : undefined;
  const countryProblem = shown?.field === "country" ? shown.text : undefined;
  return (
    <View style={styles.formOuter}>
      <View style={styles.form}>
        <Field
          label={field.label}
          value={draft.value}
          onChangeText={(value) => edit({ value })}
          placeholder={field.placeholder}
          autoFocus={Platform.OS === "web"}
          keyboardType={field.keyboard}
          autoCapitalize={type === "address" || type === "name" ? "words" : "none"}
          autoCorrect={false}
          maxLength={MAX_DETAIL_VALUE[type] + 40}
          returnKeyType="next"
          onSubmitEditing={() => labelField.current?.focus()}
          error={valueProblem ?? null}
          helper={type === "birthday" && valueProblem === undefined ? t`Year-month-day, or --month-day without the year` : undefined}
        />
        <View style={styles.label}>
          <Field
            ref={labelField}
            label={words.labelField}
            value={draft.label}
            onChangeText={(label) => edit({ label })}
            placeholder={type === "id" ? t`Passport, Air Miles…` : type === "other" ? t`Known Traveler Number` : (LABEL_CHOICES[type][0] ?? "")}
            autoCapitalize="sentences"
            autoCorrect={false}
            maxLength={MAX_DETAIL_LABEL + 20}
            returnKeyType="done"
            onSubmitEditing={() => void save()}
            error={labelProblem ?? null}
            helper={labelProblem === undefined ? words.labelHelper(type) : undefined}
          />
          {LABEL_CHOICES[type].length > 0 ? (
            <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={t`Quick labels`}>
              {LABEL_CHOICES[type].map((choice) => (
                <Choice
                  key={choice}
                  text={choice}
                  on={draft.label.trim() === choice}
                  onPress={() => edit({ label: draft.label.trim() === choice ? "" : choice })}
                />
              ))}
            </View>
          ) : null}
        </View>
        {type === "id" ? (
          <Field
            label={words.countryField}
            value={draft.country}
            onChangeText={(country) => edit({ country })}
            placeholder={t`United Kingdom`}
            autoCapitalize="words"
            autoCorrect={false}
            maxLength={MAX_DETAIL_COUNTRY + 20}
            returnKeyType="next"
            error={countryProblem ?? null}
            helper={countryProblem === undefined ? words.countryHelper : undefined}
          />
        ) : null}
        {type === "id" ? (
          <Field
            label={words.expiresField}
            value={draft.expires}
            onChangeText={(expires) => edit({ expires })}
            placeholder={t`2031 or 2031-06-30`}
            autoCorrect={false}
            autoCapitalize="none"
            maxLength={16}
            returnKeyType="done"
            onSubmitEditing={() => void save()}
            error={expiresProblem ?? null}
            helper={expiresProblem === undefined ? words.expiresHelper : undefined}
          />
        ) : null}
        <Group plain>
          <ToggleRow title={words.primary} line={words.primaryLine} value={draft.primary} disabled={fixed} onChange={(primary) => edit({ primary })} />
        </Group>
        {failed !== undefined ? (
          <Text variant="footnote" color="danger" accessibilityRole="alert">
            {failed}
          </Text>
        ) : null}
      </View>
      <View style={styles.actions}>
        <Button label={words.save} loading={busy} onPress={() => void save()} />
        <DeclineButton label={words.cancel} onPress={() => close()} />
        {found === undefined ? null : <Button variant="ghost" label={words.delete} accessibilityLabel={deleteLabel(type)} onPress={() => void remove()} />}
      </View>
    </View>
  );
}

/** A quick label: a chip that is on when it is the label. */
function Choice({ text, on, onPress }: { text: string; on: boolean; onPress: () => void }) {
  const well = useWellFill();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      haptic="select"
      accessibilityRole="radio"
      accessibilityLabel={text}
      accessibilityState={{ selected: on }}
      containerStyle={styles.chipHit}
      style={[styles.chip, { backgroundColor: on ? colors.bg.inverse : well }]}
    >
      <Text variant="subheadline" style={{ color: on ? colors.text.inverse : colors.text.primary }}>
        {text}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  formOuter: { gap: 0 },
  form: { gap: 16, marginTop: 12 },
  label: { gap: 10 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chipHit: { minHeight: 44, justifyContent: "center" },
  chip: { borderRadius: 999, paddingVertical: 6, paddingHorizontal: 14 },
  actions: { gap: 8, marginTop: 20 },
});
