/**
 * One app's row in Manage apps: its glyph and name only (where it came from is on its page in Settings), a ⋯ for its menu and a handle to drag it. Main chat has neither (it is always first), and says
 * so. The row sits where ./layout.ts puts it, absolutely, and its handle drags it over the whole list: the row follows the finger on the UI thread
 * and nothing else moves until the drop, when it settles into its place and the rows around it take theirs.
 *
 *   ◌ Remote                          ⋯  ≡        any other app
 *   ◌ Main chat           Always first 🔒          Main chat
 *
 * Screen readers get the menu's moves as the row's own actions (there is no dragging for them). The handle is a pointer's and a finger's.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ComponentRef, memo, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { haptic, radius, tween, useReducedMotion, useTheme } from "@/design";
import type { RowFrame } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/updates";
import { type AppId, type Group, LOCKED, type MenuKey, menuKeys } from "@/nav/apps";
import { AppGlyph } from "@/nav/sylonav/AppGlyph";
import { PressableScale, Text } from "@/ui";
import { ROW_H } from "./layout";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const SETTLE_MS = 180;
const LIFT_SCALE = 1.03;

/** What a row's accessibility actions are called, from the menu's own words. */
const actionLabel = (key: MenuKey): string => {
  switch (key) {
    case "edit":
      return t`Edit`;
    case "details":
      return t`Details`;
    case "keys":
      return t`Keys and sign-ins`;
    case "moveUp":
      return t`Move up`;
    case "moveDown":
      return t`Move down`;
    case "toTabbar":
      return t`Move to tab bar`;
    case "toSidebar":
      return t`Move to sidebar`;
    case "toHidden":
      return t`Hide`;
    case "uninstall":
      return t`Uninstall`;
  }
};

export type DragHandlers = {
  /** The row's handle was taken. */
  onLift: (id: AppId) => void;
  /** The finger moved: how far the row has travelled from where it lay (list points). */
  onDrag: (id: AppId, dy: number) => void;
  /** The finger let go (`cancelled`: something took the gesture; nothing moves). */
  onDrop: (id: AppId, dy: number, cancelled: boolean) => void;
};

