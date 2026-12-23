/**
 * Phone calls: how your Sylo sounds and acts when it calls a business for you, and the calls it kept. Every choice is one call setting your
 * Sylo keeps sealed, the same on every device (client protocol, rules 714 and 715; ./phone-settings.ts), saved as it is made (no Done).
 *
 *   VOICE            the voice now (orb, name, Hear it) · Your voice: Make your voice › or Made today ✓ + Delete (10 s to undo)
 *                    ( Warm | Bright | Calm | Crisp )  three big tiles under the tab ./VoiceSection.tsx
 *   VOICEMAIL        ( Standard | My words | None )   your words, when they're yours
 *   CALL BACK        Share my number [ ]  ·  Your number  +1 (416) 555-0118 ›
 *   ON A CALL        Hold for up to  − 5 min +  ·  Wait for you  − 2 min +  ·  Record calls [✓]
 *   KEPT CALLS       Calls ›  ·  ( Keep | 30 days | 90 days | 1 year )
 *   NUMBERS SYLO MAY CALL   a testing aid, local and staging builds only (./AllowedNumbers.tsx)
 *   ON EVERY CALL    Every call starts by saying it's Sylo, an AI
 *
 * - A change shows at once and goes to your Sylo; one that doesn't hold goes back, with one line why.
 * - Rows of choices are even: three on one row, four on one row. The voice's own rules (its tiles, its sample, the arrows) are ./VoiceSection.tsx's.
 *
 * Dev: /settings/phone?calls=<features/calls/sample.ts SAMPLE_CALLS_STATES> (ready, picked, own, deleting, changed, offline, …).
 */

import { t } from "@lingui/core/macro";
import { type Href, useLocalSearchParams } from "expo-router";
import type { SymbolViewProps } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { haptic } from "@/design";
import { useSampleCallsRoute } from "@/features/calls/dev";
import { useCalls } from "@/features/calls/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { useAgentName } from "@/state/onboarding";
import { Button, Field, lastWordsTogether, Text } from "@/ui";
import { AllowedNumbers } from "./AllowedNumbers";
import { ChoicesRow, StepperRow } from "./controls";
import { LEDE } from "./page-air";
import { ErrorLine, Group, Row, SettingsPage, ToggleRow } from "./parts";
import {
  AUTO_DELETE_CHOICES,
  type AutoDeleteDays,
  canEdit,
  numberWords,
  phoneNumber,
  shownSettings,
  VOICEMAIL_CHOICES,
  type VoicemailMode,
} from "./phone-settings";
import { VoiceSection } from "./VoiceSection";
import type { VoiceId } from "./voice";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const CALLS = sym("clock.arrow.circlepath", "history");
const AI = sym("person.wave.2", "record_voice_over");

export function PhoneScreen() {
  useLanguageUpdates();
  const name = useAgentName();
  useSampleCallsRoute(useLocalSearchParams<{ calls?: string }>().calls);
  const sync = useCalls((s) => s.settings);
  const driven = useCalls((s) => s.driver !== null);
  const allowedLines = useCalls((s) => s.allowedLines);
  const voiceOp = useCalls((s) => s.voiceOp);
  const settings = shownSettings(sync);
  const editable = canEdit(sync);
  const change = useCalls.getState().change;

  const choose = (v: VoiceId) => {
    if (v === settings.voice || !editable) return;
    haptic("select");
    change({ voice: v });
  };
  const { hold, askWait } = settings;
  const status = !driven
    ? t`Not connected. Your settings show once you are.`
    : sync.held === undefined
      ? t`Waiting for ${name}…`
      : sync.held.unavailable === true
        ? t`${name} can’t read these, so calls use the defaults. A change sets them again.`
        : undefined;

  return (
    <SettingsPage title={t`Phone calls`}>
      <Text variant="body" color="secondary" style={styles.lede}>
        {lastWordsTogether(t`How ${name} sounds and what it does when it calls for you.`)}
      </Text>
      {status ? (
        <Text variant="footnote" color="tertiary" accessibilityLiveRegion="polite" style={styles.status}>
          {status}
        </Text>
      ) : null}
      {sync.problem ? <ErrorLine text={sync.problem} /> : null}

      <VoiceSection value={settings.voice} disabled={!editable} onChoose={choose} />
      {voiceOp.problem ? <ErrorLine text={voiceOp.problem} /> : null}

      <Voicemail editable={editable} />
      <CallBack editable={editable} />

      <Group title={t`On a call`}>
        <StepperRow
          key="hold"
          title={t`Hold for up to`}
          value={settings.hold}
          words={t`${hold} min`}
          min={1}
          max={10}
          disabled={!editable}
          onChange={(hold) => change({ hold })}
        />
        <StepperRow
          key="ask"
          title={t`Wait for you`}
          line={t`When ${name} needs to ask you something`}
          value={settings.askWait}
          words={t`${askWait} min`}
          min={1}
          max={5}
          disabled={!editable}
          onChange={(askWait) => change({ askWait })}
        />
        <ToggleRow
          key="record"
          title={t`Record calls`}
          line={settings.record ? t`Sealed, and only you can play them` : t`Transcribed only. No audio is kept`}
          value={settings.record}
          disabled={!editable}
          onChange={(record) => change({ record })}
        />
      </Group>

      <Group title={t`Kept calls`}>
        <Row key="calls" icon={CALLS} title={t`Calls`} line={t`Every call, its recording and transcript`} href={"/settings/calls" as Href} />
        <ChoicesRow<`${AutoDeleteDays}`>
          key="delete"
          id="phone-auto-delete"
          title={t`Delete calls after`}
          options={AUTO_DELETE_CHOICES}
          value={`${settings.autoDelete}`}
          onChange={(days) => editable && change({ autoDelete: Number(days) as AutoDeleteDays })}
        />
      </Group>

      {RELEASE.settings.callAllowedNumbers && allowedLines ? <AllowedNumbers editable={editable} /> : null}

      <Group title={t`On every call`}>
        <Row icon={AI} title={t`Every call starts by saying it’s ${name}, an AI`} line={t`Whatever the voice`} />
      </Group>
    </SettingsPage>
  );
}

