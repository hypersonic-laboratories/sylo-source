/**
 * The mark of a row on a task's timeline: a small disc with a glyph for what the row is about (a search, a page read, a note kept, a device, the
 * person's own hand, a message), which is the step's own kind from the record, in the colour of how it went (working: the accent; did not work: red; any other: quiet). Decorative: the row's words say all of it.
 */
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { View } from "react-native";

import { useTheme } from "@/design";

import type { ActivityKind } from "./activity";

export type MarkKind = ActivityKind | "you" | "message" | "sent" | "helper" | "worked";
export type MarkState = "running" | "done" | "failed" | "declined" | "quiet";

const GLYPH: Record<MarkKind, SymbolViewProps["name"]> = {
  search: { ios: "magnifyingglass", android: "search", web: "search" },
  read: { ios: "globe", android: "language", web: "language" },
  memory: { ios: "bookmark.fill", android: "bookmark", web: "bookmark" },
  device: { ios: "desktopcomputer", android: "computer", web: "computer" },
  hand: { ios: "hand.raised.fill", android: "back_hand", web: "back_hand" },
  you: { ios: "person.fill", android: "person", web: "person" },
  other: { ios: "bolt.fill", android: "bolt", web: "bolt" },
  message: { ios: "bubble.left.fill", android: "chat_bubble", web: "chat_bubble" },
  sent: { ios: "paperplane.fill", android: "send", web: "send" },
  helper: { ios: "arrow.triangle.branch", android: "hub", web: "hub" },
  worked: { ios: "list.bullet", android: "list", web: "list" },
};

/** The mark's box, in pt: one size on every row of the rail. */
export const KIND_MARK = 24;

export function KindMark({ kind, state }: { kind: MarkKind; state: MarkState }) {
  const { colors: c } = useTheme();
  const tone =
    state === "running"
      ? { bg: c.accent.subtle, fg: c.accent.text }
      : state === "failed"
        ? { bg: c.status.dangerSubtle, fg: c.status.dangerText }
        : { bg: c.bg.sunken, fg: c.text.secondary };
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ width: KIND_MARK, height: KIND_MARK, borderRadius: KIND_MARK / 2, backgroundColor: tone.bg, alignItems: "center", justifyContent: "center" }}
    >
      <SymbolView name={GLYPH[kind]} size={13} weight="semibold" tintColor={tone.fg} />
    </View>
  );
}
