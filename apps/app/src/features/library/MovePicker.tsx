/**
 * Move: choose where things go (iCloud's drill-down, Drive's "Move to"): the folder you are looking at, its folders (a tap goes in), "New folder" and "Move here".
 * It opens on the folder the things are in now, and "Move here" moves into the folder it shows. A folder that is one of the things, or is under one, is shown and cannot be chosen.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DetailSheet, PressableScale, Text } from "@/ui";
import { Glyph } from "./DriveFolders";
import { NameSheet } from "./DriveSheets";
import { itemsWord, moveHere, pathWords, pickerOpens, pickerRows, pickerStart, whereNow } from "./drive-nav";
import type { OpAnswer } from "./drive-ops";
import type { DriveTree } from "./drive-tree";
import { lockWords } from "./locked/lock-rules";
import { useLocked } from "./locked/locked-store";
import type { LibraryItem } from "./types";

const rowLabel = (name: string, state: string) => t`${name}, ${state}`;

export function MovePicker({
  tree,
  items,
  ids,
  onMove,
  onMovedIn,
  make,
  onDismiss,
}: {
  tree: DriveTree;
  items: readonly LibraryItem[];
  ids: readonly string[];
  /** Resolves with the refusal's words, or nothing when it went. */
  onMove: (to: string | null) => Promise<string | undefined>;
  /** The items went into Locked. */
  onMovedIn?: () => void;
  /** Makes a folder in `parent`; the picker goes into it. */
  make: (name: string, parent: string | null) => Promise<OpAnswer>;
  onDismiss: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { world } = useLocked();
  const from = whereNow(tree, items, ids);
  const [at, setAt] = useState<string | null>(() => pickerStart(tree, from));
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [naming, setNaming] = useState(false);
  // a folder that is gone (deleted on another device while this is open) leaves the picker at the top
  const here = tree.node(at) ? at : null;
  const rows = pickerRows(tree, items, ids, here, from);
  const act = moveHere(tree, items, ids, here);
  const go = async () => {
    setBusy(true);
    const words = await onMove(here);
    setBusy(false);
    if (words) setNote(words);
    else onDismiss();
  };
  // Locked is a place things can go from the Drive's top: the move asks this device's check, then the items are sealed for Locked (spec 2.3.3, step 4)
  const toLocked = async () => {
    setBusy(true);
    const answer = await world.moveIn(ids, null);
    setBusy(false);
    if (answer.ok) {
      onMovedIn?.();
      onDismiss();
    } else setNote(answer.words);
  };
  const offerLocked = here === null && world.available() && world.isSetUp() && world.canWrite?.() !== false;
  return (
    <DetailSheet
      label={t`Move`}
      onDismiss={onDismiss}
      maxWidth={460}
      header={
        <View style={styles.head}>
          <Text variant="title.3" accessibilityRole="header">
            {plural(ids.length, { one: "Move # item", other: "Move # items" })}
          </Text>
          <View style={styles.path}>
            {here ? (
              <PressableScale
                onPress={() => setAt(tree.node(here)?.parent ?? null)}
                accessibilityRole="button"
                accessibilityLabel={t`Up one folder`}
                containerStyle={styles.up}
              >
                <Glyph ios="chevron.left" web="chevron_left" size={18} tint={colors.text.link} weight="semibold" />
              </PressableScale>
            ) : null}
            <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.flex}>
              {pathWords(tree, here)}
            </Text>
          </View>
        </View>
      }
      foot={
        <View style={styles.foot}>
          {note ? (
            <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite">
              {note}
            </Text>
          ) : null}
          <View style={styles.footRow}>
            <Button
              label={t`New folder`}
              variant="ghost"
              block={false}
              onPress={() => setNaming(true)}
              leading={<Glyph ios="plus" web="add" size={20} tint={colors.text.link} />}
            />
            <View style={styles.flex} />
            <Button label={act.label} variant="ink" block={false} disabled={!act.ok} loading={busy} onPress={go} />
          </View>
        </View>
      }
    >
      <View style={[styles.group, { backgroundColor: colors.bg.sheetWell }]}>
        {offerLocked ? (
          <PressableScale
            onPress={toLocked}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={t`Locked folder. Asks ${world.checkName()}, then moves ${itemsWord(ids.length)} in`}
            style={styles.row}
          >
            <View style={[styles.glyph, { backgroundColor: colors.bg.inverse }]}>
              <Glyph ios="lock" web="lock" size={20} tint={colors.text.inverse} weight="regular" />
            </View>
            <View style={styles.flex}>
              <Text variant="headline" numberOfLines={1}>
                {lockWords.name}
              </Text>
              <Text variant="footnote" color="secondary">
                {t`Asks ${world.checkName()}. Your Sylo can’t see inside.`}
              </Text>
            </View>
          </PressableScale>
        ) : null}
        {rows.map((r, i) => (
          <View key={r.folder.id} style={i > 0 || offerLocked ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.separator } : null}>
            <PressableScale
              onPress={() => (pickerOpens(r) ? setAt(r.folder.id) : setNote(r.blocked ? t`A folder can’t go inside itself` : null))}
              accessibilityRole="button"
              accessibilityLabel={rowLabel(r.folder.name, r.here ? t`where it is now` : r.blocked ? t`can’t go inside itself` : r.words)}
              accessibilityState={{ disabled: r.blocked }}
              style={[styles.row, (r.here || r.blocked) && { opacity: 0.45 }]}
            >
              <View style={[styles.glyph, { backgroundColor: colors.accent.subtle }]}>
                <Glyph ios="folder" web="folder" size={20} tint={colors.accent.text} weight="regular" />
              </View>
              <View style={styles.flex}>
                <Text variant="headline" numberOfLines={1}>
                  {r.folder.name}
                </Text>
                <Text variant="footnote" color="secondary">
                  {r.here ? t`Where it is now` : r.words}
                </Text>
              </View>
              {pickerOpens(r) ? <Glyph ios="chevron.right" web="chevron_right" size={13} tint={colors.text.tertiary} weight="semibold" /> : null}
            </PressableScale>
          </View>
        ))}
        {rows.length === 0 ? (
          <Text variant="footnote" color="tertiary" style={styles.none}>
            <Trans>No folders in here. Make one, or move it here.</Trans>
          </Text>
        ) : null}
      </View>
      {naming ? (
        <NameSheet
          title={t`New folder`}
          action={t`Create`}
          onSubmit={async (name) => {
            const answer = await make(name, here);
            // the picker goes into the new folder, where "Move here" is one tap
            if (answer.ok && answer.id) setAt(answer.id);
            return answer;
          }}
          onDismiss={() => setNaming(false)}
        />
      ) : null}
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  head: { gap: 4, paddingBottom: 6 },
  path: { flexDirection: "row", alignItems: "center", gap: 4 },
  // a 48 dp target that takes back its own height, so the header is no taller
  up: { minWidth: 48, minHeight: 48, alignItems: "center", justifyContent: "center", marginStart: -14, marginVertical: -12 },
  foot: { gap: 8, paddingTop: 8 },
  footRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  group: { borderRadius: radius.row, overflow: "hidden", borderCurve: "continuous" },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 60, paddingHorizontal: 12, paddingVertical: 8 },
  glyph: { width: 40, height: 40, borderRadius: 10, alignItems: "center", justifyContent: "center", borderCurve: "continuous" },
  none: { padding: 16 },
});
