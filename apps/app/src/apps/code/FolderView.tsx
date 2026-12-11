/**
 * A folder's listing, on the same page a file opens on (the right side panel on a wide window, a page sheet on a phone): the folder's name over its entries, folders
 * first as the Mac lists them, each with what it is and when it changed. A folder opens in place and the control beside the title goes one folder back; a file opens as
 * any file does. While the listing comes, or when it can't, the page is already open and says so (./preview.ts, ../../features/chat/attachments/preview/Pending).
 */
import { plural, t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { memo } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { sizeWords } from "@/features/chat/attachments/limits";
import { PreviewShell } from "@/features/chat/attachments/preview/FilePreview";
import { type Pending, PendingBody } from "@/features/chat/attachments/preview/Pending";
import { i18n } from "@/i18n";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import type { ListedEntry } from "./source";

/** The words under an entry's name: a file's size, then when it changed. */
export function entryDetail(entry: ListedEntry, now: number = Date.now()): string {
  const parts: string[] = [];
  if (entry.kind === "file" && entry.size !== undefined) parts.push(sizeWords(entry.size));
  if (entry.mtime !== undefined) {
    const at = entry.mtime * 1000;
    const otherYear = new Date(at).getFullYear() !== new Date(now).getFullYear();
    parts.push(i18n.date(at, otherYear ? { year: "numeric", month: "short", day: "numeric" } : { month: "short", day: "numeric" }));
  }
  return parts.join(" · ");
}

const KIND_WORD = {
  folder: () => t`Folder`,
  file: () => t`File`,
  link: () => t`Link`,
  guarded: () => t`Folder`,
} as const;

const ICON = {
  folder: { ios: "folder", android: "folder", web: "folder" },
  file: { ios: "doc", android: "description", web: "description" },
  link: { ios: "link", android: "link", web: "link" },
  guarded: { ios: "lock", android: "lock", web: "lock" },
} as const;

function Row({ entry, onOpen }: { entry: ListedEntry; onOpen: (entry: ListedEntry) => void }) {
  const { colors } = useTheme();
  const detail = entryDetail(entry);
  const word = KIND_WORD[entry.kind]();
  return (
    <PressableScale
      onPress={() => onOpen(entry)}
      accessibilityRole="button"
      accessibilityLabel={`${entry.name}, ${word}`}
      testID={`folder-entry-${entry.name}`}
      style={[styles.row, { borderBottomColor: colors.separator }]}
    >
      <SymbolView name={ICON[entry.kind]} size={22} tintColor={entry.kind === "folder" ? colors.accent.solid : colors.text.secondary} style={styles.icon} />
      <View style={styles.words}>
        <Text variant="body" numberOfLines={1}>
          {entry.name}
        </Text>
        {detail === "" ? null : (
          <Text variant="footnote" color="secondary" numberOfLines={1}>
            {detail}
          </Text>
        )}
      </View>
      {entry.kind === "file" ? null : (
        <SymbolView name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }} size={14} tintColor={colors.text.tertiary} />
      )}
    </PressableScale>
  );
}

export interface FolderPage {
  readonly name: string;
  readonly entries: readonly ListedEntry[];
  readonly more: number;
  readonly truncated: boolean;
}

/**
 * `pending`: the listing is not here yet or could not come. `canGoBack`: a folder was opened from another, which the control before the title returns to.
 * `onBack` is that control's, `onClose` the page's.
 */
export const FolderView = memo(function FolderView({
  name,
  page,
  pending,
  canGoBack,
  onOpen,
  onBack,
  onClose,
}: {
  name: string;
  page?: FolderPage;
  pending?: Pending;
  canGoBack: boolean;
  onOpen: (entry: ListedEntry) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const lead = canGoBack ? (
    <PressableScale onPress={onBack} accessibilityLabel={t`Back`} hitSlop={8} testID="folder-back" style={[styles.back, { backgroundColor: colors.bg.muted }]}>
      <SymbolView name={{ ios: "chevron.left", android: "arrow_back", web: "arrow_back" }} size={16} weight="semibold" tintColor={colors.text.primary} />
    </PressableScale>
  ) : undefined;
  const count = page === undefined ? undefined : page.entries.length + page.more;
  const detail = count === undefined ? undefined : count === 0 ? t`Empty` : plural(count, { one: "# item", other: "# items" });
  return (
    <PreviewShell title={page?.name ?? name} detail={detail} onClose={onClose} lead={lead}>
      {page === undefined ? (
        <PendingBody pending={pending ?? { phase: "loading" }} name={name} onClose={onClose} />
      ) : page.entries.length === 0 && page.more === 0 ? (
        <View style={styles.center} testID="folder-empty">
          <Text variant="body" color="secondary" align="center">
            {t`This folder is empty.`}
          </Text>
        </View>
      ) : (
        <ScrollView testID="folder-list">
          {page.entries.map((entry) => (
            <Row key={`${entry.kind}:${entry.name}`} entry={entry} onOpen={onOpen} />
          ))}
          {page.more > 0 ? (
            <View style={styles.note}>
              <Text variant="footnote" color="secondary" testID="folder-more">
                {plural(page.more, { one: "# more not shown", other: "# more not shown" })}
              </Text>
            </View>
          ) : null}
          {page.truncated ? (
            <View style={styles.note}>
              <Text variant="footnote" color="secondary">
                {t`This folder is very large. Only the first part of it was read.`}
              </Text>
            </View>
          ) : null}
        </ScrollView>
      )}
    </PreviewShell>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 20,
    paddingVertical: 12,
    minHeight: 56,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  icon: { width: 24, height: 24 },
  words: { flex: 1, gap: 1 },
  back: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  note: { paddingHorizontal: 20, paddingVertical: 16 },
});
