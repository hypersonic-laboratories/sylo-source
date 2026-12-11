/**
 * Details: what a thing is, where it is and where it came from, with the four things you do to it (Open, Move, Rename, Move to Trash, or Delete forever for a
 * document your Sylo wrote, which has no Trash yet). The same body is the phone's sheet
 * (long-press) and, for a folder or a mixed selection, the wide web's docked pane; a single file on the wide web keeps its viewer pane (./PreviewPane.tsx), which
 * lists the same facts. A `Where` row is a link to that folder.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { MOD } from "@/nav/shortcuts";
import { DetailSheet, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { Glyph } from "./DriveFolders";
import { type DetailRow, detailRows, folderRows } from "./details";
import { itemsWord } from "./drive-nav";
import type { DriveFolder, DriveTree } from "./drive-tree";
import { Face, faceCorner } from "./Face";
import { type DeleteKind, deleteAct } from "./trash";
import type { LibraryItem } from "./types";
import { size } from "./words";

export type DetailActions = {
  onOpen?: () => void;
  onMove?: () => void;
  onRename?: () => void;
  /** An audio file, while Music is added: it joins the person's songs. */
  onAddToMusic?: () => void;
  /** Absent where the session can't write (a browser's companion). */
  onDelete?: () => void;
  /** What `onDelete` does, for its words (`useDriveActions().deletes`); absent, a Move to Trash. */
  deletes?: DeleteKind;
};

/** The facts as a card of rows: the label, then the value; a row that goes somewhere is a link. */
export function FactRows({ rows, onGo }: { rows: readonly DetailRow[]; onGo: (folder: string | null) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const stacked = useFontScale() > 1.6;
  return (
    <View style={[styles.group, { backgroundColor: colors.bg.sheetWell }]}>
      {rows.map((row, i) => {
        const value = (
          <Text variant="subheadline" selectable={!row.goes} style={row.goes ? [styles.valueText, { color: colors.text.link }] : styles.value}>
            {row.value}
          </Text>
        );
        return (
          <View
            key={row.label}
            style={[
              styles.fact,
              row.goes && !stacked && styles.factLink,
              stacked && styles.factStacked,
              i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator } : null,
            ]}
          >
            <Text variant="subheadline" color="secondary" style={stacked ? null : styles.label}>
              {row.label}
            </Text>
            {row.goes ? (
              <PressableScale
                onPress={() => onGo(row.goes?.folder ?? null)}
                accessibilityRole="link"
                accessibilityLabel={t`${row.label}: ${row.value}`}
                accessibilityHint={t`Opens that folder`}
                containerStyle={styles.link}
                style={styles.valueLink}
              >
                {value}
              </PressableScale>
            ) : (
              value
            )}
          </View>
        );
      })}
    </View>
  );
}

function Act({ ios, web, label, onPress, danger }: { ios: string; web: string; label: string; onPress: () => void; danger?: boolean }) {
  const { colors } = useTheme();
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={styles.act}>
      <View style={[styles.disc, { backgroundColor: colors.bg.sheetWell }]}>
        <Glyph ios={ios} web={web} size={20} tint={danger ? colors.status.dangerText : colors.text.primary} />
      </View>
      <Text variant="caption" color="secondary">
        {label}
      </Text>
    </PressableScale>
  );
}

export function ActRow({ actions }: { actions: DetailActions }) {
  useLanguageUpdates();
  const del = deleteAct(actions.deletes ?? "trash");
  return (
    <View style={styles.acts}>
      {actions.onOpen ? <Act ios="arrow.up.forward.app" web="open_in_new" label={t`Open`} onPress={actions.onOpen} /> : null}
      {actions.onMove ? <Act ios="folder" web="drive_file_move" label={t`Move`} onPress={actions.onMove} /> : null}
      {actions.onRename ? <Act ios="pencil" web="edit" label={t`Rename`} onPress={actions.onRename} /> : null}
      {actions.onAddToMusic ? <Act ios="music.note" web="library_music" label={t`Add to Music`} onPress={actions.onAddToMusic} /> : null}
      {actions.onDelete ? <Act ios={del.ios} web={del.web} label={del.label} onPress={actions.onDelete} danger /> : null}
    </View>
  );
}

