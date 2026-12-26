/**
 * The head of a chat with a person, as the chat with your Sylo has its own: the way back, their photo or initials with their name tucked under it, and ⋯.
 * The messages scroll under it into the page's colour. A tap on the person opens their contact's page.
 */
import { t } from "@lingui/core/macro";
import { type ComponentRef, useRef } from "react";
import { type LayoutChangeEvent, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { layout, radius, useTheme } from "@/design";
import { PILL_REST_H, PILL_TUCK } from "@/features/chat/avatar-size";
import { BAR_FOOT, fadeHeight, TOP_PAD_NATIVE, TOP_PAD_WEB } from "@/features/chat/top-edge";
import { PersonDisc } from "@/features/people/PersonDisc";
import type { RowFrame } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/updates";
import { Glass, GlassIconButton, PressableScale, Text } from "@/ui";
import { BackButton } from "@/ui/BackButton";
import { EdgeFade } from "@/ui/EdgeFade";
import { heldStrip } from "@/ui/edgeFadeCurve";
import { fullName } from "./chat-words";

/** A person at the head of their chat (pt). */
const HEAD_DISC = 60;
/** How far the circles at the edges stand under the top of the disc (pt), so the three share a middle. */
const CIRCLE_TOP = (HEAD_DISC - layout.hit) / 2;
/** The least air between the name and a circle (pt). */
const NAME_CLEAR = 8;
const TOP_PAD = Platform.OS === "web" ? TOP_PAD_WEB : TOP_PAD_NATIVE;

export interface HeadPerson {
  readonly account: string;
  readonly name: string | undefined;
  readonly photo: string | undefined;
}

export function PersonHeader({
  person,
  isAlone,
  onBack,
  onPerson,
  onMore,
  onLayout,
}: {
  person: HeadPerson;
  /** Nothing scrolls under it, and the person stands in the page itself: an empty chat's first message. */
  isAlone: boolean;
  onBack: () => void;
  /** Their contact's page; none for one who isn't a contact any more. */
  onPerson?: (() => void) | undefined;
  onMore?: ((at: RowFrame) => void) | undefined;
  onLayout: (event: LayoutChangeEvent) => void;
}) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { elevation } = useTheme();
  const more = useRef<ComponentRef<typeof View>>(null);
  const name = fullName(person.name);
  // a long name is cut before it reaches the circles at the edges
  const nameW = useWindowDimensions().width - 2 * (layout.gutter.compact + layout.hit + NAME_CLEAR);
  const top = insets.top + TOP_PAD;
  const fade = fadeHeight(insets.top, top + HEAD_DISC - PILL_TUCK + PILL_REST_H + BAR_FOOT);
  return (
    <View style={styles.bar} pointerEvents="box-none" onLayout={onLayout}>
      <EdgeFade edge="top" shown={!isAlone} strip={heldStrip(insets.top)} height={fade} haze style={[styles.fade, { height: fade }]} />
      <View style={[styles.who, { paddingTop: top }]} pointerEvents="box-none">
        {isAlone ? (
          <View style={styles.room} />
        ) : (
          <PressableScale
            onPress={onPerson}
            disabled={onPerson === undefined}
            accessibilityRole={onPerson === undefined ? "header" : "button"}
            accessibilityLabel={name}
            {...(onPerson === undefined ? {} : { accessibilityHint: t`Opens their contact page` })}
            style={styles.person}
            testID="chat-person"
          >
            <PersonDisc name={person.name} account={person.account} photo={person.photo} size={HEAD_DISC} />
            <View style={[styles.pill, { maxWidth: nameW, boxShadow: elevation.pill }]}>
              <Glass flat style={styles.glass}>
                <Text variant="subheadline.strong" numberOfLines={1} maxFontSizeMultiplier={1.3} style={styles.name}>
                  {name}
                </Text>
              </Glass>
            </View>
          </PressableScale>
        )}
      </View>
      <View style={[styles.start, { top: top + CIRCLE_TOP }]}>
        <BackButton onPress={onBack} accessibilityLabel={t`Back to chats`} />
      </View>
      {onMore === undefined ? null : (
        <View ref={more} collapsable={false} style={[styles.end, { top: top + CIRCLE_TOP }]}>
          <GlassIconButton
            symbol="ellipsis"
            fallback="more_horiz"
            label={t`Chat options`}
            haptic="select"
            onPress={() => more.current?.measureInWindow((x, y, width, height) => onMore({ x, y, width, height }))}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: "absolute", top: 0, start: 0, end: 0 },
  fade: { position: "absolute", top: 0, left: 0, right: 0 },
  who: { alignItems: "center", paddingBottom: BAR_FOOT },
  person: { alignItems: "center" },
  room: { height: HEAD_DISC },
  pill: { marginTop: -PILL_TUCK, borderRadius: radius.full },
  glass: { minHeight: PILL_REST_H, justifyContent: "center", paddingHorizontal: 14, borderRadius: radius.full, overflow: "hidden" },
  name: { fontWeight: "600", textAlign: "center" },
  start: { position: "absolute", start: layout.gutter.compact },
  end: { position: "absolute", end: layout.gutter.compact },
});
