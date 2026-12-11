/**
 * PreviewPane (the wide web): what's selected, beside the grid, docked at the page's trailing edge at
 * full height, as Mepedia's side panel is (the same widths, the hairline on its leading edge, the
 * canvas under it: content, never glass).
 *
 *   one item         its viewer at the pane's width, its name and facts, Share · Download ·
 *                    Move · Rename, where it came from, its details (kind, size, where, added, from, a
 *                    picture's pixels and date taken, a PDF's pages); Move to Trash pinned at the foot
 *   several          their faces fanned, how many and how much, Move · Download them · Share them; Move
 *                    them all to Trash at the foot (a folder in the selection has ./DetailsView.tsx's pane)
 *
 * It is there only while something is picked (./pane.ts): with nothing picked the grid has the whole width.
 * A new selection swaps the pane at once: a file browser's preview keeps up with the arrow keys, so
 * nothing fades between items (a held arrow would leave it a step behind). Nothing animates when the
 * Library appears.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { haptic, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { MOD } from "@/nav/shortcuts";
import { Button, Text } from "@/ui";
import { Toast } from "@/ui/Toast";
import { FactRows } from "./DetailsView";
import { detailRows } from "./details";
import type { DriveTree } from "./drive-tree";
import { Face } from "./Face";
import { canSave, download, fileFor } from "./files";
import { ItemActions, ItemSource } from "./ItemParts";
import { type DeleteKind, deleteAct, deleteHint } from "./trash";
import type { LibraryItem } from "./types";
import { Viewer } from "./Viewer";
import { addedFacts, itemCount, kindsLine, size } from "./words";

const PAD = 24;

export type PreviewPaneProps = {
  width: number;
  items: readonly LibraryItem[];
  now: number;
  /** Move to Trash; absent where this session can't write (a browser's companion). */
  onDelete?: () => void;
  /** What `onDelete` does, for its words (`useDriveActions().deletes`); absent, a Move to Trash. */
  deletes?: DeleteKind;
  tree: DriveTree;
  /** Move what is shown (a file your Sylo keeps; not offered for what cannot move). */
  onMove?: () => void;
  onRename?: () => void;
  /** A `Where` row goes to that folder. */
  onGo: (folder: string | null) => void;
  /** The sample build: every sample can be moved and renamed. */
  sample?: boolean;
};

export function PreviewPane({ width, items, now, tree, onDelete, deletes = "trash", onMove, onRename, onGo, sample = false }: PreviewPaneProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [note, setNote] = useState<string | null>(null);
  const one = items.length === 1 ? items[0] : null;
  const inner = width - PAD * 2;
  const count = items.length;
  const firstTitle = items[0]?.title ?? "";
  return (
    <View
      style={[styles.pane, { width, borderStartColor: colors.separator, backgroundColor: colors.bg.canvas }]}
      role="region"
      aria-label={one ? one.title : itemCount(items.length)}
    >
      <ScrollView style={styles.fill} contentContainerStyle={styles.scroll}>
        {one ? (
          <View style={styles.body}>
            {/* keyed by the file: the next one opens fresh (not zoomed, its own picture and size), never the last one's state */}
            <Viewer key={one.id} item={one} width={inner} now={now} compact />
            <View style={styles.head}>
              {/* a polite live region: a screen reader hears which item the pane now shows */}
              <Text variant="title.3" accessibilityRole="header" aria-live="polite">
                {one.title}
              </Text>
              <Text variant="footnote" color="secondary" style={styles.tabular}>
                {addedFacts(one, now)}
              </Text>
            </View>
            <ItemActions item={one} onNote={setNote} compact style={styles.actions} />
            {sample || one.remote?.kind === "file" ? (
              <View style={styles.actions}>
                {onMove ? (
                  <Button label={t`Move`} variant="secondary" block={false} haptic="select" onPress={onMove} accessibilityHint={t`Choose another folder`} />
                ) : null}
                {onRename ? (
                  <Button label={t`Rename`} variant="secondary" block={false} haptic="select" onPress={onRename} accessibilityHint={t`Change its name (F2)`} />
                ) : null}
              </View>
            ) : null}
            <View style={styles.section}>
              <Text variant="headline" accessibilityRole="header" {...H2} style={styles.heading}>
                <Trans>Where it came from</Trans>
              </Text>
              <ItemSource item={one} now={now} compact />
            </View>
            <View style={styles.section}>
              <Text variant="headline" accessibilityRole="header" {...H2} style={styles.heading}>
                <Trans>Details</Trans>
              </Text>
              <FactRows rows={detailRows(one, tree, now)} onGo={onGo} />
            </View>
          </View>
        ) : items.length ? (
          <Many items={items} width={inner} now={now} onNote={setNote} onMove={sample || items.every((i) => i.remote?.kind === "file") ? onMove : undefined} />
        ) : null}
      </ScrollView>
      {items.length && onDelete ? (
        <View style={[styles.foot, { borderTopColor: colors.separator }]}>
          <Button
            label={deleteAct(deletes).label}
            variant="danger"
            haptic="select"
            onPress={onDelete}
            accessibilityHint={deleteHint(deletes, count, firstTitle)}
          />
        </View>
      ) : null}
      <Toast message={note} onDone={() => setNote(null)} bottom={items.length && onDelete ? 96 : 24} />
    </View>
  );
}