/** One file, link or other item: its face, its name, the four acts and its facts. */
export function DetailsBody({
  item,
  tree,
  now,
  actions,
  onGo,
  face = 120,
}: {
  item: LibraryItem;
  tree: DriveTree;
  now: number;
  actions: DetailActions;
  onGo: (folder: string | null) => void;
  face?: number;
}) {
  useLanguageUpdates();
  return (
    <View style={styles.body}>
      <View style={styles.head}>
        <Face item={item} size={face} now={now} />
        <Text variant="title.3" align="center" numberOfLines={3} accessibilityRole="header">
          {item.title}
        </Text>
      </View>
      <ActRow actions={actions} />
      <FactRows rows={detailRows(item, tree, now)} onGo={onGo} />
    </View>
  );
}

/** One folder: a folder's glyph, its name, the acts (Rename and Move) and what it holds. */
export function FolderDetails({
  folder,
  tree,
  items,
  now,
  actions,
  onGo,
}: {
  folder: DriveFolder;
  tree: DriveTree;
  items: readonly LibraryItem[];
  now: number;
  actions: DetailActions;
  onGo: (folder: string | null) => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const face = 120;
  return (
    <View style={styles.body}>
      <View style={styles.head}>
        <View style={[styles.folder, { width: face, height: face, borderRadius: faceCorner(face), backgroundColor: colors.accent.subtle }]}>
          <Glyph ios="folder" web="folder" size={Math.round(face * 0.4)} tint={colors.accent.text} weight="regular" />
        </View>
        <Text variant="title.3" align="center" numberOfLines={3} accessibilityRole="header">
          {folder.name}
        </Text>
      </View>
      <ActRow actions={actions} />
      <FactRows rows={folderRows(folder, tree, items, now)} onGo={onGo} />
    </View>
  );
}

const picked = (bytes: string) => t`${bytes} in the files you picked`;

/** Several selected on the wide web, with a folder among them: how many and how much, Move and Delete. */
export function SelectionDetails({ n, bytes, actions }: { n: number; bytes: number; actions: Pick<DetailActions, "onMove" | "onDelete" | "deletes"> }) {
  useLanguageUpdates();
  return (
    <View style={styles.body}>
      <View style={styles.head}>
        <Text variant="title.3" align="center" accessibilityRole="header" aria-live="polite">
          {itemsWord(n)}
        </Text>
        <Text variant="footnote" color="secondary">
          {bytes > 0 ? picked(size(bytes)) : t`Folders and what is in them`}
        </Text>
      </View>
      <ActRow actions={actions} />
      <Text variant="footnote" color="tertiary" align="center">
        <Trans>Shift or {MOD} and a click to add or take away. Escape to clear.</Trans>
      </Text>
    </View>
  );
}

/** The phone's sheet over the Drive (a long press). */
export function DetailsSheet({ onDismiss, children }: { onDismiss: () => void; children: ReactNode }) {
  useLanguageUpdates();
  return (
    <DetailSheet label={t`Details`} onDismiss={onDismiss} maxWidth={440}>
      {children}
    </DetailSheet>
  );
}

/** The wide web's docked pane for what is not a single file: a hairline on its leading edge, the canvas under it. */
export function DetailsPane({ width, children }: { width: number; children: ReactNode }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={[styles.pane, { width, borderStartColor: colors.separator, backgroundColor: colors.bg.canvas }]} role="region" aria-label={t`Details`}>
      <ScrollView contentContainerStyle={styles.paneScroll}>{children}</ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 16 },
  head: { alignItems: "center", gap: 10 },
  folder: { alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  acts: { flexDirection: "row", justifyContent: "center", gap: 18, flexWrap: "wrap" },
  act: { alignItems: "center", gap: 4, minWidth: 56 },
  disc: { width: 48, height: 48, borderRadius: 24, alignItems: "center", justifyContent: "center" },
  group: { borderRadius: radius.row, overflow: "hidden", borderCurve: "continuous" },
  fact: { flexDirection: "row", gap: 12, paddingHorizontal: 14, paddingVertical: 10 },
  // the row's own padding is taken back, so the link is a 48 dp target and the row is no taller than it must be
  link: { minHeight: 48, justifyContent: "center", marginVertical: -10 },
  // a link's 48 dp box is taller than the label: centre the two so the value sits on its label's line
  factLink: { alignItems: "center" },
  factStacked: { flexDirection: "column", gap: 2 },
  label: { width: 92 },
  value: { flex: 1, minWidth: 0, fontVariant: ["tabular-nums"] },
  // the face fills the 48 dp box, so its text is centred in it, on the label's line
  // inside the link's column face the text must not grow, or it sits at the top of the box
  valueText: { fontVariant: ["tabular-nums"] },
  valueLink: { flex: 1, minWidth: 0, justifyContent: "center" },
  pane: { alignSelf: "stretch", borderStartWidth: StyleSheet.hairlineWidth },
  paneScroll: { padding: 24 },
});
