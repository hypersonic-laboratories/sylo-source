/**
 * The head of a group, as a chat with a person has its own (./PersonHeader): the way back, the group's faces with its name and how many people are in it
 * tucked under them, and ⓘ. A tap on the group or on ⓘ opens its page. The messages scroll under it into the page's colour.
 */
import { t } from "@lingui/core/macro";
import { type LayoutChangeEvent, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { layout, radius, useTheme } from "@/design";
import { PILL_REST_H, PILL_TUCK } from "@/features/chat/avatar-size";
import { BAR_FOOT, fadeHeight, TOP_PAD_NATIVE, TOP_PAD_WEB } from "@/features/chat/top-edge";
import { useLanguageUpdates } from "@/i18n/updates";
import { Glass, GlassIconButton, PressableScale, Text } from "@/ui";
import { BackButton } from "@/ui/BackButton";
import { EdgeFade } from "@/ui/EdgeFade";
import { heldStrip } from "@/ui/edgeFadeCurve";
import { FacesPlate } from "./GroupFaces";
import type { MemberFace } from "./group-people";

const HEAD_PLATE = 60;
const CIRCLE_TOP = (HEAD_PLATE - layout.hit) / 2;
const NAME_CLEAR = 8;
const TOP_PAD = Platform.OS === "web" ? TOP_PAD_WEB : TOP_PAD_NATIVE;

export function GroupHeader({
  chat,
  name,
  count,
  faces,
  onBack,
  onPage,
  onLayout,
}: {
  chat: string;
  name: string;
  /** "5 people"; none before the group was read. */
  count: string | undefined;
  faces: readonly MemberFace[];
  onBack: () => void;
  /** The group's page; none where there is none to open (before it was read, or for one the person is out of). */
  onPage?: (() => void) | undefined;
  onLayout: (event: LayoutChangeEvent) => void;
}) {
  useLanguageUpdates();
  const insets = useSafeAreaInsets();
  const { elevation } = useTheme();
  const nameW = useWindowDimensions().width - 2 * (layout.gutter.compact + layout.hit + NAME_CLEAR);
  const top = insets.top + TOP_PAD;
  const fade = fadeHeight(insets.top, top + HEAD_PLATE - PILL_TUCK + PILL_REST_H + BAR_FOOT);
  return (
    <View style={styles.bar} pointerEvents="box-none" onLayout={onLayout}>
      <EdgeFade edge="top" shown strip={heldStrip(insets.top)} height={fade} haze style={[styles.fade, { height: fade }]} />
      <View style={[styles.who, { paddingTop: top }]} pointerEvents="box-none">
        <PressableScale
          onPress={onPage}
          disabled={onPage === undefined}
          accessibilityRole={onPage === undefined ? "header" : "button"}
          accessibilityLabel={count === undefined ? name : `${name}, ${count}`}
          {...(onPage === undefined ? {} : { accessibilityHint: t`Opens the group’s page` })}
          style={styles.group}
          testID="group-head"
        >
          <FacesPlate chat={chat} faces={faces} size={HEAD_PLATE} />
          <View style={[styles.pill, { maxWidth: nameW, boxShadow: elevation.pill }]}>
            <Glass flat style={styles.glass}>
              <Text variant="subheadline.strong" numberOfLines={1} maxFontSizeMultiplier={1.3} style={styles.name}>
                {name}
              </Text>
              {count === undefined ? null : (
                <Text variant="caption" color="secondary" numberOfLines={1} maxFontSizeMultiplier={1.3} style={styles.count}>
                  {count}
                </Text>
              )}
            </Glass>
          </View>
        </PressableScale>
      </View>
      <View style={[styles.start, { top: top + CIRCLE_TOP }]}>
        <BackButton onPress={onBack} accessibilityLabel={t`Back to chats`} />
      </View>
      {onPage === undefined ? null : (
        <View style={[styles.end, { top: top + CIRCLE_TOP }]}>
          <GlassIconButton symbol="info.circle" fallback="info" label={t`Group page`} haptic="select" onPress={onPage} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { position: "absolute", top: 0, start: 0, end: 0 },
  fade: { position: "absolute", top: 0, left: 0, right: 0 },
  who: { alignItems: "center", paddingBottom: BAR_FOOT },
  group: { alignItems: "center" },
  pill: { marginTop: -PILL_TUCK, borderRadius: radius.full },
  glass: {
    minHeight: PILL_REST_H,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 14,
    borderRadius: radius.full,
    overflow: "hidden",
  },
  name: { fontWeight: "600", textAlign: "center", flexShrink: 1 },
  count: { flexShrink: 0, fontVariant: ["tabular-nums"] },
  start: { position: "absolute", start: layout.gutter.compact },
  end: { position: "absolute", end: layout.gutter.compact },
});
