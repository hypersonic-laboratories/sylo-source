/**
 * Numbers Sylo may call: the person's own list of up to five numbers their Sylo may call beyond businesses, a testing aid (client protocol,
 * rules 919 to 921). Shown only where RELEASE.settings.callAllowedNumbers is on (local and staging builds) and the connection carries the list.
 *
 *   NUMBERS SYLO MAY CALL
 *   Mum                              Remove
 *   +1 (416) 555-0118
 *   Add a number ›
 *     Who · Number · ( Continue )                        the draft, checked here (./phone-settings.ts draftAllowed)
 *     Did Mum agree?  "Mum agreed to get calls from Sylo, an AI, on my behalf."  ( Yes, they agreed )  ( Back )
 *
 * - A number goes on the list only through that last step: its yes is the one place `agreedTo` is called, and it says when.
 * - Remove takes a number off at once, with no step.
 * - Every call to one still waits on the person's approval, which says it is a number they allowed.
 */

import { t } from "@lingui/core/macro";
import { MAX_ALLOWED_LABEL, MAX_ALLOWED_LINES } from "@sylo/protocol/client/call";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { haptic, radius, useTheme } from "@/design";
import { useCalls } from "@/features/calls/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, Field, lastWordsTogether, Text } from "@/ui";
import { Group, Row } from "./parts";
import { type AllowedDraft, agreedTo, draftAllowed, numberWords, shownSettings, withoutAllowed } from "./phone-settings";

/** Where adding a number is: not started, typing who and the number, or at the consent step with the draft. */
type Step = { readonly at: "idle" } | { readonly at: "typing" } | { readonly at: "consent"; readonly draft: AllowedDraft };

export function AllowedNumbers({ editable }: { editable: boolean }) {
  useLanguageUpdates();
  const name = useAgentName();
  const settings = shownSettings(useCalls((s) => s.settings));
  const list = settings.allowed ?? [];
  const [step, setStep] = useState<Step>({ at: "idle" });
  const [label, setLabel] = useState("");
  const [number, setNumber] = useState("");
  const [problem, setProblem] = useState<string | null>(null);

  const reset = () => {
    setStep({ at: "idle" });
    setLabel("");
    setNumber("");
    setProblem(null);
  };
  const next = () => {
    const checked = draftAllowed(list, { number, label });
    if (!checked.ok) {
      setProblem(checked.problem);
      return;
    }
    setProblem(null);
    setStep({ at: "consent", draft: checked.draft });
  };
  const agree = (draft: AllowedDraft) => {
    haptic("commit");
    useCalls.getState().change(agreedTo(settings, draft, Date.now()));
    reset();
  };
  const remove = (each: string) => {
    haptic("warning");
    useCalls.getState().change(withoutAllowed(settings, each));
  };

  return (
    <Group title={t`Numbers ${name} may call`} note={t`For testing. Only people who agreed to calls from ${name}, an AI. Each call still waits for your yes.`}>
      {list.map((each) => {
        const who = each.label;
        return (
          <Row
            key={each.number}
            title={each.label}
            line={numberWords(each.number)}
            action={{ label: t`Remove`, name: t`Remove ${who}`, tone: "danger", onPress: () => remove(each.number), disabled: !editable }}
          />
        );
      })}
      {step.at === "idle" ? (
        <Row
          key="add"
          title={t`Add a number`}
          tone="action"
          line={list.length === 0 ? t`Someone who agreed to be called` : undefined}
          disabled={!editable || list.length >= MAX_ALLOWED_LINES}
          detail={list.length >= MAX_ALLOWED_LINES ? t`${MAX_ALLOWED_LINES} of ${MAX_ALLOWED_LINES}` : undefined}
          onPress={() => setStep({ at: "typing" })}
        />
      ) : step.at === "typing" ? (
        <View key="type" style={styles.write}>
          <Field label={t`Who`} value={label} onChangeText={setLabel} maxLength={MAX_ALLOWED_LABEL} placeholder={t`Mum`} autoComplete="off" autoFocus />
          <Field
            label={t`Number`}
            value={number}
            onChangeText={(text) => {
              setNumber(text);
              setProblem(null);
            }}
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            placeholder="+1 416 555 0118"
            error={problem}
            onSubmitEditing={next}
          />
          <View style={styles.buttons}>
            <Button label={t`Continue`} size="card" onPress={next} dimmed={!label.trim() || !number.trim()} block={false} />
            <Button label={t`Cancel`} size="card" variant="ghost" onPress={reset} block={false} />
          </View>
        </View>
      ) : (
        <Consent key="consent" name={name} draft={step.draft} onAgree={() => agree(step.draft)} onBack={() => setStep({ at: "typing" })} />
      )}
    </Group>
  );
}

/** The consent step: the person's word that whoever answers there agreed to calls from their Sylo, an AI, on their behalf. */
function Consent({ name, draft, onAgree, onBack }: { name: string; draft: AllowedDraft; onAgree: () => void; onBack: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const who = draft.label;
  return (
    <View style={styles.write} accessibilityLiveRegion="polite">
      <Text variant="headline" accessibilityRole="header">
        {t`Did ${who} agree?`}
      </Text>
      <Text variant="footnote" color="secondary">
        {numberWords(draft.number)}
      </Text>
      <View style={[styles.statement, { borderColor: colors.separator }]}>
        <Text variant="body">{lastWordsTogether(t`${who} agreed to get calls from ${name}, an AI, on my behalf.`)}</Text>
      </View>
      <Text variant="footnote" color="secondary">
        {lastWordsTogether(t`Only add someone who said yes. ${name} still asks you before each call, and you can remove them at any time.`)}
      </Text>
      <View style={styles.buttons}>
        <Button label={t`Yes, they agreed`} size="card" onPress={onAgree} block={false} />
        <Button label={t`Back`} size="card" variant="ghost" onPress={onBack} block={false} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  write: { paddingHorizontal: 16, paddingVertical: 12, gap: 10 },
  buttons: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  statement: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.row, paddingHorizontal: 12, paddingVertical: 10 },
});
