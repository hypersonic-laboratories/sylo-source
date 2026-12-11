/**
 * The Drive's small controls: the one icon that flips between the grid and the list (the phone's, beside the search; the wide web has the segmented ViewToggle),
 * the phone's select bar (Done, how many, Move, Move to Trash or Delete forever for documents your Sylo wrote; Restore and Delete forever in Trash) over the tab
 * bar, and the Add menu the title's + opens.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { StyleSheet, View } from "react-native";
import { layout, nav, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { Glyph } from "./DriveFolders";
import type { DriveView } from "./drive-view";
import { type DeleteKind, deleteAct } from "./trash";

/** One icon button: it shows the view you would switch to, and says so ("Show as list" while the grid is showing). */
export function ViewIconToggle({ view, onView }: { view: DriveView; onView: (v: DriveView) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const toList = view === "grid";
  return (
    <PressableScale
      onPress={() => onView(toList ? "list" : "grid")}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={toList ? t`Show as list` : t`Show as grid`}
      style={[styles.toggle, { backgroundColor: colors.bg.sunken }]}
    >
      <Glyph ios={toList ? "list.bullet" : "square.grid.2x2"} web={toList ? "view_list" : "grid_view"} size={20} tint={colors.text.primary} />
    </PressableScale>
  );
}

/** What a selection can do on the phone: over the tab bar, Done ends it. */
export function SelectBar({
  n,
  bottom,
  onDone,
  onMove,
  onDelete,
  deletes = "trash",
  trash,
  readOnly,
}: {
  n: number;
  bottom: number;
  onDone: () => void;
  onMove: () => void;
  /** The delete, a plain tap: a Move to Trash, and a hold first for the documents your Sylo wrote. */
  onDelete: () => void;
  /** What `onDelete` does, for its words (`useDriveActions().deletes`). */
  deletes?: DeleteKind;
  /** In the Trash view the bar restores or deletes for good (the hold is the sheet's) instead of moving or trashing. */
  trash?: { onRestore: () => void; onForever: () => void };
  /** A browser's companion changes nothing: the bar offers Download where it can and says where changes are made. */
  readOnly?: { onDownload?: () => void };
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const none = n === 0;
  const del = deleteAct(deletes);
  const act = (ios: string, web: string, label: string, onPress: () => void, danger = false) => (
    <PressableScale
      onPress={onPress}
      disabled={none}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: none }}
      style={[styles.act, none && { opacity: 0.4 }]}
    >
      <Glyph ios={ios} web={web} size={22} tint={danger ? colors.status.dangerText : colors.text.primary} />
      <Text variant="caption" color="secondary">
        {label}
      </Text>
    </PressableScale>
  );
  return (
    <View
      style={[styles.bar, { bottom, backgroundColor: colors.bg.surface, boxShadow: `0 8px 30px rgba(17,18,23,.16), inset 0 0 0 1px ${colors.border.subtle}` }]}
    >
      <PressableScale onPress={onDone} accessibilityRole="button" accessibilityLabel={t`Done selecting`} style={styles.done}>
        <Text variant="subheadline.strong" style={{ color: colors.text.link }}>
          <Trans>Done</Trans>
        </Text>
      </PressableScale>
      <View style={styles.count}>
        <Text variant="subheadline.strong" accessibilityLiveRegion="polite">
          {`${n} selected`}
        </Text>
        {readOnly ? (
          <Text variant="caption" color="tertiary">
            <Trans>Move, rename and trash are on your phone or computer</Trans>
          </Text>
        ) : null}
      </View>
      {readOnly ? (
        readOnly.onDownload ? (
          act("arrow.down.circle", "download", t`Download`, readOnly.onDownload)
        ) : null
      ) : trash ? (
        <>
          {act("arrow.uturn.backward", "restore_from_trash", t`Restore`, trash.onRestore)}
          {act("trash", "delete_forever", t`Delete forever`, trash.onForever, true)}
        </>
      ) : (
        <>
          {act("folder", "folder", "Move", onMove)}
          {act(del.ios, del.web, del.label, onDelete, true)}
        </>
      )}
    </View>
  );
}

/** Where the bars sit above the shell's tab bar. */
export const aboveTabBar = (inset: number): number => inset + nav.bar + 20;

/** Android's smallest touch target; the design system's `layout.hit` is the iOS 44. */
const TARGET = Math.max(layout.hit, 48);

const styles = StyleSheet.create({
  toggle: { width: TARGET, height: TARGET, borderRadius: radius.row, alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  bar: {
    position: "absolute",
    start: 12,
    end: 12,
    maxWidth: 520,
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 22,
    borderCurve: "continuous",
  },
  done: { minHeight: TARGET, minWidth: TARGET, justifyContent: "center" },
  count: { flex: 1 },
  act: { alignItems: "center", justifyContent: "center", gap: 1, minWidth: TARGET, minHeight: TARGET },
});
