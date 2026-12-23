/**
 * Personal details (Settings → Logins → Personal details, or opened by your Sylo's request for them): the legal name, date of birth, gender as on
 * an ID, Known Traveler Number, redress number, passport, phone, email and home address, in the person's details book (client protocol, rules
 * 827 to 835). The mapping between these boxes and the typed details is ./personal.
 *
 *   Legal first name   [ Ana             ]
 *   Legal last name    [ Example         ]
 *   Date of birth      [ 1990-03-14      ]
 *   Known Traveler Number [ TT000000     ]
 *   🔒 Kept sealed in your Personal Info. …
 *   [ Save details ]  ( Not now )
 *
 * - Opened by a request (route params `request` and `fields`, a comma list), only the fields asked for show; opened by hand, all nine do. Each
 *   box starts from what the book holds, so a saved detail is checked, not typed again.
 * - Save checks the boxes (what is wrong is said under its box, the first takes focus), then asks the device's own check of the person ("Save
 *   your details", the same one a login or a card needs, with or without a request), then writes each change one at a time, and only when all went
 *   through answers the request `done`. A check that fails or is dismissed, or a write that fails, answers nothing and leaves the request open.
 *   "Not now" answers `declined`. No value is logged or sent anywhere but the book.
 *
 * Dev: ?state=list|empty (the sample book) · ?fields=name,dob,ktn · ?request=<id> (the form as a request opens it).
 */

import { t } from "@lingui/core/macro";
import type { VaultDetailsField } from "@sylo/protocol/client/vault-requests";
import { router, useLocalSearchParams } from "expo-router";
import { type ComponentProps, type ComponentRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, type TextInput, View } from "react-native";
import { MOCK } from "@/api";
import { announce, haptic } from "@/design";
import { failureWords, problemWords } from "@/features/settings/details/model";
import { useDetails } from "@/features/settings/details/store";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Button, Field, lastWordsTogether, Text } from "@/ui";
import { ClaimNote } from "./parts";
import {
  BLANK_FORM,
  changesFor,
  checkForm,
  FIELD_KEYS,
  type FormKey,
  fieldsFromParam,
  formatDate,
  hasAnything,
  type PersonalForm,
  type Problems,
  personalCheck,
  prefill,
  savePersonal,
} from "./personal";
import { checkNotice } from "./unable";
import { useVaultRequest } from "./useVaultRequest";

const PINNED = Platform.OS !== "ios";
const OS = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : "web";

type Box = { label: string; placeholder?: string; helper?: string } & Pick<
  ComponentProps<typeof Field>,
  "keyboardType" | "textContentType" | "autoComplete" | "autoCapitalize" | "maxLength" | "multiline"
>;

const boxes = (): Record<FormKey, Box> => ({
  first: { label: t`Legal first name`, placeholder: t`Ana`, autoCapitalize: "words", textContentType: "givenName", autoComplete: "name-given" },
  middle: { label: t`Legal middle name (optional)`, autoCapitalize: "words", textContentType: "middleName", autoComplete: "name-middle" },
  last: { label: t`Legal last name`, placeholder: t`Example`, autoCapitalize: "words", textContentType: "familyName", autoComplete: "name-family" },
  dob: { label: t`Date of birth`, placeholder: "1990-03-14", helper: t`Year, month, day`, keyboardType: "number-pad", maxLength: 10 },
  gender: { label: t`Gender (as on your ID)`, placeholder: t`Female, male or X`, autoCapitalize: "words" },
  ktn: { label: t`Known Traveler Number`, placeholder: t`TSA PreCheck, Global Entry`, autoCapitalize: "characters" },
  redress: { label: t`Redress number`, autoCapitalize: "characters" },
  passport: { label: t`Passport number`, autoCapitalize: "characters" },
  passportCountry: { label: t`Passport country`, placeholder: t`United Kingdom`, autoCapitalize: "words" },
  passportExpires: { label: t`Passport expires`, placeholder: "2031-06", helper: t`A year, a month or a date`, keyboardType: "number-pad", maxLength: 10 },
  phone: { label: t`Phone number`, placeholder: "+44 7700 900123", keyboardType: "phone-pad", textContentType: "telephoneNumber", autoComplete: "tel" },
  email: {
    label: t`Email address`,
    placeholder: "name@example.com",
    keyboardType: "email-address",
    textContentType: "emailAddress",
    autoComplete: "email",
    autoCapitalize: "none",
  },
  address: {
    label: t`Home address`,
    placeholder: t`10 Example Street, London`,
    autoCapitalize: "words",
    // wraps, so a long address shows from its start and not only its end
    multiline: true,
    textContentType: "fullStreetAddress",
    autoComplete: "street-address",
  },
});

const DATES: ReadonlySet<FormKey> = new Set<FormKey>(["dob", "passportExpires"]);