/** The voicemail: three choices on one row, and the person's own words when they choose them. */
function Voicemail({ editable }: { editable: boolean }) {
  useLanguageUpdates();
  const settings = shownSettings(useCalls((s) => s.settings));
  const [writing, setWriting] = useState<string | null>(null);
  const written = [...(writing ?? "")].length;
  const mode: VoicemailMode = writing !== null ? "custom" : settings.voicemail;
  const save = () => {
    const words = (writing ?? "").trim();
    if (!words) return;
    useCalls.getState().change({ voicemail: "custom", vmText: words });
    setWriting(null);
  };
  return (
    <Group title={t`Voicemail`} note={t`Said after the line that it’s an AI calling for you.`}>
      <ChoicesRow<VoicemailMode>
        key="mode"
        id="phone-voicemail"
        title={t`When no one answers`}
        options={VOICEMAIL_CHOICES}
        value={mode}
        onChange={(next) => {
          if (!editable) return;
          if (next === "custom") {
            // words first: a voicemail of the person's own is kept only with its words
            setWriting(settings.vmText ?? "");
            return;
          }
          setWriting(null);
          useCalls.getState().change({ voicemail: next });
        }}
      />
      {mode === "custom" && writing === null ? (
        <Row key="words" title={t`Your words`} line={settings.vmText} lineOne onPress={() => setWriting(settings.vmText ?? "")} chevron />
      ) : null}
      {writing !== null ? (
        <View key="write" style={styles.write}>
          <Field
            label={t`Your words`}
            value={writing}
            onChangeText={setWriting}
            multiline
            maxLength={300}
            placeholder={t`Please call me back about the quote.`}
            helper={t`${written} of 300`}
            autoFocus
          />
          <View style={styles.writeButtons}>
            <Button label={t`Save`} size="card" onPress={save} dimmed={!writing.trim()} block={false} />
            <Button label={t`Cancel`} size="card" variant="ghost" onPress={() => setWriting(null)} block={false} />
          </View>
        </View>
      ) : null}
    </Group>
  );
}

/** Whether a call may give your number for a call back, and the number, which your Sylo keeps sealed. */
function CallBack({ editable }: { editable: boolean }) {
  useLanguageUpdates();
  const settings = shownSettings(useCalls((s) => s.settings));
  const [typing, setTyping] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const save = () => {
    const number = phoneNumber(typing ?? "");
    if (number === undefined) {
      setProblem(t`That doesn’t look like a phone number.`);
      return;
    }
    useCalls.getState().change({ callback: number });
    setTyping(null);
    setProblem(null);
  };
  return (
    <Group title={t`Call back`} note={t`Only when a business needs to reach you. Kept sealed with your settings.`}>
      <ToggleRow
        key="share"
        title={t`Share my number`}
        line={settings.callback === undefined ? t`Add your number first` : undefined}
        value={settings.shareCallback}
        disabled={!editable || settings.callback === undefined}
        onChange={(shareCallback) => useCalls.getState().change({ shareCallback })}
      />
      {typing === null ? (
        <Row
          key="number"
          title={t`Your number`}
          detail={settings.callback === undefined ? t`Add` : numberWords(settings.callback)}
          disabled={!editable}
          onPress={() => setTyping(settings.callback ?? "")}
          chevron
        />
      ) : (
        <View key="type" style={styles.write}>
          <Field
            label={t`Your number`}
            value={typing}
            onChangeText={(text) => {
              setTyping(text);
              setProblem(null);
            }}
            keyboardType="phone-pad"
            textContentType="telephoneNumber"
            autoComplete="tel"
            placeholder="+1 416 555 0118"
            error={problem}
            autoFocus
            onSubmitEditing={save}
          />
          <View style={styles.writeButtons}>
            <Button label={t`Save`} size="card" onPress={save} dimmed={!typing.trim()} block={false} />
            <Button label={t`Cancel`} size="card" variant="ghost" onPress={() => setTyping(null)} block={false} />
          </View>
        </View>
      )}
    </Group>
  );
}

const styles = StyleSheet.create({
  lede: LEDE,
  status: { marginTop: 8 },
  write: { paddingHorizontal: 16, paddingVertical: 12, gap: 10 },
  writeButtons: { flexDirection: "row", gap: 8 },
});
