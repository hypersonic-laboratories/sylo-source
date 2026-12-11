/**
 * A session's menu, hung from the header's name pill: Rename, Model, Background tasks, Archive and Delete, each a symbol and its
 * word, on glass as the side chats' menu is (the same rows and the same hold motion). Archive and Delete are not offered while the session waits on the person
 * (./menuItems.ts). Rename asks for the new name in the side chats' dialog, in this same window; Delete asks once, in the same dialog, and says what stays on the computer.
 *
 *   <SessionMenu hang={{ top, end }} name="Fix the sync bug" needsYou={false} program="Claude Code" computer="Bison" onRename onArchive onUnarchive onDelete onClose />
 *
 * The header's name opens it through ./useSessionMenu.tsx, which knows where the pill stands.
 *
 * The menu and its rows speak their roles; Escape and the backdrop close it. From an Archive or Unarchive row's tap until the menu's window is gone this menu answers
 * Android's Back (./holdBack.ts): Back is consumed and the action still runs.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { Modal, Platform, Pressable, StyleSheet, TextInput } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { announce, FloatScope, haptic, ms, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { CLOSE_MS, grow, shrink } from "@/features/chat/hold-motion";
import { MenuRow, menuKeys, useFirstItemFocus } from "@/features/chat/MenuRow";
import { CARD_PAD, CARD_W, itemHeight } from "@/features/sidechats/menu-place";
import { Dialog } from "@/features/sidechats/ThreadMenu";
import { useLanguageUpdates } from "@/i18n/updates";
import { Backdrop, FINE_POINTER, Glass } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { useFontScale } from "@/ui/useFontScale";
import { CompactMenu } from "./CodeSidebarParts";
import { holdBack } from "./holdBack";
import { deleteWords, rowForKey, SESSION_MENU_LETTER, type SessionMenuKey, sessionMenuKeys } from "./menuItems";

const WEB = Platform.OS === "web";
/** A wide window with a pointer draws the compact menu every other menu there uses. */
const COMPACT = WEB && FINE_POINTER;
/**
 * Where the card hangs: its top, and its distance from the window's end, as a side chat's menu hangs from the header's ⋯ (features/sidechats/ThreadMenu.tsx `anchor`);
 * or, under a name at the start of a toolbar, its distance from the window's start (`start`), so it opens under the name and grows toward the page.
 */
export type Hang = { readonly top: number; readonly end: number; readonly start?: number };
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];

const items = (): Record<SessionMenuKey, { label: string; icon: SymbolViewProps["name"]; danger?: boolean }> => ({
  rename: { label: t`Rename`, icon: sym("pencil", "edit") },
  settings: { label: t`Model`, icon: sym("slider.horizontal.3", "tune") },
  tasks: { label: t`Background tasks`, icon: sym("clock.arrow.circlepath", "history") },
  move: { label: t`Move here`, icon: sym("arrow.down.right.and.arrow.up.left", "input") },
  archive: { label: t`Archive`, icon: sym("archivebox", "archive") },
  unarchive: { label: t`Unarchive`, icon: sym("tray.and.arrow.up", "unarchive") },
  delete: { label: t`Delete`, icon: sym("trash", "delete"), danger: true },
});

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function SessionMenu(props: Parameters<typeof SessionMenuLayer>[0]) {
  return (
    <FloatScope>
      <SessionMenuLayer {...props} />
    </FloatScope>
  );
}