export const ManageRow = memo(function ManageRow({
  id,
  label,
  group,
  y,
  index,
  count,
  dim,
  drag: handlers,
  onMenu,
  onPick,
  onOpen,
}: {
  id: AppId;
  label: string;
  group: Group;
  /** Where the row's top is in the list (./layout.ts). */
  y: number;
  /** Its place in its group, and how many the group holds. */
  index: number;
  count: number;
  /** A full tab bar will send this one to the sidebar if the dragged app is dropped now. */
  dim: boolean;
  drag: DragHandlers;
  /** The ⋯ was pressed: the menu opens from this frame. */
  onMenu: (id: AppId, from: RowFrame) => void;
  /** A move made from the row's own screen-reader actions (the menu's, without the menu). */
  onPick: (id: AppId, key: MenuKey) => void;
  /** The glyph or name was pressed: the app's own page opens. */
  onOpen: (id: AppId) => void;
}) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const locked = id === LOCKED;
  const top = useSharedValue(y);
  const drag = useSharedValue(0);
  const lift = useSharedValue(0);
  const start = useSharedValue(0);
  const dropped = useRef(false);
  const [, tick] = useState(0);
  const more = useRef<ComponentRef<typeof View>>(null);

  // a new place: a row that was dragged and let go settles from where it was let go; the others travel there
  useLayoutEffect(() => {
    if (dropped.current) {
      dropped.current = false;
      const seen = top.get() + drag.get();
      top.set(y);
      drag.set(seen - y);
      drag.set(withTiming(0, tween(reduced ? 1 : SETTLE_MS)));
      lift.set(withTiming(0, tween(reduced ? 1 : SETTLE_MS)));
    } else top.set(withTiming(y, tween(reduced ? 1 : SETTLE_MS)));
  }, [y, top, drag, lift, reduced]);

  // let go over the place it came from: nothing changed place, so the settle above never runs
  useLayoutEffect(() => {
    if (!dropped.current) return;
    dropped.current = false;
    drag.set(withTiming(0, tween(reduced ? 1 : SETTLE_MS)));
    lift.set(withTiming(0, tween(reduced ? 1 : SETTLE_MS)));
  });

  // the web sends a click when the pointer is let go over what it dragged: it is not a press on the ⋯ under it
  const lifted = useCallback(() => {
    haptic("select");
    handlers.onLift(id);
  }, [handlers, id]);
  const moved = useCallback((dy: number) => handlers.onDrag(id, dy), [handlers, id]);
  const let_go = useCallback(
    (dy: number, cancelled: boolean) => {
      dropped.current = true;
      handlers.onDrop(id, dy, cancelled);
      // a drop that changes nothing re-renders nobody else: this row settles itself
      tick((n) => n + 1);
    },
    [handlers, id],
  );

  const pan = usePanGesture({
    enabled: !locked,
    activeOffsetY: [-4, 4],
    maxPointers: 1,
    onBegin: (e) => {
      "worklet";
      start.set(e.absoluteY);
    },
    onActivate: () => {
      "worklet";
      lift.set(withTiming(1, tween(reduced ? 1 : 120)));
      scheduleOnRN(lifted);
    },
    onUpdate: (e) => {
      "worklet";
      // from the finger's own place on screen, not the gesture's translation (which Android counts from the first move after it activates)
      const dy = e.absoluteY - start.get();
      drag.set(dy);
      scheduleOnRN(moved, dy);
    },
    onDeactivate: (e) => {
      "worklet";
      scheduleOnRN(let_go, e.absoluteY - start.get(), e.canceled);
    },
  });

  const style = useAnimatedStyle(() => {
    const l = lift.get();
    return {
      zIndex: l > 0.01 ? 10 : 0,
      transform: [{ translateY: top.get() + drag.get() }, { scale: 1 + (reduced ? 0 : (LIFT_SCALE - 1) * l) }],
    };
  });
  // The raised look is a card under the row that fades in with the lift: only its opacity is animated, so a row that was let go can never keep a
  // shadow or fill the animated style failed to take off again (it did on Android, on rows that had been dragged).
  const raised = useAnimatedStyle(() => ({ opacity: lift.get() }));

  const keys = menuKeys(id, group, { index, count });
  // a phone's screen reader takes the row whole, with the menu's moves as its actions; on the web the ⋯ is what a keyboard reaches
  const native = Platform.OS !== "web";
  return (
    <Animated.View
      testID={`manage-row-${id}`}
      {...(native
        ? {
            accessible: true,
            accessibilityLabel: locked ? t`${label}, always first` : label,
            accessibilityActions: keys.map((name) => ({ name, label: actionLabel(name) })),
            onAccessibilityAction: (e: { nativeEvent: { actionName: string } }) => onPick(id, e.nativeEvent.actionName as MenuKey),
          }
        : null)}
      style={[styles.row, style, dim && styles.dim, { borderRadius: 14 }]}
    >
      <Animated.View
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { borderRadius: 14, backgroundColor: colors.bg.surfaceRaised, boxShadow: elevation.lift }, raised]}
      />
      <View style={[styles.inner, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator }]}>
        <PressableScale
          onPress={() => onOpen(id)}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={t`Open ${label}`}
          testID={`manage-open-${id}`}
          {...(native ? { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const } : null)}
          containerStyle={locked ? styles.openLocked : styles.openBox}
          style={styles.open}
        >
          <AppGlyph id={id} selected={false} size={24} />
          <View style={styles.label}>
            <Text variant="body" numberOfLines={1} style={{ color: colors.text.primary }}>
              {label}
            </Text>
          </View>
        </PressableScale>
        {locked ? (
          <>
            <Text variant="subheadline" numberOfLines={1} style={[styles.note, { color: colors.text.tertiary }]}>
              {t`Always first`}
            </Text>
            <View style={styles.lock}>
              <SymbolView name={sym("lock.fill", "lock")} size={15} tintColor={colors.text.tertiary} />
            </View>
          </>
        ) : (
          <>
            <View ref={more} collapsable={false}>
              <PressableScale
                onPress={() => more.current?.measureInWindow((x, yy, width, height) => onMenu(id, { x, y: yy, width, height }))}
                pressScale="pressSmall"
                accessibilityRole="button"
                accessibilityLabel={t`Options for ${label}`}
                testID={`manage-more-${id}`}
                {...(native ? { accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants" as const } : null)}
                style={styles.more}
              >
                <SymbolView name={sym("ellipsis", "more_horiz")} size={18} weight="semibold" tintColor={colors.text.secondary} />
              </PressableScale>
            </View>
            <GestureDetector gesture={pan}>
              <View
                testID={`manage-handle-${id}`}
                style={[styles.handle, Platform.OS === "web" ? ({ cursor: "grab", touchAction: "none" } as object) : null]}
                importantForAccessibility="no-hide-descendants"
                {...(Platform.OS === "web" ? ({ "aria-hidden": true } as object) : { accessibilityElementsHidden: true })}
              >
                <SymbolView name={sym("line.3.horizontal", "drag_handle")} size={18} weight="medium" tintColor={colors.text.tertiary} />
              </View>
            </GestureDetector>
          </>
        )}
      </View>
    </Animated.View>
  );
});

const styles = StyleSheet.create({
  row: { position: "absolute", top: 0, start: 0, end: 0, height: ROW_H },
  inner: { flex: 1, flexDirection: "row", alignItems: "center", gap: 14, paddingStart: 14, paddingEnd: 4 },
  openBox: { flex: 1, minWidth: 0 },
  // the name keeps its width; the "Always first" note takes what is left, right-aligned
  openLocked: { flexShrink: 0 },
  open: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 14 },
  label: { flexShrink: 1, minWidth: 0 },
  note: { flex: 1, textAlign: "right" },
  dim: { opacity: 0.45 },
  // not a touch target (it only marks the row), so narrower than the 44 of the buttons: the note beside it needs the room in a longer language
  lock: { width: 28, height: 44, alignItems: "center", justifyContent: "center" },
  more: { width: 44, height: 44, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  handle: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
});
