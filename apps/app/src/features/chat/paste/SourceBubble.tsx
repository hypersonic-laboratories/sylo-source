/**
 * The person's side of the chat for a paste that goes to your Sylo as a source (client protocol, rules 447 to 466):
 *
 *   Pasting 3 of 8                      the bubble while the parts go (./import-desk), or the reason it was turned away, with Try again
 *   Pasted 148 lines from ChatGPT       your Sylo's own message, fixed words (said as "Imported 218 messages" for a history), tapping it opens the source
 *   12 new facts                        and how it stands, the server's status line for the source (./import-readings)
 *
 * The words of the paste are in neither: counts and fixed copy alone.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router } from "expo-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { announce, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { liveSources } from "../../mepedia/noted/live-link";
import { sendAsMessage, useSendAsMessage } from "../../mepedia/sources/send-as-message";
import { useWatchSources } from "../../mepedia/sources/use-sources";
import { sendStyle } from "../motion";
import type { UserItem } from "../store";
import { bubbleLabel, bubbleText, type ReadingLine, readingLine, sourcePath, wayOf } from "./import-words";
import { importDesk, importReadings } from "./paste-link";

const FRESH = 900;

function useReading(source: string) {
  // the chat asks for the sources itself: the store's marker (which a read needs) comes with the list, and the list is otherwise only asked for by Mepedia's screens
  useWatchSources(liveSources);
  useEffect(() => importReadings.want(source), [source]);
  return useSyncExternalStore(
    importReadings.subscribe,
    () => importReadings.get(source),
    () => undefined,
  );
}

export function SourceBubble({ item, source }: { item: UserItem; source: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [fresh] = useState(() => Date.now() - item.at < FRESH);
  const reading = useReading(source);
  // the card's second line is the server's status line for the import, the same object every other screen draws: no line before the source is held
  const line = readingLine(reading);
  const open = () => router.push(sourcePath(source) as never);
  // the message's fixed words say "Pasted"; a history or a file is not a paste, and its bubble says how it came in (a forgotten history keeps its way).
  // Until the source is held there is no way to say: the first line says neither "Pasted" nor a count, and there is no second line
  const way = reading === undefined ? undefined : wayOf(reading);
  const text = bubbleText(item.text, way);
  const label = bubbleLabel(text, line);
  return (
    <Animated.View style={[styles.row, fresh ? sendStyle(reduced) : null]}>
      <PressableScale
        onPress={open}
        haptic="select"
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={way === "paste" ? t`Opens what you pasted` : t`Opens the import`}
        containerStyle={styles.outer}
        style={[styles.fill, { backgroundColor: colors.bubble.meBg }]}
      >
        <Text variant="body" style={{ color: colors.bubble.meText }}>
          {text}
        </Text>
      </PressableScale>
      {line === undefined ? null : <ReadingText line={line} source={source} onPress={open} />}
    </Animated.View>
  );
}

function ReadingText({ line, source, onPress }: { line: ReadingLine; source: string; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const stand = useSendAsMessage(line.send ? source : undefined);
  const failed = typeof stand === "object";
  // "Nothing here was about you · Send it as a message": the tap sends it right here, and is done once it has; a failed send says so and
  // offers it again. Anything else opens the source.
  const sentOut = line.send === true && stand === "sent";
  const tail =
    line.send !== true || sentOut ? undefined : stand === "sending" ? t`Sending…` : failed ? t`Couldn’t send it. Try again` : t`Send it as a message`;
  const words = sentOut ? t`${{ text: line.text }} · Sent as a message` : line.text;
  const sends = tail !== undefined && stand !== "sending";
  // while it goes, and once it went, the line is words only: a tap has nothing left to do, and must not jump to the source
  const inert = sentOut || stand === "sending";
  useEffect(() => {
    if (line.tone === "warn" || line.send) announce(line.text, { shownIn: "live-region" });
  }, [line.text, line.tone, line.send]);
  useEffect(() => {
    if (stand === "sent") announce(t`Sent as a message`, { shownIn: "live-region" });
    else if (failed) announce(stand.failed);
  }, [stand, failed]);
  if (inert) {
    return (
      <View style={styles.line}>
        <Text variant="footnote" color="secondary" align="right" accessibilityLiveRegion="polite" accessibilityRole="text">
          {tail === undefined ? words : `${words} · ${tail}`}
        </Text>
      </View>
    );
  }
  return (
    <PressableScale
      onPress={sends ? () => void sendAsMessage.send(liveSources, source) : onPress}
      haptic="select"
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={tail === undefined ? words : t`${{ text: line.text }}. ${tail}`}
      hitSlop={8}
      style={styles.line}
    >
      <Text variant="footnote" color="secondary" align="right" accessibilityLiveRegion="polite">
        {words}
        {tail === undefined ? null : (
          <>
            {" · "}
            <Text variant="footnote" style={{ color: colors.text.link }}>
              {tail}
            </Text>
          </>
        )}
      </Text>
    </PressableScale>
  );
}

export function LocalBubble({ item }: { item: UserItem }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const [fresh] = useState(() => Date.now() - item.at < FRESH);
  const importing = item.importing;
  const refused = importing?.phase === "refused";
  useEffect(() => {
    if (refused) announce(item.text, { shownIn: "live-region" });
  }, [refused, item.text]);
  if (importing === undefined) return null;
  return (
    <Animated.View style={[styles.row, fresh ? sendStyle(reduced) : null]}>
      <View
        accessible
        accessibilityLabel={item.text}
        accessibilityLiveRegion={refused ? "assertive" : "polite"}
        style={[styles.bubble, { backgroundColor: refused ? colors.bg.sunken : colors.bubble.meBg }]}
      >
        <Text variant="body" style={{ color: refused ? colors.text.primary : colors.bubble.meText }}>
          {item.text}
        </Text>
      </View>
      {refused ? (
        <View style={styles.actions}>
          {importing.again ? (
            <PressableScale
              onPress={() => importDesk.again(importing.importId)}
              haptic="select"
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={t`Try again`}
              hitSlop={8}
              style={styles.line}
            >
              <Text variant="footnote" style={{ color: colors.text.link }}>
                <Trans>Try again</Trans>
              </Text>
            </PressableScale>
          ) : null}
          <PressableScale
            onPress={() => importDesk.dismiss(importing.importId)}
            haptic="select"
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`Dismiss`}
            hitSlop={8}
            style={styles.line}
          >
            <Text variant="footnote" color="secondary">
              <Trans>Dismiss</Trans>
            </Text>
          </PressableScale>
        </View>
      ) : null}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "flex-end" },
  outer: { alignSelf: "flex-end", maxWidth: "84%" },
  // the pressable bubble is as wide as its words, so its 84 % is the outer's, not its own
  fill: {
    paddingHorizontal: 14,
    paddingVertical: (40 - typeScale.body.lineHeight) / 2,
    borderRadius: radius.bubble,
    borderBottomEndRadius: radius.tag,
    borderCurve: "continuous",
  },
  bubble: {
    alignSelf: "flex-end",
    maxWidth: "84%",
    paddingHorizontal: 14,
    paddingVertical: (40 - typeScale.body.lineHeight) / 2,
    borderRadius: radius.bubble,
    borderBottomEndRadius: radius.tag,
    borderCurve: "continuous",
  },
  line: { marginTop: 4, marginEnd: 6, minHeight: 28, justifyContent: "center" },
  actions: { flexDirection: "row", alignItems: "center", gap: 16 },
});
