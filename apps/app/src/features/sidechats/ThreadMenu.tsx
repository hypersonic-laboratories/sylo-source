/**
 * A side chat's menu: Search (the chat header's only), Rename, Pin, Archive and Delete, each a symbol and its word. Rename asks for the new
 * name in a small dialog; Delete asks once ("This can't be undone"). Archive and Delete on the chat you're in
 * take you back to the main chat.
 *
 *   <ThreadMenu thread={t} row={frame} onClose={…} />            // a sidebar row, held: it lifts in place
 *   <ThreadMenu thread={t} anchor={{ top, end }} onClose={…} />  // a ⋯ button (the chat header, the web)
 *
 * Held in the sidebar, the screen dims, the row is lit above it as a pill where it was, and the menu grows
 * from the row's edge, below it or, near the bottom, above it: quickly, with no bounce (features/chat/
 * hold-motion.ts). Closing, it shrinks back into that edge and the dim lifts. The menu is glass, as the
 * system's are. The menu, its rows and the dialogs speak their roles; Escape and the backdrop close them.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { FadeIn, FadeOut, ReduceMotion, useAnimatedStyle, withTiming, ZoomIn } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { announce, ease, FloatScope, haptic, ms, navMaterial, radius, scale, typeScale, useReducedMotion, useTheme } from "@/design";
import { CLOSE_MS, DIM, DIM_MS, grow, OPEN_MS, shrink } from "@/features/chat/hold-motion";
import { isLive } from "@/features/chat/live-chat";
import { MenuRow, menuKeys, useFirstItemFocus } from "@/features/chat/MenuRow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { Backdrop, Glass, PressableScale, Text } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { titleWords } from "../../fx/plain-title";
import { useFontScale } from "../../ui/useFontScale";
import { useSeenShift } from "./dialog-room";
import { renamedTo } from "./kept";
import { actMenuKeys, startedLine, type ThreadMenuKey, threadMenuKeys } from "./menu-items";
import { CARD_PAD, CARD_W, cardPlace, itemHeight, type RowFrame } from "./menu-place";
import { type SideChat, useSideChats } from "./store";
import { titleShown } from "./title";

const WEB = Platform.OS === "web";
const optionsFor = (title: string) => t`Options for ${title}`;
const menuLabel = () => t`Side chat options`;
const sessionLabel = () => t`Session options`;
/** Fades out as the menu closes: the dim, the lifted row, a dialog and its scrim (never glass). */
const fadeOut = () => FadeOut.duration(ms(CLOSE_MS)).easing(ease.out);
/** A dialog rising from a little smaller as it fades in, in place: dialogs stay centred. */
const rise = () =>
  ZoomIn.duration(ms(OPEN_MS))
    .easing(ease.out)
    .withInitialValues({ transform: [{ scale: scale.enterModal }] });
type Item = { key: string; label: string; icon: SymbolViewProps["name"]; danger?: boolean; onPress: () => void };
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

/** What the menu needs of what it is for: a side chat, or another list's row (Remote's session) given with `acts`. */
export type MenuSubject = Pick<SideChat, "id" | "title" | "createdAt" | "pinned" | "archived" | "unread">;

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function ThreadMenu(props: Parameters<typeof ThreadMenuLayer>[0]) {
  return (
    <FloatScope>
      <ThreadMenuLayer {...props} />
    </FloatScope>
  );
}

