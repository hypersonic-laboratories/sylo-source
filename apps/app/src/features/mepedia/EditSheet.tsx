/**
 * Edit (an article's button): how a person changes what Sylo wrote, through Chat first.
 *
 *   Edit Ana’s page
 *   ✎  Change a detail            opens Chat with "On Ana’s page: change " for you to finish
 *   ＋  Add something             opens Chat with "On Ana’s page: add "
 *   🗑  Forget this page          only where the screen has a Forget of its own
 *
 * A picture is changed on the picture itself, in the page's box, not here. Nothing is sent from here: the words land in the composer
 * (things/handoff), and the person reads them and presses send. Sylo's write in the person's own live turn already counts as theirs and
 * pins what it changes.
 */

import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { openInChat } from "@/features/things/handoff";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, SheetCard, Text } from "@/ui";
import { Dialog } from "./Dialog";
import { editChoices, whose } from "./pages/edit-chat";

/** What "Fix the words myself" puts in the message box; the article is the reference over it. Never sent. */
export const editArticleDraft = () => `${t`Edit this article:`} `;

type Row = { icon: SymbolViewProps["name"]; label: string; caption?: string; onPress: () => void; danger?: boolean };

export function EditSheet({
  page,
  onClose,
  onForget,
}: {
  page: { id: string; name: string };
  onClose: () => void;
  /** Forget this page, where the screen has its own. */
  onForget?: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const pageWhose = whose(page);
  const toChat = (draft: string, about?: Parameters<typeof openInChat>[1]) => () => {
    onClose();
    openInChat(draft, about);
  };
  const rows: Row[] = [
    ...editChoices(page).map((choice) => ({ icon: ICONS[choice.key], label: choice.label, caption: choice.caption, onPress: toChat(choice.draft) })),
    ...(onForget
      ? [
          {
            icon: { ios: "trash", android: "delete", web: "delete" } as SymbolViewProps["name"],
            label: t`Forget this page`,
            onPress: () => {
              onClose();
              onForget();
            },
            danger: true,
          },
        ]
      : []),
  ];
  const changes = rows.filter((row) => !row.danger);
  const forget = rows.find((row) => row.danger);
  return (
    <Dialog title={t`Edit ${pageWhose}`} onClose={onClose}>
      <SheetCard rows>
        {changes.map((row) => (
          <PressableScale
            key={row.label}
            onPress={row.onPress}
            haptic="select"
            pressScale="pressLarge"
            accessibilityRole="button"
            accessibilityLabel={row.label}
            {...(row.caption ? { accessibilityHint: row.caption } : {})}
            style={styles.row}
          >
            <SymbolView name={row.icon} size={18} weight="medium" tintColor={colors.text.secondary} />
            <View style={styles.words}>
              <Text variant="body">{row.label}</Text>
              {row.caption ? (
                <Text variant="footnote" color="secondary">
                  {row.caption}
                </Text>
              ) : null}
            </View>
            <SymbolView name={CHEVRON} size={13} weight="semibold" tintColor={colors.text.tertiary} />
          </PressableScale>
        ))}
      </SheetCard>
      {forget ? (
        <Button
          label={forget.label}
          variant="danger"
          onPress={forget.onPress}
          haptic="select"
          leading={<SymbolView name={forget.icon} size={18} weight="medium" tintColor={colors.status.dangerText} />}
        />
      ) : null}
    </Dialog>
  );
}

const ICONS = {
  change: { ios: "pencil", android: "edit", web: "edit" },
  add: { ios: "plus", android: "add", web: "add" },
} as const satisfies Record<"change" | "add", SymbolViewProps["name"]>;

const CHEVRON = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" } as SymbolViewProps["name"];

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 56, paddingVertical: 10, paddingHorizontal: 14 },
  words: { flex: 1, minWidth: 0 },
});
