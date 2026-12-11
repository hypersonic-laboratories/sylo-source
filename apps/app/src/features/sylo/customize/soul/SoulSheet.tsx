/**
 * Soul: Sylo's personality in the person's own words, in the app's one sheet (@/ui/DetailSheet: a bottom sheet on the phone, a card on a wide window), opened
 * from Your Sylo → Customize → Soul. Save sends the text straight away (client protocol, rules 615 to 617): it is the person's own, typed on
 * this device, so no confirm stands between. Sylo reads it before every reply, so a save counts from the next one.
 *
 *   Cancel        Soul         Save        (on the phone the actions are pinned in the header, so the keyboard never covers them)
 *   Write who Pip is in your own words: how it talks, what it values, what it never does.
 *   Reset to default
 *   ┌────────────────────────────────────────────┐
 *   │ You're a warm, easygoing friend …          │   70% full and up: how full; past it, by how much
 *   └────────────────────────────────────────────┘
 *   (the wide card has Cancel and Save under the field)
 *
 * Nothing is kept until Save. Reset to default puts the default in the field and Save returns Sylo to it, so a reset can still be cancelled.
 * A tap outside, Escape or a swipe down closes the editor without a question, and what was written stays for the next time it opens (`keptDraft`);
 * Cancel is the way to throw it away.
 * A text equal to the default is sent as the default (./model.ts). A save that can't go says so under the field and keeps what was written.
 */

import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { announce, haptic } from "@/design";
import { SettingsDialog } from "@/features/settings/shell/dialog";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, Field, SHEET_BELOW, Text, useSheetClose } from "@/ui";

import { SOUL_LINES } from "../words";
import { soulView, toSend, typed } from "./model";
import { useSoulSource, useSoulState } from "./use-soul";

export function SoulSheet() {
  useLanguageUpdates();
  const source = useSoulSource();
  const state = useSoulState(source);
  const name = useAgentName();
  // what an earlier close without Save or Cancel left (./source.ts `keptDraft`)
  const left = useRef(source.keptDraft());
  const [draft, setDraft] = useState(left.current ?? state.text);
  const touched = useRef(left.current !== undefined);
  const [changed, setChanged] = useState(false);
  const [failed, setFailed] = useState(false);
  const { leaving, close } = useSheetClose("/sylo?section=customize");

  // the text may arrive after the sheet opens (the first read is on its way): until the person has typed, it fills the field
  useEffect(() => {
    if (!touched.current && state.text !== "") setDraft(state.text);
  }, [state.text]);

  // Cancel: the one way that throws what was written away
  const discard = () => {
    source.keepDraft(undefined);
    close();
  };
  const write = (text: string) => {
    touched.current = true;
    setChanged(true);
    setFailed(false);
    setDraft(text);
    // what isn't the held text is kept for the next time the editor opens, if it closes by a tap outside
    source.keepDraft(text.trim() === state.text.trim() ? undefined : text);
  };

  // nothing to edit (a link with no profile under it, or a Sylo from before personalities): nothing to show
  useEffect(() => {
    if (state.status === "older") close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.status]);

  const view = soulView(draft, state.text, state.defaultText, false);
  const canSave = view.canSave && state.editable;
  const submit = () => {
    const send = toSend(draft, state.defaultText);
    if (!canSave || send === undefined) return;
    if (source.save(send)) {
      haptic("success");
      source.keepDraft(undefined);
      return close();
    }
    setFailed(true);
    announce(SOUL_LINES.failed, { assertive: true, shownIn: "live-region" });
  };
  // the sheet is a bottom sheet under SHEET_BELOW (DetailSheet), where the keyboard covers whatever sits under a field
  const phone = useWindowDimensions().width < SHEET_BELOW;
  const helper = view.blank
    ? SOUL_LINES.blank
    : view.full !== undefined
      ? SOUL_LINES.full(name, view.full)
      : left.current !== undefined && !changed
        ? SOUL_LINES.kept
        : undefined;

  return (
    // the title is pinned: with the keyboard open the sheet scrolls its body up to the field, and the title must stay in view; on the phone so are
    // Cancel and Save, as the keyboard covers whatever sits under a field
    <SettingsDialog
      label={SOUL_LINES.title}
      leaving={leaving}
      onDismiss={() => close()}
      maxWidth={510}
      header={
        phone ? (
          <View style={styles.bar}>
            <Button variant="ghost" block={false} label={SOUL_LINES.cancel} onPress={discard} testID="soul-cancel" />
            <Text variant="title.2" accessibilityRole="header">
              {SOUL_LINES.title}
            </Text>
            <Button block={false} label={SOUL_LINES.save} disabled={!canSave} onPress={submit} testID="soul-save" />
          </View>
        ) : (
          <Text variant="title.2" accessibilityRole="header">
            {SOUL_LINES.title}
          </Text>
        )
      }
    >
      <Text variant="callout" color="secondary">
        {SOUL_LINES.lede(name)}
      </Text>
      {phone && view.over !== undefined ? (
        // on the phone the keyboard covers what sits under a long field, so what is wrong is said above it as well
        <Text variant="footnote" color="danger" accessibilityRole="alert">
          {SOUL_LINES.over(name, view.over)}
        </Text>
      ) : null}
      {view.canReset && state.defaultText !== "" ? (
        <View style={styles.reset}>
          <Button variant="ghost" block={false} label={SOUL_LINES.reset} onPress={() => write(state.defaultText)} testID="soul-reset" />
        </View>
      ) : null}
      <Field
        accessibilityLabel={SOUL_LINES.title}
        value={draft}
        onChangeText={(text) => write(typed(text))}
        placeholder={SOUL_LINES.placeholder}
        multiline
        autoFocus={Platform.OS === "web" && !phone}
        corner={20}
        error={failed ? SOUL_LINES.failed : view.over === undefined || phone ? null : SOUL_LINES.over(name, view.over)}
        helper={helper}
        inputStyle={styles.input}
        testID="soul-text"
      />
      {phone ? null : (
        <View style={styles.actions}>
          <Button variant="secondary" label={SOUL_LINES.cancel} onPress={discard} style={styles.action} testID="soul-cancel" />
          <Button label={SOUL_LINES.save} disabled={!canSave} onPress={submit} style={styles.action} testID="soul-save" />
        </View>
      )}
    </SettingsDialog>
  );
}

const styles = StyleSheet.create({
  input: { minHeight: 200, textAlignVertical: "top" },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  reset: { alignItems: "flex-start", marginTop: -8, marginBottom: -8 },
  actions: { flexDirection: "row", gap: 12 },
  action: { flex: 1 },
});