function ThreadMenuLayer({
  thread,
  row,
  anchor,
  undimmed,
  onSearch,
  acts,
  onClose,
}: {
  thread: MenuSubject | null;
  /** A held sidebar row: it lifts in place and the menu grows from it. */
  row?: RowFrame | null;
  /** A ⋯ button's corner, or a row held on the web: the menu hangs from it (when there's no row); `above`, it grows up from its bottom. */
  anchor?: { top: number; end: number; above?: boolean };
  /** The web's chats panel, over its own scrim: the one column of the window not dimmed already, so a dialog dims only it. */
  undimmed?: Column;
  /** The chat header's ⋯ only: a Search row first, which closes the menu and opens the same search the main chat's magnifier does. */
  onSearch?: () => void;
  /**
   * A row of another list, held as a side chat's is (Remote's session): the menu offers only what these do, Archive or, in the archive, Unarchive, and the side
   * chat store is not touched.
   */
  acts?: { archive?: () => void; unarchive?: () => void; pin?: () => void };
  onClose: () => void;
}) {
  useLanguageUpdates();
  const { colors, elevation, isDark } = useTheme();
  const reduced = useReducedMotion();
  const screen = useWindowDimensions();
  const fontScale = useFontScale();
  const insets = useSafeAreaInsets();
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const [closing, setClosing] = useState(false);
  // the chat as it was: Delete takes it out of the store before the menu has finished closing
  const [last, setLast] = useState(thread);
  if (thread && thread !== last) setLast(thread);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => clearTimeout(leaving.current ?? undefined), []);
  // VoiceOver hears which chat the menu is for (TalkBack: the live region below)
  const menuFor = thread && !closing ? optionsFor(titleWords(titleShown(thread.title))) : null;
  useEffect(() => announce(menuFor, Platform.OS === "android" ? { shownIn: "live-region" } : {}), [menuFor]);
  useFirstItemFocus(menuFor && (acts ? sessionLabel() : menuLabel()));
  const store = useSideChats.getState;
  const shown = thread ?? (closing ? last : null);
  // a sticker's celebration never covers the menu or its dialogs. Only while it shows: the sidebar keeps this mounted with no chat held
  useHoldCelebrations("menu", shown !== null);
  if (!shown) return null;
  // the menu, the lifted row and the dim (or a dialog) leave together; the parent lets go of the chat once they have
  // `then` runs once the menu is gone (Search opens only then, so the search takes focus after the menu's modal has let go of it)
  const leave = (then?: () => void) => {
    if (leaving.current) return;
    setClosing(true);
    leaving.current = setTimeout(() => {
      leaving.current = null;
      setClosing(false);
      setDialog(null);
      onClose();
      then?.();
    }, ms(CLOSE_MS));
  };
  const close = () => leave();
  const all: Record<ThreadMenuKey, Item> = {
    search: { key: "search", label: t`Search`, icon: sym("magnifyingglass", "search"), onPress: () => leave(onSearch) },
    rename: { key: "rename", label: t`Rename`, icon: sym("pencil", "edit"), onPress: () => setDialog("rename") },
    pin: {
      key: "pin",
      label: shown.pinned ? t`Unpin` : t`Pin`,
      icon: shown.pinned ? sym("pin.slash", "keep_off") : sym("pin", "keep"),
      onPress: () => (acts ? acts.pin?.() : store().togglePin(shown.id), close()),
    },
    unarchive: {
      key: "unarchive",
      label: t`Unarchive`,
      icon: sym("tray.and.arrow.up", "unarchive"),
      onPress: () => (acts ? acts.unarchive?.() : store().unarchive(shown.id), close()),
    },
    archive: {
      key: "archive",
      label: t`Archive`,
      icon: sym("archivebox", "archive"),
      onPress: () => (acts ? acts.archive?.() : store().archive(shown.id), close()),
    },
    delete: { key: "delete", label: t`Delete`, icon: sym("trash", "delete"), danger: true, onPress: () => setDialog("delete") },
  };
  const items = (acts ? actMenuKeys({ archived: shown.archived, acts }) : threadMenuKeys({ archived: shown.archived, search: !!onSearch })).map((k) => all[k]);
  // rows grow with the text: the card is placed for the height they'll have
  const itemH = itemHeight(fontScale, typeScale.body.lineHeight);
  const began = startedLine(shown.createdAt);
  const place = row ? cardPlace(row, items.length + (began === null ? 0 : 1), screen, insets, itemH) : null;

  return (
    <Modal
      transparent
      visible
      animationType="none"
      onRequestClose={close}
      statusBarTranslucent
      {...(WEB ? ({ "aria-label": acts ? sessionLabel() : menuLabel() } as object) : null)}
    >
      {row && !closing ? (
        // held: the screen dims, and the row is lit above it where it was
        <Animated.View
          entering={FadeIn.duration(ms(DIM_MS))}
          exiting={fadeOut()}
          style={[StyleSheet.absoluteFill, { backgroundColor: isDark ? DIM.dark : DIM.light }]}
          pointerEvents="none"
        />
      ) : null}
      {/* no control on the web, so focus starts on the menu; VoiceOver's Close menu is the last element instead */}
      {WEB ? (
        <Backdrop color="transparent" onPress={closing ? undefined : close} />
      ) : (
        <Pressable style={StyleSheet.absoluteFill} onPress={close} disabled={closing} accessible={false} importantForAccessibility="no" />
      )}
      {row && dialog === null && !closing ? (
        <LiftedRow row={row} title={titleWords(titleShown(shown.title))} pinned={shown.pinned} unread={shown.unread} />
      ) : null}
      {closing ? null : dialog === null ? (
        <Animated.View
          entering={reduced ? undefined : grow()}
          exiting={reduced ? undefined : shrink()}
          accessibilityRole="menu"
          accessibilityLabel={optionsFor(titleWords(titleShown(shown.title)))}
          onAccessibilityEscape={close}
          {...(WEB ? ({ onKeyDown: menuKeys } as object) : null)}
          style={[
            styles.menu,
            place
              ? { top: place.top, start: place.left, transformOrigin: place.above ? "bottom left" : "top left" }
              : { top: anchor?.top ?? 0, end: anchor?.end ?? 16, transformOrigin: anchor?.above ? "bottom right" : "top right" },
            { boxShadow: elevation.lift } as object,
          ]}
        >
          <Glass style={styles.card}>
            {/* when it began: read-only, the menu's first line (not a row; the keys and the screen reader pass over it) */}
            {began === null ? null : (
              <View style={[styles.began, { height: itemH }]} accessible accessibilityRole="text">
                <Text variant="footnote" numberOfLines={1} style={{ color: colors.text.tertiary }}>
                  {began}
                </Text>
              </View>
            )}
            {items.map((it) => (
              <MenuRow
                key={it.key}
                label={it.label}
                icon={it.icon}
                danger={it.danger}
                height={itemH}
                onPress={() => {
                  haptic("select");
                  it.onPress();
                }}
              />
            ))}
          </Glass>
        </Animated.View>
      ) : dialog === "rename" ? (
        <RenameDialog
          title={titleWords(titleShown(shown.title))}
          scrim={!row}
          undimmed={undimmed}
          onCancel={close}
          onSave={(title) => {
            const name = renamedTo(titleWords(titleShown(shown.title)), title);
            if (name !== null) store().rename(shown.id, name);
            close();
          }}
        />
      ) : (
        <Dialog
          title={t`Delete this side chat?`}
          body={
            isLive()
              ? t`“${{ title: titleWords(titleShown(shown.title)) }}” and everything in it will be erased from your Sylo, on every device. Anything your Sylo is doing there stops; facts it kept stay. This can't be undone.`
              : t`“${{ title: titleWords(titleShown(shown.title)) }}” and everything in it will be gone. This can't be undone.`
          }
          scrim={!row}
          undimmed={undimmed}
          onEscape={close}
          actions={[
            { label: t`Cancel`, onPress: close },
            {
              label: t`Delete`,
              danger: true,
              onPress: () => {
                haptic("heavy");
                store().remove(shown.id);
                close();
              },
            },
          ]}
        />
      )}
      {Platform.OS === "android" && dialog === null && !closing ? (
        <Text style={styles.offscreen} accessibilityLiveRegion="polite">
          {optionsFor(titleWords(titleShown(shown.title)))}
        </Text>
      ) : null}
      {!WEB && dialog === null && !closing ? (
        // VoiceOver and TalkBack reach Close last, as the system's menus end with Dismiss
        <Pressable accessibilityRole="button" accessibilityLabel={t`Close menu`} onPress={close} style={[styles.srClose, { bottom: insets.bottom + 12 }]} />
      ) : null}
    </Modal>
  );
}

