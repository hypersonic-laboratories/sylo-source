/**
 * Make a song: a style in a few words (or the lyrics to sing), how long, one take or two. The sheet checks the lyrics against the same plan rules the desk
 * uses, so a verse it could not fit says so here, before anything is asked of your Sylo. Progress shows on the library and here, with no percent.
 */
import { t } from "@lingui/core/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { ErrorLine } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { Button, Field, Segmented, Text } from "@/ui";
import { DetailSheet } from "@/ui/DetailSheet";
import { useSheetClose } from "@/ui/useSheetClose";
import { autoplay } from "./autoplay";
import { DEFAULT_SECONDS, type Draft, EMPTY_DRAFT, LYRICS_MAX, MAX_SECONDS, MIN_SECONDS, PROMPT_MAX, problem, requestOf } from "./compose";
import { clock } from "./model";
import { refusalWords } from "./words";

const LENGTHS = [60, DEFAULT_SECONDS, 210, MAX_SECONDS].filter((n) => n >= MIN_SECONDS && n <= MAX_SECONDS);

export function MakeSheet() {
  useLanguageUpdates();
  const { leaving, close } = useSheetClose("/music");
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [refused, setRefused] = useState<string | undefined>(undefined);
  const [sending, setSending] = useState(false);
  const check = problem(draft);
  const lyrics = draft.words === "lyrics";
  const make = async () => {
    setSending(true);
    setRefused(undefined);
    const { answer } = autoplay.make(requestOf(draft));
    const done = await answer;
    setSending(false);
    if (done.ok) close();
    else setRefused(refusalWords(done, "make"));
  };
  return (
    <DetailSheet label={t`Make a song`} leaving={leaving} onDismiss={() => close()}>
      <View style={styles.body}>
        <Segmented
          label={t`What to give your Sylo`}
          value={draft.words}
          onChange={(words) => setDraft({ ...draft, words, instrumental: false })}
          options={[
            { id: "style", label: t`Describe it` },
            { id: "lyrics", label: t`Your lyrics` },
          ]}
        />
        {lyrics ? (
          <Field
            label={t`Lyrics`}
            value={draft.lyrics}
            onChangeText={(lyricsText) => setDraft({ ...draft, lyrics: lyricsText })}
            multiline
            maxLength={LYRICS_MAX}
            placeholder={t`[Verse] …`}
          />
        ) : null}
        <Field
          label={lyrics ? t`Style (optional)` : t`Style`}
          value={draft.style}
          onChangeText={(style) => setDraft({ ...draft, style })}
          maxLength={lyrics ? 200 : PROMPT_MAX}
          multiline={!lyrics}
          placeholder={t`Upbeat synth-pop about a road trip, female vocals`}
        />
        {check.line ? <ErrorLine text={check.line} /> : null}
        <Segmented
          label={t({ message: "How long", context: "a song's length" })}
          value={draft.length}
          onChange={(length) => setDraft({ ...draft, length })}
          options={LENGTHS.map((seconds) => ({ id: seconds, label: clock(seconds * 1000) }))}
        />
        <Segmented
          label={t`How many takes`}
          value={draft.takes}
          onChange={(takes) => setDraft({ ...draft, takes })}
          options={[
            { id: 1, label: t`One take` },
            { id: 2, label: t`Two takes` },
          ]}
        />
        {lyrics ? null : (
          <Segmented
            label={t({ message: "Voice", context: "who sings a song" })}
            value={draft.instrumental ? 1 : 0}
            onChange={(on) => setDraft({ ...draft, instrumental: on === 1 })}
            options={[
              { id: 0, label: t`With voice` },
              { id: 1, label: t`Instrumental` },
            ]}
          />
        )}
        {refused ? <ErrorLine text={refused} /> : null}
        <Text variant="caption" color="tertiary">
          {t`It plays as soon as it is made. A song takes a minute or two.`}
        </Text>
        <Button label={t`Make`} onPress={() => void make()} disabled={!check.ready || sending} loading={sending} block />
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({ body: { gap: 16 } });
