/**
 * Settings → Custom words: names and terms the person wants heard right, each with the spellings it is often written as instead. The list
 * is your Sylo's (it fixes a voice message's transcript with it), read and saved over the chat's connection; a saved change shows at once and
 * says "Saving…" until your Sylo shows it.
 *
 *   Names and terms your Sylo should hear right
 *   ┌ ＋ Add a word                     ┐
 *   ├ Kubernetes                       › ┤
 *   ├ Sylo   Sounds like silo, sigh low › ┤   swipe to delete (the web: on hover); tap to edit
 *   └──────────────────────────────────┘
 *
 * No words: a short empty state with Add a word. Offline: the list it knows can still be changed and goes when it's back. A Sylo from before
 * custom words: said in words, nothing to change.
 *
 * Dev (sample build): ?words=none | older | offline | loading.
 */

import { t } from "@lingui/core/macro";
import { wordKey } from "@sylo/protocol/client/voice";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { haptic, useTheme } from "@/design";
import { LEDE } from "@/features/settings/page-air";
import { type Glyph, Group, Row, SettingsPage } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, SwipeGroup, SwipeRow, Text } from "@/ui";
import * as copy from "./copy";
import { heardLine, MAX_CUSTOM_WORDS, NEARLY_FULL, shownWords, withoutWord } from "./model";
import type { WordsState } from "./source";
import { deleted, settleDeleted, UNDO_MS, useDeleted } from "./undo";
import { useWordsSource, useWordsState } from "./use-words";

/** The header's "+" (its act: a header takes plain names, no font-specific type). */
const ADD_ICON = { ios: "plus", android: "add", web: "add" };
const WORDS_ICON: Glyph = { ios: "character.cursor.ibeam", android: "spellcheck", web: "spellcheck" };
const TRASH: Glyph = { ios: "trash", android: "delete", web: "delete" };

export const openWord = (key?: string) =>
  router.push(key === undefined ? ("/settings/custom-word" as never) : ({ pathname: "/settings/custom-word", params: { key } } as never));

export function CustomWordsScreen() {
  const source = useWordsSource();
  const state = useWordsState(source);
  // the page's own act, at its header's end: "+" adds a word (the empty page keeps its own button, and a full list takes no more)
  const add =
    state.status !== "older" && state.editable && state.words.length > 0 && state.words.length < MAX_CUSTOM_WORDS
      ? { icon: ADD_ICON, label: copy.add(), onPress: () => openWord(), testID: "words-add" }
      : undefined;
  return (
    <SettingsPage title={copy.title()} {...(add ? { action: add } : null)}>
      <Text variant="body" color="secondary" style={styles.lede}>
        {copy.subtitle()}
      </Text>
      <Body state={state} onSave={source.save} />
    </SettingsPage>
  );
}

function Body({ state, onSave }: { state: WordsState; onSave: (words: WordsState["words"]) => boolean }) {
  if (state.status === "older") return <Older />;
  if (!state.editable) return <Quiet words={state.status === "offline" ? copy.offlineUnknown() : copy.loading()} />;
  return (
    <>
      <Undo state={state} onSave={onSave} />
      {state.words.length === 0 ? <Empty /> : <List state={state} onSave={onSave} />}
      {state.status === "offline" ? <Quiet words={copy.offline()} /> : state.waiting ? <Quiet words={copy.waiting()} /> : null}
    </>
  );
}

function Quiet({ words }: { words: string }) {
  return (
    <Text variant="footnote" color="tertiary" style={styles.quiet} accessibilityLiveRegion="polite">
      {words}
    </Text>
  );
}

function Older() {
  return (
    <View style={styles.center}>
      <Text variant="headline" accessibilityRole="header" align="center">
        {copy.olderTitle()}
      </Text>
      <Text variant="body" color="secondary" align="center">
        {copy.olderBody()}
      </Text>
    </View>
  );
}

function Empty() {
  const { colors } = useTheme();
  return (
    <View style={styles.center}>
      <SymbolView name={WORDS_ICON} size={34} tintColor={colors.text.tertiary} />
      <Text variant="headline" accessibilityRole="header" align="center">
        {copy.emptyTitle()}
      </Text>
      <Text variant="body" color="secondary" align="center">
        {copy.emptyBody()}
      </Text>
      <View style={styles.add}>
        <Button label={copy.add()} onPress={() => openWord()} />
      </View>
    </View>
  );
}

function List({ state, onSave }: { state: WordsState; onSave: (words: WordsState["words"]) => boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const remove = (key: string) => {
    const entry = state.words.find((each) => wordKey(each.word) === key);
    if (entry === undefined || !onSave(withoutWord(state.words, key))) return;
    haptic("commit");
    deleted(entry);
  };
  return (
    <>
      <SwipeGroup>
        <Group plain note={state.words.length >= NEARLY_FULL ? copy.count(state.words.length, MAX_CUSTOM_WORDS) : undefined}>
          {shownWords(state.words).map((entry) => {
            const key = wordKey(entry.word);
            const heard = heardLine(entry);
            return (
              <SwipeRow key={key} trailing={{ key: "delete", label: t`Delete`, icon: TRASH, tone: "danger", run: () => remove(key) }}>
                <View style={{ backgroundColor: colors.bg.surface }}>
                  <Row
                    title={entry.word}
                    line={heard === "" ? undefined : copy.soundsLike(heard)}
                    chevron
                    onPress={() => openWord(key)}
                    accessibilityHint={t`Edit or delete this word`}
                  />
                </View>
              </SwipeRow>
            );
          })}
        </Group>
      </SwipeGroup>
    </>
  );
}

/** The word just deleted, with Undo, for a few seconds. */
function Undo({ state, onSave }: { state: WordsState; onSave: (words: WordsState["words"]) => boolean }) {
  useLanguageUpdates();
  const gone = useDeleted((s) => s.word);
  const seq = useDeleted((s) => s.seq);
  useEffect(() => {
    if (seq === 0) return;
    const timer = setTimeout(settleDeleted, UNDO_MS);
    return () => clearTimeout(timer);
  }, [seq]);
  // leaving the screen lets the offer go
  useEffect(() => settleDeleted, []);
  if (gone === undefined) return null;
  const back = () => {
    const taken = state.words.some((each) => wordKey(each.word) === wordKey(gone.word));
    if (!taken) onSave([...state.words, gone]);
    settleDeleted();
  };
  return (
    <Group>
      <Row title={copy.deletedLine(gone.word)} action={{ label: t`Undo`, onPress: back, hint: t`Puts the word back` }} />
    </Group>
  );
}

const styles = StyleSheet.create({
  // the page's first words, a breath under the header; the list's own gap follows
  lede: LEDE,
  quiet: { marginTop: 12, paddingHorizontal: 16 },
  center: { alignItems: "center", gap: 10, paddingVertical: 32, paddingHorizontal: 16 },
  add: { marginTop: 8, alignSelf: "stretch" },
});
