/**
 * The parts of a source's screen (./SourceDetailScreen): the exact words of the person's a fact rests on, an import's own lines and its
 * pasted words, and the facts that rest on the source.
 *
 * - The pasted words are read a part at a time, only while they are shown, held in this component's state and nowhere else: not in a route,
 *   not in a store, not in a log. Hiding them, or leaving the screen, lets them go.
 * - Sending them as a message is only ever the person's tap; nothing here sends a word by itself.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import type { SourcesSource } from "./source";
import { type ImportView, partWhy } from "./view";

/** The exact words of the person's that facts rest on: a quote on a rule, the way Chat quotes a message. */
export function Quotes({ quotes }: { quotes: readonly string[] }) {
  const { colors } = useTheme();
  return (
    <View style={styles.block}>
      {quotes.map((quote) => (
        <View key={quote} style={[styles.quote, { borderStartColor: colors.accent.solid }]}>
          <Text variant="body" selectable>
            {t`“${quote}”`}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** What an import is called and how far reading it got, line by line; a forgotten one says only that it is. */
export function ImportLines({ view }: { view: ImportView }) {
  return (
    <View style={styles.block} accessibilityLiveRegion="polite">
      {view.progress.length === 0 ? <Text variant="headline">{view.title}</Text> : null}
      {view.forgotten === undefined ? null : (
        <Text variant="subheadline" color="secondary">
          {view.forgotten}
        </Text>
      )}
      {view.progress.map((line, i) => (
        <Text key={line} variant={i === 0 ? "headline" : "subheadline"} color={i === 0 ? undefined : "secondary"} style={styles.tabular}>
          {line}
        </Text>
      ))}
      {view.bodyLine === "" ? null : (
        <Text variant="footnote" color="tertiary">
          {view.bodyLine}
        </Text>
      )}
    </View>
  );
}

/** An import's words (pasted, or from a file), read a part at a time while they are shown. */
export function PastedWords({
  id,
  sources,
  name,
  words: say,
}: {
  id: string;
  sources: SourcesSource;
  name: string;
  words: { readonly title: string; readonly show: string; readonly hide: string };
}) {
  useLanguageUpdates();
  const [words, setWords] = useState<{ texts: readonly string[]; total: number } | undefined>(undefined);
  const [state, setState] = useState<"idle" | "reading" | { failed: string }>("idle");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const readNext = async () => {
    const next = (words?.texts.length ?? 0) + 1;
    setState("reading");
    const read = await sources.readPart(id, next);
    if (!alive.current) return;
    if (read.kind === "read") {
      setWords((held) => ({ texts: [...(held?.texts ?? []), read.text], total: read.parts }));
      setState("idle");
    } else setState({ failed: read.kind === "failed" ? partWhy(read, name) : t`There are no words to show.` });
  };

  const shown = words !== undefined;
  const more = shown && words.texts.length < words.total;
  return (
    <View style={styles.block}>
      {shown ? (
        <View accessibilityLabel={say.title} style={styles.words}>
          <Text variant="callout" selectable>
            {words.texts.join("")}
          </Text>
        </View>
      ) : null}
      {typeof state === "object" ? (
        <Text variant="footnote" color="danger" accessibilityRole="alert">
          {state.failed}
        </Text>
      ) : null}
      <View style={styles.acts}>
        {!shown ? (
          <Button label={say.show} variant="secondary" block={false} loading={state === "reading"} onPress={() => void readNext()} />
        ) : (
          <>
            {more ? (
              <Button
                label={t`Show the next part (${{ next: words.texts.length + 1 }} of ${{ total: words.total }})`}
                variant="secondary"
                block={false}
                loading={state === "reading"}
                onPress={() => void readNext()}
              />
            ) : null}
            <Button
              label={say.hide}
              variant="secondary"
              block={false}
              onPress={() => {
                setWords(undefined);
                setState("idle");
              }}
            />
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { paddingHorizontal: 16, paddingVertical: 14, gap: 8 },
  quote: { borderStartWidth: 3, paddingStart: 12, paddingVertical: 2 },
  words: { gap: 8 },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tabular: { fontVariant: ["tabular-nums"] },
});