/** The held row rising from its pressed size (PressableScale's pressLarge) to its own, with the menu. */
function liftIn() {
  const time = ms(OPEN_MS); // read on the JS thread, where the dev's slow-motion scale lives
  return () => {
    "worklet";
    return {
      initialValues: { transform: [{ scale: scale.pressLarge }] },
      animations: { transform: [{ scale: withTiming(1, { duration: time, easing: ease.out, reduceMotion: ReduceMotion.Never }) }] },
    };
  };
}

/** The held row, lit above the dim where it was: the row itself (its name, pin and dot) in a raised pill, at its own size. */
function LiftedRow({ row, title, pinned, unread }: { row: RowFrame; title: string; pinned: boolean; unread: boolean }) {
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  return (
    <Animated.View
      // a worklet, which the web doesn't run: only the phone's sidebar lifts a held row
      entering={reduced || WEB ? undefined : liftIn()}
      exiting={fadeOut()}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.lifted,
        { top: row.y, left: row.x, width: row.width, height: row.height, backgroundColor: colors.bg.surfaceRaised, boxShadow: elevation.pill },
      ]}
    >
      <Text variant="body" numberOfLines={1} style={[styles.liftedTitle, { color: colors.text.primary }]}>
        {title}
      </Text>
      {pinned ? <SymbolView name={sym("pin.fill", "keep")} size={13} tintColor={colors.text.tertiary} /> : null}
      {unread ? <View style={[styles.dot, { backgroundColor: colors.accent.solid }]} /> : null}
    </Animated.View>
  );
}

