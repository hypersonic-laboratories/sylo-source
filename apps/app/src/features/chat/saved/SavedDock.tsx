/**
 * SavedDock: a quiet line above the composer for a download your Sylo has just kept, "Saved invoice.pdf to your Drive", which opens that file
 * in the Library. One still waiting for a key is not called saved: "invoice.pdf isn’t saved yet" (rule 773), and the line says Saved when it is. Local to this device: it reads the `file` frames the chat already gets (core/files/saved.ts) and sends nothing.
 *
 *   ( ▭  Saved invoice.pdf to your Drive  › )
 *   ╭ composer ──────────────────────────────────╮
 *
 * - Only while the chat is open: a download kept while it was closed is in the Library, not announced later.
 * - It stays a while (12 s, and a screen reader is told once as it arrives), then goes by itself; pressing it opens the file and ends it.
 *   The newest three stand, so a burst of downloads never grows the dock past a few lines.
 * - A long name ends in an ellipsis inside the chip; the whole sentence is its accessibility label.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Platform, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { newSavedFiles, type SavedFile } from "@/core/files/saved";
import { announce, distance, layout, radius, useReducedMotion, useTheme } from "@/design";
import { useLibrary } from "@/features/library/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useBarInset } from "@/nav/barInset";
import { PressableScale, Text } from "@/ui";
import { swapExit } from "@/ui/swap";
import { useApprovalsChat } from "../approval/source";
import { appearStyle } from "../motion";

/** How long a line stays, and how many stand at once. */
const SHOWN_MS = 12_000;
const MOST = 3;

const DOC = { ios: "doc", android: "description", web: "description" } as SymbolViewProps["name"];

const GO = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" } as SymbolViewProps["name"];

const sentence = (file: SavedFile) => (file.waiting ? t`${{ name: file.name }} isn’t saved yet` : t`Saved ${{ name: file.name }} to your Drive`);

export function SavedDock({ onGrow }: { onGrow?: () => void }) {
  useLanguageUpdates();
  const chat = useApprovalsChat();
  const [lines, setLines] = useState<readonly SavedFile[]>([]);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  useEffect(() => {
    // a pretend chat in a dev state hears no Files
    if (!chat || typeof chat.onFiles !== "function") return;
    const saved = newSavedFiles();
    const drop = (id: string) => {
      const timer = timers.current.get(id);
      if (timer) clearTimeout(timer);
      timers.current.delete(id);
      setLines((was) => was.filter((line) => line.id !== id));
    };
    const off = chat.onFiles((event) => {
      const note = saved.see(event, Date.now());
      if (!note) return;
      setLines((was) => [...was.filter((line) => line.id !== note.id), note].slice(-MOST));
      // the same line said again (a waiting file that is saved now) starts its time over
      const earlier = timers.current.get(note.id);
      if (earlier) clearTimeout(earlier);
      timers.current.set(
        note.id,
        setTimeout(() => drop(note.id), SHOWN_MS),
      );
      const words = `${sentence(note)}.`;
      if (Platform.OS === "android") AccessibilityInfo.announceForAccessibility(words);
      else if (Platform.OS !== "web") announce(words);
    });
    const pending = timers.current;
    return () => {
      off();
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    };
  }, [chat]);

  const shown = useRef(0);
  useEffect(() => {
    if (lines.length > shown.current) onGrow?.();
    shown.current = lines.length;
  }, [lines.length, onGrow]);

  const reduced = useReducedMotion();
  const { colors, elevation } = useTheme();
  const barInset = useBarInset();
  if (lines.length === 0) return null;
  // the dock sits in the composer's column, as the approval dock does: on iOS that takes the system bar's edges
  const columnPad = Platform.OS === "ios" ? barInset : layout.gutter.compact;
  return (
    <View style={[styles.dock, { marginHorizontal: -columnPad }]}>
      {lines.map((line) => (
        <Animated.View key={line.id} style={appearStyle(reduced)} exiting={swapExit(reduced ? 0 : distance.micro)}>
          <PressableScale
            onPress={() => {
              const timer = timers.current.get(line.id);
              if (timer) clearTimeout(timer);
              timers.current.delete(line.id);
              setLines((was) => was.filter((l) => l.id !== line.id));
              // the file opens from what the frame told, before the Library has read its list (its page shows bones, never "gone")
              useLibrary.getState().apply({ kind: "file", file: line.file });
              router.push(`/file/${encodeURIComponent(line.id)}`);
            }}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={sentence(line)}
            accessibilityHint={t`Opens it in your Drive`}
            containerStyle={styles.hit}
            style={[styles.chip, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}
          >
            <SymbolView name={DOC} size={16} tintColor={colors.text.secondary} />
            {line.waiting ? null : (
              <Text variant="footnote" numberOfLines={1} style={styles.fixed}>
                <Trans>Saved</Trans>
              </Text>
            )}
            {/* only the name gives way, so the words that say where it went always show */}
            <Text variant="footnote" numberOfLines={1} style={styles.name}>
              {line.name}
            </Text>
            <Text variant="footnote" numberOfLines={1} style={styles.fixed}>
              {line.waiting ? t`isn’t saved yet` : t`to your Drive`}
            </Text>
            <SymbolView name={GO} size={11} tintColor={colors.text.tertiary} />
          </PressableScale>
        </Animated.View>
      ))}
      {Platform.OS === "web" ? (
        // the web's reader hears the line from this region; nothing to see
        <Text accessibilityLiveRegion="polite" style={styles.spoken}>
          {lines.map(sentence).join(". ")}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { marginBottom: 8, paddingHorizontal: layout.gutter.compact, gap: 8 },
  hit: { alignSelf: "flex-start", maxWidth: "100%" },
  chip: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingStart: 14,
    paddingEnd: 14,
    paddingVertical: 10,
    borderRadius: radius.card,
    borderCurve: "continuous",
  },
  fixed: { fontWeight: "500", flexShrink: 0 },
  name: { flexShrink: 1, fontWeight: "600" },
  spoken: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" },
});