/** Several selected: their faces fanned, the count and the weight, and what you can do with all of them. */
function Many({
  items,
  width,
  now,
  onNote,
  onMove,
}: {
  items: readonly LibraryItem[];
  width: number;
  now: number;
  onNote: (s: string) => void;
  onMove?: () => void;
}) {
  useLanguageUpdates();
  const [busy, setBusy] = useState(false);
  const { scheme } = useTheme();
  const files = items.filter(canSave);
  const bytes = items.reduce((n, i) => n + (i.kind === "link" ? 0 : i.file.bytes), 0);
  const what = kindsLine(items);
  const total = size(bytes);
  const downloadCount = files.length;
  const face = Math.min(150, width * 0.46);
  const fan = items.slice(0, 4);
  const downloadAll = async () => {
    if (busy) return;
    setBusy(true);
    // one after another: a browser asks once before it saves several files from one page
    for (const i of files) {
      await download(i, scheme);
      await new Promise((r) => setTimeout(r, 250));
    }
    setBusy(false);
    haptic("success");
    onNote(plural(downloadCount, { one: "Downloaded # file", other: "Downloaded # files" }));
  };
  const shareAll = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const made = (await Promise.all(files.map((f) => fileFor(f, scheme)))).filter((f) => !!f);
      await navigator.share({ files: made.map((f) => new globalThis.File([f.bytes as BlobPart], f.name, { type: f.mime })) });
    } catch {
      // closed the sheet: nothing to say
    }
    setBusy(false);
  };
  const canShareAll =
    typeof navigator !== "undefined" &&
    typeof navigator.canShare === "function" &&
    files.length > 0 &&
    navigator.canShare({ files: [new globalThis.File([""], "x.pdf", { type: "application/pdf" })] });
  return (
    <View style={styles.body}>
      <View style={[styles.fan, { height: face + 24 }]} aria-hidden>
        {fan.map((item, i) => (
          <View
            key={item.id}
            style={[
              styles.fanCard,
              {
                width: face,
                start: (width - face) / 2 + (i - (fan.length - 1) / 2) * 22,
                top: 12 + Math.abs(i - (fan.length - 1) / 2) * 6,
                transform: [{ rotate: `${(i - (fan.length - 1) / 2) * 6}deg` }],
                zIndex: i,
              },
            ]}
          >
            <Face item={item} size={face} now={now} />
          </View>
        ))}
      </View>
      <View style={styles.head}>
        <Text variant="title.3" accessibilityRole="header" aria-live="polite">
          {itemCount(items.length)}
        </Text>
        <Text variant="footnote" color="secondary" style={styles.tabular}>
          {t`${what} · ${total} in all`}
        </Text>
      </View>
      <View style={styles.actions}>
        {onMove ? (
          <Button label={t`Move`} variant="secondary" block={false} haptic="select" onPress={onMove} accessibilityHint={t`Choose another folder`} />
        ) : null}
        {files.length ? (
          <Button
            label={t`Download ${downloadCount}`}
            variant="secondary"
            block={false}
            haptic={null}
            loading={busy}
            onPress={downloadAll}
            accessibilityHint={t`Saves each file to your computer`}
          />
        ) : null}
        {canShareAll ? (
          <Button
            label={t`Share`}
            variant="secondary"
            block={false}
            haptic={null}
            onPress={shareAll}
            accessibilityHint={t`Opens the share sheet with all of them`}
          />
        ) : null}
      </View>
      <Text variant="footnote" color="tertiary">
        <Trans>Shift or {MOD} and a click to add or take away. Escape to clear.</Trans>
      </Text>
    </View>
  );
}

/** A second-level heading (react-native-web renders it <h2>; native ignores the level). */
const H2 = { "aria-level": 2 } as object;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  pane: { alignSelf: "stretch", borderStartWidth: StyleSheet.hairlineWidth },
  scroll: { padding: PAD, paddingTop: PAD },
  body: { gap: 0 },
  head: { gap: 4, marginTop: 20 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 14, marginBottom: 4 },
  section: { marginTop: 28 },
  heading: { marginBottom: 10 },
  foot: { paddingHorizontal: PAD, paddingTop: 16, paddingBottom: 20, borderTopWidth: StyleSheet.hairlineWidth },
  fan: { position: "relative" },
  fanCard: { position: "absolute", borderRadius: radius.row, boxShadow: "0 6px 18px rgba(0,0,0,.18)" },
});
