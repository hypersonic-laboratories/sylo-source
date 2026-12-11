/**
 * One idea in the list: the clay icon on the leading edge, the offer in 17 pt medium (two lines at
 * most), and a 16 pt muted body of up to four lines, in a 16 pt-padded row. Rows are on the canvas with no card chrome and a hairline between them
 * (./IdeasScreen.tsx draws it). Where an idea came from is in its sheet, not on every row.
 *
 *   ◉  I can draft your reply to Kunwar tonight
 *      His second follow-up came in at 2:18 AM and is still
 *      unread. I'll have a short answer ready for you to read,
 *      with the two questions he asked answered.
 *
 * A tap opens the idea's sheet; a press and hold (the web: a right-click) opens its menu, and a screen reader finds the same three acts as actions
 * on the card. Nothing is sent from here.
 */

import { t } from "@lingui/core/macro";
import { type ComponentRef, useRef } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { haptic } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { TopicIcon } from "../feed/TopicIcon";
import { postTime, postTimeSpoken } from "../feed/time";
import { IDEA_ACTS, type IdeaAct } from "./acts";
import { cardLines, cardSpoken, ORIGIN_WORDS } from "./model";
import type { Idea } from "./shape";

/** Press and hold: long enough that a scroll is never one, short enough to feel held. */
const HOLD_MS = 400;
/** The icon's size: a 40 pt clay render in the gutter, the text column starting 70 pt in. */
const ICON = 40;
/** The row's padding above and below its words: 16 pt each side of the text, with the hairline between rows. */
export const ROW_PAD = 16;

/** Where a held card sits on screen, for its menu to lift it in place. */
export type CardFrame = { x: number; y: number; width: number; height: number };

export type CardAct = IdeaAct;

export function IdeaCard({
  idea,
  now,
  onOpen,
  onHold,
  onAct,
}: {
  idea: Idea;
  now: number;
  onOpen: (idea: Idea) => void;
  onHold: (idea: Idea, frame: CardFrame) => void;
  onAct: (idea: Idea, act: CardAct) => void;
}) {
  useLanguageUpdates();
  const face = useRef<ComponentRef<typeof View>>(null);
  const hold = () =>
    face.current?.measureInWindow((x, y, width, height) => {
      haptic("select");
      onHold(idea, { x, y, width, height });
    });
  // the desktop: a right-click opens the menu, as a hold does (and Shift+F10 or the Menu key on the focused card)
  const onContextMenu = (e: { preventDefault: () => void }) => {
    e.preventDefault();
    hold();
  };
  return (
    <View ref={face} collapsable={false}>
      <PressableScale
        onPress={() => onOpen(idea)}
        onLongPress={hold}
        delayLongPress={HOLD_MS}
        {...(Platform.OS === "web" ? ({ onContextMenu } as object) : null)}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={cardSpoken(idea, now, postTimeSpoken)}
        accessibilityHint={t`Opens why I suggested this. Press and hold for more`}
        accessibilityActions={IDEA_ACTS.map((a) => ({ ...a }))}
        onAccessibilityAction={(e) => onAct(idea, e.nativeEvent.actionName as CardAct)}
        style={styles.card}
      >
        <IdeaFace idea={idea} now={now} />
      </PressableScale>
    </View>
  );
}

/** What a card shows, without its press: the menu lifts a copy of it. */
export function IdeaFace({ idea }: { idea: Idea; now?: number }) {
  useLanguageUpdates();
  const lines = cardLines(useFontScale());
  return (
    <>
      <TopicIcon icon={idea.icon} size={ICON} />
      <View style={styles.col}>
        <Text variant="body" numberOfLines={lines.title} style={styles.offer}>
          {idea.title}
        </Text>
        <Text variant="callout" color="secondary" numberOfLines={lines.body}>
          {idea.body}
        </Text>
      </View>
    </>
  );
}

/** "From your email · 3h ago": the tag as the card shows it. A getting-started idea has no time of its own. */
export function tagLine(idea: Pick<Idea, "origin" | "at">, now: number): string {
  const { tag } = ORIGIN_WORDS[idea.origin];
  return idea.origin === "start" ? tag : `${tag} · ${postTime(idea.at, now)}`;
}

const styles = StyleSheet.create({
  // the face carries the padding, so the whole card is the target and a press shrinks it as one
  card: { flexDirection: "row", gap: 14, paddingVertical: ROW_PAD },
  col: { flex: 1, minWidth: 0, gap: 4 },
  // the offer is medium (500), not the app's semibold headline
  offer: { fontWeight: "500" },
});
