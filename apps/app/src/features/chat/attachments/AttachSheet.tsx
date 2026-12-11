/**
 * "Add to this message": the newest photos across the top in a strip that scrolls sideways (its first tile is the camera), and Camera, Gallery and Files under them. On a touch device, whatever its width (a foldable open
 * is ~900 dp), it is the app's shared sheet (@/ui/DetailSheet `full`: edge to edge at the bottom, grabber, drag to dismiss, blurred page behind); only with a fine pointer (a mouse)
 * in a wide window does it open over the "+" as a small panel (an anchored popover, as a menu is). Tap photos to choose them (a numbered check) and then Add; the
 * first three icons each open their own chooser. The wide panel is as wide as the composer it opens from (up to a widest) and follows the window as it changes; the roll shows as many photos
 * as its width holds, and the three words always show whole: beside their icons, stacked under them or as a list, as the width and the text size allow. With no photo access the strip still shows, with a tile that asks (or opens Settings); with none to show, or in a page (which cannot read the library) there is no roll and
 * nothing said about it: the choices become a plain vertical list. It offers only the room left: with none, every attachment choice is off and says
 * why. It answers the first tap and leaves in 150 ms; Reduce Motion fades. Escape, the backdrop and (on a touch device) a swipe down
 * or the system's back close it.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Keyboard, Linking, Modal, Platform, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { duration, FloatScope, haptic, layout, radius, tween, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DetailSheet, FINE_POINTER, ModalBackdrop, PressableScale, SheetBottomInset, Text } from "@/ui";
import { useFontScale } from "../../../ui/useFontScale";
import { MAX_ATTACHMENTS } from "./limits";
import { PhotoRoll } from "./PhotoRoll";
import { type Anchor, type ChoiceFit, choiceFit, panelFrame } from "./panel";
import type { RecentPhoto } from "./pick-types";
import { chosenPhotos, rollItems, sheetLayout, tapsAccepted, tileSize, toggleChoice } from "./roll";
import { useRoll } from "./use-roll";

export type Choice = "camera" | "photos" | "files";
export type { Anchor };

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const WIDE = layout.breakpoints.medium;
const WEB = Platform.OS === "web";
/** The photos the roll lets be chosen at once. */
const MAX_CHOICE = MAX_ATTACHMENTS;

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function AttachSheet(props: Parameters<typeof AttachSheetLayer>[0]) {
  return (
    <FloatScope>
      <AttachSheetLayer {...props} />
    </FloatScope>
  );
}

