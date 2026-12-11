/**
 * An app's ⋯ menu in Manage apps: Edit, Move up or down, Move to tab bar or sidebar, Hide, and Uninstall for an installed app (nav/apps.ts `menuKeys` says which). A glass
 * card hangs from the ⋯ it was opened from, below it or, near the bottom, above it, and grows from that corner as the side chats' menu does; the
 * backdrop, Escape and a choice close it. The web's arrow keys move between its rows.
 *
 *   <AppMenu app={{ id: "feed", label: "Feed", group: "tabbar" }} from={frame} onPick={(key) => …} onClose={…} />
 */

import { t } from "@lingui/core/macro";
import type { SymbolViewProps } from "expo-symbols";
import { Modal, Platform, Pressable, StyleSheet, useWindowDimensions } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FloatScope, haptic, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { grow, shrink } from "@/features/chat/hold-motion";
import { menuKeys as arrowKeys, MenuRow, useFirstItemFocus } from "@/features/chat/MenuRow";
import { CARD_PAD, CARD_W, GAP, itemHeight, type RowFrame } from "@/features/sidechats/menu-place";
import { useLanguageUpdates } from "@/i18n/updates";
import { type AppId, type Group, type MenuKey, menuKeys } from "@/nav/apps";
import type { SurfaceWords } from "@/nav/surface";
import { Backdrop, Glass } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";

const WEB = Platform.OS === "web";
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const EDGE = 12;

const ITEMS: Record<MenuKey, { icon: SymbolViewProps["name"]; danger?: boolean }> = {
  edit: { icon: sym("pencil", "edit") },
  details: { icon: sym("info.circle", "info") },
  keys: { icon: sym("key", "key") },
  moveUp: { icon: sym("arrow.up", "arrow_upward") },
  moveDown: { icon: sym("arrow.down", "arrow_downward") },
  toTabbar: { icon: sym("dock.rectangle", "dock_to_bottom") },
  toSidebar: { icon: sym("sidebar.left", "left_panel_open") },
  toHidden: { icon: sym("eye.slash", "visibility_off") },
  uninstall: { icon: sym("trash", "delete"), danger: true },
};

/** The words of the rows that are the same everywhere; the two moves between places are the surface's. */
function rowWord(key: Exclude<MenuKey, "toTabbar" | "toSidebar">): string {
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
    case "toHidden":
      return t`Hide`;
    case "uninstall":
      return t`Uninstall`;
  }
}

/** A menu row's words: the moves between places are the surface's (a tab bar or a rail), the rest are the same everywhere. */
function labelOf(key: MenuKey, words: SurfaceWords): string {
  if (key === "toTabbar") return words.moveTo.tabbar;
  if (key === "toSidebar") return words.moveTo.sidebar;
  return rowWord(key);
}

export type MenuApp = { id: AppId; label: string; group: Group; index: number; count: number; keys?: boolean };

/** Floats over the page: on the Sylo sky it takes its own opaque ground (FloatScope), so the page never shows through it. */
export function AppMenu(props: Parameters<typeof AppMenuLayer>[0]) {
  return (
    <FloatScope>
      <AppMenuLayer {...props} />
    </FloatScope>
  );
}

function AppMenuLayer({
  app,
  words,
  from,
  onPick,
  onClose,
}: {
  app: MenuApp | null;
  /** The surface's words (nav/surface.ts): the two moves are said for a tab bar or for a rail. */
  words: SurfaceWords;
  from: RowFrame | null;
  onPick: (key: MenuKey, app: MenuApp) => void;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const { elevation } = useTheme();
  const reduced = useReducedMotion();
  const screen = useWindowDimensions();
  const fontScale = useFontScale();
  const insets = useSafeAreaInsets();
  const appName = app?.label ?? "";
  useFirstItemFocus(app ? t`Options for ${appName}` : null);
  if (!app || !from) return null;
  const shown = app;
  const keys = menuKeys(shown.id, shown.group, { index: shown.index, count: shown.count, ...(shown.keys === true ? { keys: true } : {}) });
  if (keys.length === 0) return null;
  const itemH = itemHeight(fontScale, typeScale.body.lineHeight);
  const h = keys.length * itemH + CARD_PAD * 2;
  // below the ⋯, or above it when the screen has no room below; its end lines up with the ⋯'s
  const below = from.y + from.height + GAP;
  const fits = below + h <= screen.height - insets.bottom - EDGE;
  const top = fits ? below : Math.max(insets.top + EDGE, from.y - GAP - h);
  const end = Math.max(EDGE, screen.width - (from.x + from.width));
  const label = t`Options for ${appName}`;
  const choose = (key: MenuKey) => {
    haptic("select");
    onClose();
    onPick(key, shown);
  };
  return (
    <Modal transparent visible animationType="none" onRequestClose={onClose} statusBarTranslucent {...(WEB ? ({ "aria-label": label } as object) : null)}>
      {WEB ? (
        <Backdrop color="transparent" onPress={onClose} />
      ) : (
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} importantForAccessibility="no" />
      )}
      <Animated.View
        entering={reduced ? undefined : grow()}
        exiting={reduced ? undefined : shrink()}
        accessibilityRole="menu"
        accessibilityLabel={label}
        onAccessibilityEscape={onClose}
        {...(WEB ? ({ onKeyDown: arrowKeys } as object) : null)}
        style={[styles.menu, { top, end, transformOrigin: fits ? "top right" : "bottom right", boxShadow: elevation.lift } as object]}
      >
        <Glass style={styles.card}>
          {keys.map((key) => (
            <MenuRow key={key} label={labelOf(key, words)} icon={ITEMS[key].icon} danger={ITEMS[key].danger} height={itemH} onPress={() => choose(key)} />
          ))}
        </Glass>
      </Animated.View>
      {!WEB ? (
        // VoiceOver and TalkBack reach Close last, as the system's menus end with Dismiss
        <Pressable accessibilityRole="button" accessibilityLabel={t`Close menu`} onPress={onClose} style={[styles.srClose, { bottom: insets.bottom + 12 }]} />
      ) : null}
    </Modal>
  );
}

const styles = StyleSheet.create({
  menu: { position: "absolute", width: CARD_W, borderRadius: radius.panel },
  card: { borderRadius: radius.panel, paddingVertical: CARD_PAD },
  srClose: { position: "absolute", left: 12, width: 1, height: 1 },
});