function SessionMenuLayer({
  hang,
  name,
  needsYou,
  archived = false,
  program,
  computer,
  onSettings,
  onTasks,
  onMove,
  onRename,
  onArchive,
  onUnarchive,
  onDelete,
  onClose,
  onRenameHere,
}: {
  /** Under the ⋯: where the card hangs. Null: the menu is shut. */
  hang: Hang | null;
  name: string;
  needsYou: boolean;
  /** The session is put away: the menu offers Unarchive in place of Archive. */
  archived?: boolean;
  program: string;
  /** Where the session runs now, in words ("Terminal"): the Move here sheet says it keeps running there. */
  computer: string;
  /** The session's model and permissions, and its Background tasks: a row each where given. */
  onSettings?: () => void;
  onTasks?: () => void;
  /** Given for a session of the person's own that another program still runs: the row Move here, and the sheet that explains it before it runs. */
  onMove?: () => void;
  /** `onMove` makes a copy (a session no Sylo program can release), so the row and its sheet say Copy; without it the row is a move and opens the Move sheet at once. */
  /** The words the person typed to keep (a blank name goes back to the computer's own title: the caller decides). */
  onRename: (typed: string) => void;
  /** Rename opens the name's own field where it stands (a wide window's toolbar), in place of the dialog. */
  onRenameHere?: () => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  const insets = useSafeAreaInsets();
  const [dialog, setDialog] = useState<"rename" | "delete" | null>(null);
  const [closing, setClosing] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const after = useRef<ReturnType<typeof setTimeout> | null>(null);
  // the hand-off: what runs once this window is gone, and the hold that answers Back until it has run
  const next = useRef<(() => void) | null>(null);
  const hold = useRef<(() => void) | null>(null);
  const release = () => {
    hold.current?.();
    hold.current = null;
  };
  useEffect(
    () => () => {
      clearTimeout(leaving.current ?? undefined);
      clearTimeout(after.current ?? undefined);
      release();
    },
    [],
  );
  const menuLabel = t`Session options`;
  const menuFor = hang && !closing ? t`Options for ${name}` : null;
  useEffect(() => announce(menuFor, Platform.OS === "android" ? { shownIn: "live-region" } : {}), [menuFor]);
  useFirstItemFocus(menuFor && menuLabel);
  if (!hang) return null;

  // the card shrinks back into the ⋯ before the parent lets go; `then` runs once it is gone
  const leave = (then?: () => void) => {
    if (leaving.current) return;
    next.current = then ?? null;
    if (then) {
      release();
      hold.current = holdBack(() => undefined);
    }
    setClosing(true);
    leaving.current = setTimeout(() => {
      leaving.current = null;
      setClosing(false);
      setDialog(null);
      onClose();
      if (!next.current) return release();
      // a window presented while this one is still dismissing is dropped on iOS: what follows waits a beat more
      after.current = setTimeout(run, ms(CLOSE_MS));
    }, ms(CLOSE_MS));
  };
  // the hand-off's next step runs, then the hold lets go
  const run = () => {
    after.current = null;
    const then = next.current;
    next.current = null;
    try {
      then?.();
    } finally {
      release();
    }
  };
  const close = () => leave();
  // the window's Back: once a row was tapped the hand-off is under way and the Back is consumed (read from the timer, as `closing` has not always re-rendered yet), else it closes the menu
  const onWindowBack = () => (leaving.current ? undefined : close());
  const keys = sessionMenuKeys({ needsYou, archived, settings: onSettings !== undefined, tasks: onTasks !== undefined, move: onMove !== undefined });
  const itemH = itemHeight(fontScale, typeScale.body.lineHeight);
  const act: Record<SessionMenuKey, () => void> = {
    rename: onRenameHere ? () => leave(onRenameHere) : () => setDialog("rename"),
    settings: () => leave(onSettings),
    tasks: () => leave(onTasks),
    move: () => leave(onMove),
    archive: () => leave(onArchive),
    unarchive: () => leave(onUnarchive),
    delete: () => setDialog("delete"),
  };
  const words = deleteWords(program, computer);
  const menu = items();
  menu.move.label = t`Move here`;

  return (
    <Modal
      transparent
      visible
      animationType="none"
      onRequestClose={onWindowBack}
      statusBarTranslucent
      {...(WEB ? ({ "aria-label": menuLabel } as object) : null)}
    >
      {WEB ? (
        <Backdrop color="transparent" onPress={closing ? undefined : close} />
      ) : (
        <Pressable style={StyleSheet.absoluteFill} onPress={close} disabled={closing} accessible={false} importantForAccessibility="no" />
      )}
      {closing ? null : dialog === "rename" ? (
        <RenameDialog
          start={name}
          onCancel={close}
          onSave={(typed) => {
            onRename(typed);
            close();
          }}
        />
      ) : dialog === "delete" ? (
        <Dialog
          title={words.title}
          body={words.line}
          onEscape={close}
          actions={[
            { label: t`Cancel`, onPress: close },
            {
              label: t`Delete`,
              danger: true,
              onPress: () => {
                haptic("heavy");
                leave(onDelete);
              },
            },
          ]}
        />
      ) : (
        <Animated.View
          entering={reduced ? undefined : grow()}
          exiting={reduced ? undefined : shrink()}
          accessibilityRole="menu"
          accessibilityLabel={t`Options for ${name}`}
          onAccessibilityEscape={close}
          {...(WEB
            ? ({
                onKeyDown: (e: Parameters<typeof menuKeys>[0] & { metaKey: boolean; ctrlKey: boolean; altKey: boolean }) => {
                  // a row's letter picks it, as the row shows (Rename R, Archive A, Delete D)
                  const row = rowForKey(keys, e);
                  if (row !== undefined) {
                    e.preventDefault();
                    act[row]();
                    return;
                  }
                  menuKeys(e);
                },
              } as object)
            : null)}
          style={
            [
              styles.menu,
              hang.start !== undefined
                ? { top: hang.top, start: hang.start, transformOrigin: "top left", boxShadow: COMPACT ? undefined : elevation.lift }
                : { top: hang.top, end: hang.end, transformOrigin: "top right", boxShadow: COMPACT ? undefined : elevation.lift },
              COMPACT ? styles.compact : null,
            ] as object
          }
        >
          {COMPACT ? (
            // a wide window with a pointer: the compact menu every other menu there uses (./CodeSidebarParts.web.tsx)
            <CompactMenu
              label={t`Options for ${name}`}
              items={keys.map((key) => ({
                key,
                label: menu[key].label,
                icon: <SymbolView name={menu[key].icon} size={16} tintColor={menu[key].danger ? colors.status.dangerText : colors.text.secondary} />,
                ...(menu[key].danger ? { danger: true } : {}),
                ...(SESSION_MENU_LETTER[key] ? { letter: SESSION_MENU_LETTER[key] } : {}),
                ...(key === "archive" || key === "unarchive" ? { apart: true } : {}),
              }))}
              onPick={(item) => act[item.key as SessionMenuKey]()}
            />
          ) : (
            <Glass style={styles.card}>
              {keys.map((key) => (
                <MenuRow
                  key={key}
                  label={menu[key].label}
                  icon={menu[key].icon}
                  danger={menu[key].danger}
                  height={itemH}
                  shortcut={WEB && FINE_POINTER ? SESSION_MENU_LETTER[key] : undefined}
                  onPress={() => {
                    haptic("select");
                    act[key]();
                  }}
                />
              ))}
            </Glass>
          )}
        </Animated.View>
      )}
      {!WEB && dialog === null && !closing ? (
        // VoiceOver and TalkBack reach Close last, as the system's menus end with Dismiss
        <Pressable accessibilityRole="button" accessibilityLabel={t`Close menu`} onPress={close} style={[styles.srClose, { bottom: insets.bottom + 12 }]} />
      ) : null}
    </Modal>
  );
}

/** The new name, asked in the side chats' dialog: Return or Save keeps it, Cancel or Escape leaves it as it was. */
function RenameDialog({ start, onCancel, onSave }: { start: string; onCancel: () => void; onSave: (typed: string) => void }) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const [value, setValue] = useState(start);
  const input = useRef<TextInputInstance>(null);
  // why a beat: the field takes focus once the dialog is on screen (the keyboard rises with it, not before)
  useEffect(() => {
    const timer = setTimeout(() => input.current?.focus(), 80);
    return () => clearTimeout(timer);
  }, []);
  const ok = value.trim().length > 0;
  return (
    <Dialog
      title={t`Rename session`}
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
        accessibilityLabel={t`Session name`}
        placeholder={t`Session name`}
        placeholderTextColor={colors.text.tertiary}
        style={[styles.field, { color: colors.text.primary, backgroundColor: isDark ? colors.bg.muted : colors.bg.sunken }]}
      />
    </Dialog>
  );
}

const styles = StyleSheet.create({
  menu: { position: "absolute", width: CARD_W, borderRadius: radius.panel },
  compact: { width: "auto" },
  card: { borderRadius: radius.panel, paddingVertical: CARD_PAD },
  srClose: { position: "absolute", left: 12, width: 1, height: 1 },
  field: { height: 46, borderRadius: radius.row, paddingHorizontal: 14, fontSize: typeScale.input.fontSize },
});