function AttachSheetLayer({
  open,
  room,
  max = MAX_ATTACHMENTS,
  camera,
  anchor,
  onClose,
  onChoose,
  onRoll,
}: {
  open: boolean;
  room: number;
  /** The most one message holds where it is going (fewer than the chat's for words to a coding session). */
  max?: number;
  camera: boolean;
  anchor?: Anchor;
  onClose: () => void;
  onChoose: (choice: Choice) => void;
  /** The roll's photos the person chose, in the order chosen. */
  onRoll: (photos: RecentPhoto[]) => void;
}) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const { width, height } = useWindowDimensions();
  const fontScale = useFontScale();
  const [mounted, setMounted] = useState(open);
  const p = useSharedValue(0);
  // the small panel over the "+" only for a mouse in a wide window; a finger always gets the full-width sheet at the bottom, however wide the screen (a foldable open is ~900 dp)
  const wide = FINE_POINTER && width >= WIDE;
  const { access, photos, asks, allow } = useRoll(open);
  const [chosen, setChosen] = useState<string[]>([]);
  const [full, setFull] = useState(false);
  // the choice as of the last tap, read and written at once so taps in quick succession each see the one before
  const chosenNow = useRef<string[]>([]);
  const limit = Math.min(MAX_CHOICE, room);
  const limitNow = useRef(limit);
  limitNow.current = limit;

  // when the sheet last opened: its tiles take no tap for the first moment (a second tap on the "+" under it would land on one)
  const openedAt = useRef(0);
  const settled = () => tapsAccepted(openedAt.current, Date.now());
  const pick = (choice: Choice) => {
    if (settled()) onChoose(choice);
  };

  useEffect(() => {
    if (open) {
      // the full-width sheet is laid out against the window, not the room a keyboard leaves (`avoidKeyboard={false}`): a keyboard left up (iOS keeps it over a transparent
      // modal) would cover its Camera, Photos and Files, so it goes down as the sheet comes up. A mouse's panel is beside a keyboard that is physical.
      if (!wide) Keyboard.dismiss();
      openedAt.current = Date.now();
      setMounted(true);
      chosenNow.current = [];
      setChosen([]);
      setFull(false);
      p.set(withTiming(1, reduced ? tween(duration.quick) : tween(duration.fast, "drawer")));
    } else if (mounted) {
      p.set(
        withTiming(0, tween(duration.quick), (done) => {
          "worklet";
          if (done) scheduleOnRN(setMounted, false);
        }),
      );
    }
  }, [open]);

  const veil = useAnimatedStyle(() => ({ opacity: p.get() }));
  // the wide panel only (the phone's sheet is DetailSheet, which animates itself)
  const panel = useAnimatedStyle(() => ({ opacity: p.get(), transform: [{ translateY: reduced ? 0 : (1 - p.get()) * 8 }] }));

  if (!mounted) return null;
  const none = room <= 0;
  const sub = none ? t`A message holds up to ${max}. Remove one to add another.` : room < max ? t`Room for ${room} more` : undefined;
  // a message with no room left takes no more of anything: no roll to choose from, the choices dimmed in a list that says why
  const lay = none ? sheetLayout("unavailable", null) : sheetLayout(access, photos === null ? null : photos.length);
  const frame = panelFrame(width, anchor);
  const sheetW = wide ? frame.width : width;
  const side = tileSize(sheetW);
  const count = camera ? 3 : 2;
  const fit: ChoiceFit = lay.choices === "list" ? "list" : choiceFit(sheetW, count, fontScale);

  const toggle = (id: string) => {
    if (!settled()) return;
    const r = toggleChoice(chosenNow.current, id, limitNow.current);
    if (r.full) {
      haptic("warning");
      setFull(true);
      return;
    }
    haptic("select");
    setFull(false);
    chosenNow.current = r.next;
    setChosen(r.next);
  };
  const add = () => {
    const picked = chosenPhotos(chosenNow.current, photos ?? []);
    if (picked.length > 0) onRoll(picked);
  };
  const note = full ? plural(limit, { one: "Room for # photo in this message", other: "Room for # photos in this message" }) : sub;

  const head = (
    <View style={styles.head}>
      <View style={styles.title}>
        <Text variant="headline" accessibilityRole="header">
          <Trans>Add to this message</Trans>
        </Text>
        {note ? (
          <Text variant="footnote" color="secondary">
            {note}
          </Text>
        ) : null}
      </View>
      {chosen.length > 0 ? (
        <PressableScale
          onPress={add}
          accessibilityLabel={plural(chosen.length, { one: "Add # photo", other: "Add # photos" })}
          style={[styles.add, { backgroundColor: colors.bubble.meBg }]}
        >
          <Text variant="subheadline.strong" style={{ color: colors.bubble.meText }}>
            <Trans>Add {chosen.length}</Trans>
          </Text>
        </PressableScale>
      ) : null}
    </View>
  );
  const choices = (
    <>
      {(lay.roll === "photos" && photos !== null) || lay.roll === "allow" ? (
        <View style={styles.rollHold}>
          <PhotoRoll
            items={rollItems(camera, access, photos)}
            chosen={chosen}
            size={side}
            onToggle={toggle}
            onCamera={() => pick("camera")}
            onAllow={(how) => {
              if (!settled()) return;
              if (how === "ask") allow();
              else void Linking.openSettings().catch(() => undefined);
            }}
          />
        </View>
      ) : lay.roll === "checking" ? (
        <View style={[styles.rollHold, { height: side, backgroundColor: colors.bg.sheetWell, opacity: 0.5 }]} />
      ) : null}
      {fit !== "list" ? (
        <View style={styles.choices}>
          {camera ? <Choose icon={sym("camera", "photo_camera")} label={t`Camera`} disabled={none} onPress={() => pick("camera")} fit={fit} /> : null}
          <Choose icon={sym("photo.on.rectangle", "photo_library")} label={t`Gallery`} disabled={none} onPress={() => pick("photos")} fit={fit} />
          <Choose icon={sym("doc", "description")} label={t`Files`} disabled={none} onPress={() => pick("files")} fit={fit} />
        </View>
      ) : (
        <View>
          {camera ? <Choose icon={sym("camera", "photo_camera")} label={t`Camera`} disabled={none} onPress={() => pick("camera")} fit="list" /> : null}
          <Choose icon={sym("photo.on.rectangle", "photo_library")} label={t`Gallery`} disabled={none} onPress={() => pick("photos")} fit="list" />
          <Choose icon={sym("doc", "description")} label={t`Files`} disabled={none} onPress={() => pick("files")} fit="list" />
        </View>
      )}
    </>
  );

  // a touch device: the app's shared sheet, full width at the bottom (grabber, drag to dismiss, the blurred page behind); it fades out while `open` is false
  if (!wide) {
    return (
      <DetailSheet
        key={`sheet${asks}`}
        label={t`Add to this message`}
        leaving={!open}
        onDismiss={onClose}
        scroll={false}
        full
        avoidKeyboard={false}
        header={head}
      >
        <View>
          {choices}
          <SheetBottomInset min={12} extra={4} />
        </View>
      </DetailSheet>
    );
  }

  const bottom = anchor ? Math.max(12, height - anchor.y + 8) : 96;
  return (
    <Modal
      transparent
      animationType="none"
      statusBarTranslucent
      visible
      onRequestClose={onClose}
      {...(WEB ? ({ "aria-label": t`Add to this message` } as object) : null)}
    >
      <GestureHandlerRootView style={styles.fill}>
        <Animated.View key={`veil${asks}`} style={[StyleSheet.absoluteFill, veil]}>
          <ModalBackdrop onPress={onClose} />
        </Animated.View>
        <Animated.View
          key={`panel${asks}`}
          accessibilityViewIsModal
          accessibilityLabel={t`Add to this message`}
          style={[
            styles.panel,
            { position: "absolute", left: frame.left, bottom, width: frame.width, borderRadius: radius.card },
            {
              backgroundColor: colors.bg.sheet,
              boxShadow: elevation.lift,
              paddingBottom: 8,
              borderWidth: StyleSheet.hairlineWidth,
              borderColor: colors.border.strong,
            },
            panel,
          ]}
        >
          <View style={styles.headWide}>{head}</View>
          {choices}
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

/** One of the choices: its icon and its one word. Side by side under a roll (`inline`, or `stacked` with the icon over the word), else a row of a list. */
function Choose({
  icon,
  label,
  disabled,
  onPress,
  fit,
}: {
  icon: SymbolViewProps["name"];
  label: string;
  disabled: boolean;
  onPress: () => void;
  fit: ChoiceFit;
}): ReactNode {
  const { colors } = useTheme();
  const compact = fit !== "list";
  const stacked = fit === "stacked";
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      haptic="select"
      accessibilityLabel={label}
      containerStyle={compact ? styles.compactHit : styles.rowHit}
      style={[
        compact ? (stacked ? styles.stacked : styles.compact) : styles.row,
        { opacity: disabled ? 0.4 : 1 },
        compact ? { backgroundColor: colors.bg.sheetWell } : null,
      ]}
    >
      {compact ? (
        <SymbolView name={icon} size={20} weight="medium" tintColor={colors.text.secondary} />
      ) : (
        <View style={[styles.tile, { backgroundColor: colors.bg.sheetWell }]}>
          <SymbolView name={icon} size={20} weight="medium" tintColor={colors.text.primary} />
        </View>
      )}
      <Text
        variant={compact ? "subheadline" : "body"}
        numberOfLines={1}
        adjustsFontSizeToFit={compact}
        minimumFontScale={0.8}
        style={compact ? styles.compactLabel : undefined}
      >
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  panel: { paddingTop: 8, borderCurve: "continuous", overflow: "hidden" },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  headWide: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 12 },
  title: { flex: 1, gap: 2 },
  add: { paddingHorizontal: 16, height: 34, borderRadius: 17, alignItems: "center", justifyContent: "center" },
  rollHold: { marginBottom: 10 },
  choices: { flexDirection: "row", gap: 8, paddingHorizontal: 16 },
  compactHit: { flex: 1, minWidth: 0 },
  compact: {
    height: 46,
    borderRadius: radius.row,
    borderCurve: "continuous",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 8,
  },
  stacked: {
    minHeight: 64,
    borderRadius: radius.row,
    borderCurve: "continuous",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  compactLabel: { flexShrink: 1, fontWeight: "500" },
  rowHit: { alignSelf: "stretch", paddingHorizontal: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 56, paddingHorizontal: 12, borderRadius: radius.row, borderCurve: "continuous" },
  tile: { width: 40, height: 40, borderRadius: 12, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
});