/** A column of the window, from its start edge: where it begins and how wide it is. */
type Column = { start: number; width: number };
type Action = { label: string; danger?: boolean; primary?: boolean; disabled?: boolean; onPress: () => void };

/**
 * A small centred dialog: a title, a line, an optional field, and its buttons side by side. It rises a little as it fades in, sits in
 * the room above the keyboard, and fades as it goes. `scrim` false: it opens over the held row's dim, which stays the only one; `undimmed`:
 * the rest of the window is dimmed already (the web's chats panel), so its scrim covers only that column, and one dim covers the window.
 */
export function Dialog({
  title,
  body,
  children,
  actions,
  scrim = true,
  undimmed,
  onEscape,
}: {
  title: string;
  body?: string;
  children?: React.ReactNode;
  actions: Action[];
  scrim?: boolean;
  undimmed?: Column;
  /** VoiceOver's escape gesture: what Cancel does. */
  onEscape: () => void;
}) {
  const { colors, elevation, isDark } = useTheme();
  const reduced = useReducedMotion();
  // height runs 0 → −keyboard: half of it re-centres the card in the room above the keyboard
  const { height: kb } = useReanimatedKeyboardAnimation();
  const lift = useAnimatedStyle(() => ({ transform: [{ translateY: kb.get() / 2 }] }));
  // the web has no keyboard events, so the card follows the part of the page the browser's keyboard leaves seen (./dialog-room)
  const seenShift = useSeenShift();
  // inside the raised card a sunken fill matches it in dark, so wells take the next step up there
  const well = isDark ? colors.bg.muted : colors.bg.sunken;
  // white reads on red in dark only on the deeper red
  const red = isDark ? navMaterial.badge[1] : colors.status.dangerSolid;
  // the web: focus left with the menu this replaces, so an alert puts it on its first choice (Cancel) once it shows; a field takes it itself
  const first = useRef<ComponentRef<typeof Pressable>>(null);
  const field = children != null;
  useEffect(() => {
    if (!WEB || field) return;
    const t = setTimeout(() => first.current?.focus(), 80);
    return () => clearTimeout(t);
  }, [field]);
  return (
    <Animated.View pointerEvents="box-none" style={styles.center} exiting={fadeOut()}>
      {scrim ? (
        <Animated.View
          entering={FadeIn.duration(ms(DIM_MS)).easing(ease.out)}
          style={[undimmed ? [styles.column, undimmed] : StyleSheet.absoluteFill, { backgroundColor: colors.bg.scrim }]}
          pointerEvents="none"
        />
      ) : null}
      <Animated.View pointerEvents="box-none" style={[styles.raise, WEB ? { transform: [{ translateY: seenShift }] } : lift]}>
        {/* the web runs only the built-in layout animations: the fade and the rise are two views */}
        <Animated.View
          entering={FadeIn.duration(ms(OPEN_MS)).easing(ease.out)}
          // `role`, not `accessibilityRole`: Android refuses "alertdialog" there and shows a red error screen
          role="alertdialog"
          aria-modal
          onAccessibilityEscape={onEscape}
          style={styles.dialogBox}
        >
          <Animated.View
            entering={reduced ? undefined : rise()}
            style={[
              styles.dialog,
              { backgroundColor: colors.bg.sheet, boxShadow: elevation.lift, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border.strong },
            ]}
          >
            <Text variant="headline" accessibilityRole="header" style={{ color: colors.text.primary }}>
              {title}
            </Text>
            {body ? (
              <Text variant="subheadline" style={{ color: colors.text.secondary }}>
                {body}
              </Text>
            ) : null}
            {children}
            <View style={styles.actions}>
              {actions.map((a, i) => {
                // an action is ink, and one that's unavailable is muted, never faded
                const fill = a.danger ? red : a.primary ? (a.disabled ? colors.bg.muted : colors.bg.inverse) : well;
                const ink = a.danger ? navMaterial.badgeText : a.primary ? (a.disabled ? colors.text.disabled : colors.text.inverse) : colors.text.primary;
                return (
                  <PressableScale
                    key={a.label}
                    ref={i === 0 ? first : undefined}
                    onPress={a.onPress}
                    disabled={a.disabled}
                    accessibilityRole="button"
                    accessibilityLabel={a.label}
                    containerStyle={styles.fill}
                    style={[styles.action, { backgroundColor: fill }]}
                  >
                    <Text variant="subheadline.strong" style={{ color: ink }}>
                      {a.label}
                    </Text>
                  </PressableScale>
                );
              })}
            </View>
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </Animated.View>
  );
}

