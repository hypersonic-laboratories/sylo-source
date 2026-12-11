/**
 * Add or edit one custom word (over Settings → Custom words): a form sheet on the phone, a dialog on the web.
 *
 *   Add a word
 *   Word           [ Sylo                 ]
 *   Sounds like    [silo ×] [sigh low ×]
 *                  [ A spelling to put right ]  Add
 *   [ Save ]   [ Cancel ]   Delete word
 *
 * Nothing is kept until Save. A spelling still typed in its field when Save is pressed is added first, so it is never lost. The same word
 * twice, one too long, and a full list are said next to the field that caused them. Opened with `?key=` for a word already in the list.
 */

import { t } from "@lingui/core/macro";
import { wordKey } from "@sylo/protocol/client/voice";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useRef, useState } from "react";
import { Platform, StyleSheet, type TextInput, View } from "react-native";
import { announce, duration, haptic, ms, radius, useTheme } from "@/design";
import { SettingsDialog, useWellFill } from "@/features/settings/shell/dialog";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, Field, PressableScale, Text } from "@/ui";
import * as copy from "./copy";
import { addHeard, checkDraft, type Draft, type DraftProblem, draftOf, EMPTY_DRAFT, MAX_WORD_HEARD, removeHeard, withoutWord, withWord } from "./model";
import { deleted } from "./undo";
import { useWordsSource, useWordsState } from "./use-words";

const spellingLabel = (label: string) => t`${label}, a spelling`;

export function CustomWordSheet() {
  useLanguageUpdates();
  const source = useWordsSource();
  const state = useWordsState(source);
  const { key } = useLocalSearchParams<{ key?: string }>();
  const found = key === undefined ? undefined : state.words.find((each) => wordKey(each.word) === key);
  const editing = found === undefined ? undefined : key;

  const [draft, setDraft] = useState<Draft>(() => (found === undefined ? EMPTY_DRAFT : draftOf(found)));
  const [typed, setTyped] = useState("");
  const [shown, setShown] = useState<DraftProblem | undefined>();
  const [failed, setFailed] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const heardField = useRef<TextInput>(null);

  const leave = () => {
    if (Platform.OS !== "web") {
      if (router.canGoBack()) router.back();
      return;
    }
    // the web: the dialog fades, then its route goes
    setLeaving(true);
    setTimeout(() => {
      if (router.canGoBack()) router.back();
    }, ms(duration.quick));
  };

  const setWord = (word: string) => {
    setDraft({ ...draft, word });
    setShown(undefined);
    setFailed(false);
  };

  const addTyped = (): Draft | undefined => {
    const added = addHeard(draft, typed);
    if (added.problem) {
      setShown(added.problem);
      haptic("warning");
      return undefined;
    }
    setDraft(added.draft);
    setTyped("");
    setShown(undefined);
    return added.draft;
  };

  const save = () => {
    // what is still in the spelling field counts
    const added = typed.trim() === "" ? draft : addHeard(draft, typed);
    const next = "draft" in added ? added.draft : added;
    if ("problem" in added && added.problem) {
      setShown(added.problem);
      haptic("warning");
      return;
    }
    const checked = checkDraft(state.words, next, editing);
    if (checked.empty) {
      setShown({ field: "word", words: t`Type the word first` });
      haptic("warning");
      return;
    }
    if (checked.problem || !checked.entry) {
      setShown(checked.problem);
      haptic("warning");
      return;
    }
    if (!source.save(withWord(state.words, checked.entry, editing))) {
      setFailed(true);
      haptic("error");
      return;
    }
    haptic("commit");
    announce(editing === undefined ? t`Word added` : t`Word saved`);
    leave();
  };

  const remove = () => {
    if (found === undefined || editing === undefined) return;
    if (!source.save(withoutWord(state.words, editing))) {
      setFailed(true);
      return;
    }
    haptic("commit");
    deleted(found);
    leave();
  };

  const wordProblem = shown?.field === "word" ? shown.words : undefined;
  const heardProblem = shown?.field === "heard" ? shown.words : undefined;
  const full = draft.heard.length >= MAX_WORD_HEARD;
  return (
    <SettingsDialog label={editing === undefined ? copy.sheetAdd() : copy.sheetEdit()} leaving={leaving} onDismiss={leave}>
      <Text variant="title.1" accessibilityRole="header">
        {editing === undefined ? copy.sheetAdd() : copy.sheetEdit()}
      </Text>
      <View style={styles.form}>
        <Field
          label={copy.wordLabel()}
          value={draft.word}
          onChangeText={setWord}
          placeholder={copy.wordPlaceholder()}
          autoFocus={Platform.OS === "web"}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="next"
          onSubmitEditing={() => heardField.current?.focus()}
          error={wordProblem ?? null}
        />
        <View style={styles.heard}>
          <Text variant="footnote" color="secondary" accessibilityRole="header">
            {copy.heardLabel()}
          </Text>
          {draft.heard.length > 0 ? (
            <View style={styles.chips}>
              {draft.heard.map((each, i) => (
                <Chip key={each} text={each} onRemove={() => setDraft(removeHeard(draft, i))} />
              ))}
            </View>
          ) : null}
          <Field
            ref={heardField}
            value={typed}
            onChangeText={(text) => {
              setTyped(text);
              setShown(undefined);
            }}
            placeholder={full ? copy.heardFull() : copy.heardPlaceholder()}
            editable={!full}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="done"
            blurOnSubmit={false}
            onSubmitEditing={() => {
              if (addTyped()) heardField.current?.focus();
            }}
            helper={heardProblem === undefined ? copy.heardHelp() : undefined}
            error={heardProblem ?? null}
            accessibilityLabel={spellingLabel(copy.heardLabel())}
            trailing={
              <PressableScale
                onPress={() => {
                  if (addTyped()) heardField.current?.focus();
                }}
                pressScale="pressSmall"
                disabled={full || typed.trim() === ""}
                accessibilityLabel={t`Add spelling`}
                containerStyle={styles.addHit}
              >
                <Text variant="subheadline.strong" color={full || typed.trim() === "" ? "tertiary" : "accent"}>
                  Add
                </Text>
              </PressableScale>
            }
          />
        </View>
        {failed ? (
          <Text variant="footnote" color="danger" accessibilityRole="alert">
            {copy.saveFailed()}
          </Text>
        ) : null}
      </View>
      <View style={styles.actions}>
        <Button label={t`Save`} onPress={save} />
        <DeclineButton label={t`Cancel`} onPress={leave} />
        {editing === undefined ? null : <Button variant="ghost" label={t`Delete word`} onPress={remove} />}
      </View>
    </SettingsDialog>
  );
}

function Chip({ text, onRemove }: { text: string; onRemove: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const well = useWellFill();
  return (
    <View style={[styles.chip, { backgroundColor: well }]}>
      <Text variant="subheadline" numberOfLines={1} style={styles.chipText}>
        {text}
      </Text>
      <PressableScale onPress={onRemove} pressScale="pressSmall" accessibilityLabel={t`Remove ${text}`} containerStyle={styles.chipX}>
        <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={11} weight="semibold" tintColor={colors.text.secondary} />
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: 16, marginTop: 12 },
  heard: { gap: 8 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { flexDirection: "row", alignItems: "center", borderRadius: radius.full, paddingStart: 12, maxWidth: "100%" },
  chipText: { flexShrink: 1 },
  chipX: { width: 32, height: 32, alignItems: "center", justifyContent: "center" },
  addHit: { minHeight: 44, minWidth: 44, alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
  actions: { gap: 8, marginTop: 20 },
});
