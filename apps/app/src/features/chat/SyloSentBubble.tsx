/**
 * Words your Sylo sent into a coding session (capability `remote_by_sylo`), a `UserItem` marked `bySylo` (./Messages `UserBubble` chooses its row), on the person's
 * side but not drawn as theirs: the same shape, width cap and body type as their bubble (features/chat/bubble-style), but washed in the chat's accent (its
 * `subtle` tint) where theirs is solid, with "From <your Sylo's name> ›" as the first line INSIDE the bubble, so caption and words are one thing to tap
 * and to hold. The critic's note that tint plus border is two cues is answered by the border:
 * it is the accent's own faint hairline (`accent.border`, 1 pt), not the solid 1.5 pt outline the first design had, so the tint carries the look and the line
 * only keeps its edge on a white canvas. This file draws the bubble; ./Messages holds it like any bubble (its menu, Select), and a tap opens the message that
 * asked for it, or the task that did (./sylo-sent); with no source it only says who sent it.
 */
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { haptic, useTheme } from "@/design";
import { taskHref } from "@/features/background/task";
import { Text } from "@/ui";
import { bubbleFace } from "./bubble-style";
import { openMessage } from "./open-message";
import { type SyloSentTarget, syloSentCaption, syloSentLook } from "./sylo-sent";

/** The 44 pt every target keeps (Apple's and Material's floor). */
const TARGET = 44;
const BORDER = 1;

/** Opens what a Sylo-sent line leads to: the asking message in the chat, or the task. */
export function openSyloSent(target: SyloSentTarget): void {
  haptic("select");
  if (target.kind === "message") openMessage({ seq: target.seq, ...(target.thread === undefined ? {} : { thread: target.thread }) });
  else router.push(taskHref(target.run));
}

/** The bubble holding `children` (its words, or the words selected in place), with who sent it as its first line. */
export function SyloSentFace({ name, linked, children }: { name: string; linked: boolean; children: ReactNode }) {
  const { colors } = useTheme();
  const look = syloSentLook(colors);
  // the face is the root: Holdable's Pressable wraps exactly what is painted (its own box is capped at 84% of the column, as the typed bubble's is), so the touch
  // and accessibility box is the painted bubble. A wrapper of its own here (a second cap, an alignment of its own) drew the box wider and shorter than the face on Android.
  return (
    <View style={[bubbleFace.me, styles.face, { backgroundColor: look.fill, borderColor: look.edge }]} testID="sylo-sent-face">
      <View style={styles.caption}>
        <Text variant="footnote" style={{ color: look.label }} testID="sylo-sent-caption">
          {syloSentCaption(name)}
        </Text>
        {linked ? (
          <SymbolView name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }} size={11} weight="semibold" tintColor={look.label} />
        ) : null}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  caption: { flexDirection: "row", alignItems: "center", gap: 3, marginBottom: 2 },
  // the border adds to the face, so the padding gives it back: the text sits where it does in the filled bubble
  // at least 44 pt tall: the one target is the painted bubble
  face: {
    minHeight: TARGET,
    borderWidth: BORDER,
    paddingHorizontal: bubbleFace.me.paddingHorizontal - BORDER,
    paddingVertical: bubbleFace.me.paddingVertical - BORDER,
  },
});