function RenameDialog({
  title,
  scrim,
  undimmed,
  onCancel,
  onSave,
}: {
  title: string;
  scrim: boolean;
  undimmed?: Column;
  onCancel: () => void;
  onSave: (title: string) => void;
}) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const [value, setValue] = useState(title);
  const input = useRef<TextInputInstance>(null);
  // why a beat: the field takes focus once the dialog is on screen (the keyboard rises with it, not before)
  useEffect(() => {
    const t = setTimeout(() => input.current?.focus(), 80);
    return () => clearTimeout(t);
  }, []);
  const ok = value.trim().length > 0;
  return (
    <Dialog
      title={t`Rename side chat`}
      scrim={scrim}
      undimmed={undimmed}
      onEscape={onCancel}
      actions={[
        { label: t`Cancel`, onPress: onCancel },
        { label: t`Save`, primary: true, disabled: !ok, onPress: () => ok && onSave(value) },
      ]}
    >
      <TextInput
        ref={input}
        value={value}
        onChangeText={setValue}
        onSubmitEditing={() => ok && onSave(value)}
        selectTextOnFocus
        returnKeyType="done"
        maxLength={80}
        accessibilityLabel={t`Name`}
        placeholder={t`Name`}
        placeholderTextColor={colors.text.tertiary}
        style={[styles.field, { color: colors.text.primary, backgroundColor: isDark ? colors.bg.muted : colors.bg.sunken }]}
      />
    </Dialog>
  );
}

const styles = StyleSheet.create({
  // what moves: the glass inside it keeps still, as glass is never faded or scaled by itself
  menu: { position: "absolute", width: CARD_W, borderRadius: radius.panel },
  card: { borderRadius: radius.panel, paddingVertical: CARD_PAD },
  began: { paddingHorizontal: 16, justifyContent: "center" },
  // the row's own layout (parts.tsx styles.row), so its name doesn't shift as it lifts
  lifted: {
    position: "absolute",
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 12,
    borderRadius: radius.full,
    borderCurve: "continuous",
  },
  liftedTitle: { flex: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  offscreen: { position: "absolute", width: 1, height: 1, opacity: 0 },
  srClose: { position: "absolute", left: 12, width: 1, height: 1 },
  center: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0, alignItems: "center", justifyContent: "center", padding: 24 },
  column: { position: "absolute", top: 0, bottom: 0 },
  raise: { width: "100%", alignItems: "center" },
  dialogBox: { width: "100%", maxWidth: 340 },
  dialog: { borderRadius: radius.card, padding: 20, gap: 12, borderCurve: "continuous" },
  actions: { flexDirection: "row", gap: 10, marginTop: 6 },
  fill: { flex: 1 },
  action: { height: 44, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  field: { height: 46, borderRadius: radius.row, paddingHorizontal: 14, fontSize: typeScale.input.fontSize },
});