export function PersonalDetailsScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ state?: string; request?: string; fields?: string }>();
  const asked = useVaultRequest(params.request);
  const fields: readonly VaultDetailsField[] = useMemo(() => fieldsFromParam(params.fields), [params.fields]);
  const name = sentenceCase(useAgentName());
  // dev: the sample book in the state the look needs, stood up before the first paint
  useLayoutEffect(() => useDetails.getState().setDev(params.state), [params.state]);
  const details = useDetails((s) => s.details);
  const status = useDetails((s) => s.status);
  const problem = useDetails((s) => s.problem);
  const [form, setForm] = useState<PersonalForm>(() => (useDetails.getState().status === "ready" ? prefill(useDetails.getState().details) : BLANK_FORM));
  // what the person typed is never replaced by a list that arrives after: the book fills the boxes only until they are touched
  const touched = useRef(false);
  const [errors, setErrors] = useState<Problems>({});
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const refs = useRef<Partial<Record<FormKey, ComponentRef<typeof TextInput> | null>>>({});

  useEffect(() => {
    void useDetails.getState().load();
  }, []);
  useEffect(() => {
    if (status === "ready" && !touched.current) setForm(prefill(details));
  }, [status, details]);

  const keys = useMemo(() => fields.flatMap((field) => FIELD_KEYS[field]), [fields]);
  const changes = useMemo(() => changesFor(details, form, fields), [details, form, fields]);
  const ready = status === "ready";
  const canSave = asked ? hasAnything(form, fields) : changes.length > 0;

  const type = (key: FormKey, text: string) => {
    touched.current = true;
    setForm((now) => ({ ...now, [key]: DATES.has(key) ? formatDate(text) : text }));
    if (errors[key] !== undefined) setErrors((now) => ({ ...now, [key]: undefined }));
    if (formError !== undefined) setFormError(undefined);
  };

  const save = async () => {
    if (saving || !ready) return;
    const problems = checkForm(form, fields);
    setErrors(problems);
    const first = keys.find((key) => problems[key] !== undefined);
    if (first !== undefined) {
      announce(problems[first] ?? t`Check the details.`, { assertive: true, shownIn: "live-region" });
      refs.current[first]?.focus();
      return;
    }
    setSaving(true);
    setFormError(undefined);
    // a request that ended while the person typed answers nothing: what they save now is their own
    const live = asked?.open() ? asked : undefined;
    const outcome = await savePersonal({
      changes: changesFor(useDetails.getState().details, form, fields),
      check: personalCheck,
      write: async (change) => {
        const result = await useDetails.getState().change(change);
        if (result.ok) return { ok: true };
        return { ok: false, failure: failureWords(result.failure, name, change.op === "put" ? change.detail.type : undefined) };
      },
      ...(live ? { done: () => live.done() } : {}),
    });
    setSaving(false);
    if (outcome.kind === "checked") {
      // every result of the check that is not a pass is told: a cancelled or timed-out prompt is never silent
      if (outcome.result === "unable") {
        // no passkey check here: nothing is written, and a request waits for the person's phone
        live?.unable();
      }
      const notice = checkNotice(outcome.result, OS);
      setFormError(notice);
      announce(notice, { assertive: true, shownIn: "alert" });
      return;
    }
    if (outcome.kind === "failed") {
      setFormError(outcome.failure);
      announce(outcome.failure, { assertive: true, shownIn: "alert" });
      return;
    }
    haptic("success");
    announce(t`Saved your details.`);
    if (router.canGoBack()) router.back();
  };

  const notNow = () => {
    asked?.notNow();
    if (router.canGoBack()) router.back();
  };

  const next = (key: FormKey) => {
    const after = keys[keys.indexOf(key) + 1];
    if (after === undefined) void save();
    else refs.current[after]?.focus();
  };

  const intro = asked
    ? t`${name} asked for these. Fill in what applies to you and leave out the rest.`
    : t`${name} uses these to fill in forms and bookings when you ask. Leave out what you’d rather not keep.`;

  // Save and Not now stay in view above the gesture bar where the page scrolls under one; on iOS they close the page
  const saveButton = (
    <Button
      label={t`Save details`}
      onPress={() => void save()}
      haptic={null}
      dimmed={!ready || !canSave}
      loading={saving}
      accessibilityHint={t`Saves them to your Personal Info`}
      style={PINNED ? styles.pinnedSave : styles.save}
    />
  );
  const later = asked ? <Button variant="ghost" label={t`Not now`} onPress={notNow} haptic={null} /> : null;
  // one row, so the form keeps the room: Not now beside Save, as on the card
  const buttons = PINNED ? (
    <View style={styles.pinned}>
      {later}
      {saveButton}
    </View>
  ) : (
    <>
      {saveButton}
      {later}
    </>
  );

  return (
    <SettingsPage
      title={t`Personal details`}
      actions={PINNED ? buttons : undefined}
      footer={MOCK && status === "ready" ? t`Prototype: nothing is encrypted yet.` : undefined}
    >
      <View style={styles.form}>
        <Text variant="subheadline" color="secondary" lineBreakStrategyIOS="push-out" style={styles.note}>
          {lastWordsTogether(intro)}
        </Text>
        {ready ? (
          keys.map((key, index) => (
            <Field
              key={key}
              ref={(node) => {
                refs.current[key] = node;
              }}
              {...boxes()[key]}
              value={form[key]}
              onChangeText={(text) => type(key, text)}
              error={errors[key]}
              autoCorrect={false}
              spellCheck={false}
              returnKeyType={index === keys.length - 1 ? "done" : "next"}
              submitBehavior="submit"
              onSubmitEditing={() => next(key)}
            />
          ))
        ) : (
          <View style={styles.note} accessibilityLiveRegion="polite">
            <Text variant="subheadline" color="secondary">
              {status === "problem" && problem !== undefined ? problemWords(name)[problem].line : t`Opening your details…`}
            </Text>
            {status === "problem" && problem !== undefined && problemWords(name)[problem].again ? (
              <Button variant="ghost" label={t`Try again`} onPress={() => void useDetails.getState().load()} haptic={null} />
            ) : null}
          </View>
        )}
        <ClaimNote text={t`Kept sealed in your Personal Info. ${name} uses them only to fill in forms and bookings for you.`} />
        {formError ? (
          <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.note}>
            {formError}
          </Text>
        ) : null}
        {PINNED ? null : buttons}
      </View>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  form: { marginTop: BLOCK_AIR, gap: 16 },
  note: { marginHorizontal: 16 },
  save: { marginTop: 4 },
  pinned: { flexDirection: "row", alignItems: "center", gap: 8 },
  pinnedSave: { flex: 1 },
});
