/**
 * A file's words, to read: what your Sylo read out of the file you sent, in the app's reader type, in the app's shared sheet (@/ui/DetailSheet: a bottom
 * sheet on a phone that drags down to close, a card on the desktop). The words are asked of your Sylo when it opens; while they come there are bones,
 * and where there are none to show (a file read as nothing, or one your Sylo no longer holds) it says so in plain words. A Markdown file is drawn as the
 * Documents reader draws one; any other file's words are shown as they are.
 */

import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { DocumentMarkdown } from "@/features/chat/cards/artifacts/DocumentMarkdown";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DetailSheet, Text } from "@/ui";
import { SkeletonText } from "@/ui/Skeleton";

import { fileCard, noTextWords } from "./model";
import { useBody } from "./use-body";

/** The card's width on a wide window: a page's worth of reading. */
const READER_W = 640;

export function FileReader({ file, onClose }: { file: AttachmentRef; onClose: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const body = useBody(file.id, "text");
  const card = fileCard(file);
  const isMarkdown = /\.(md|markdown)$/i.test(file.name);
  const missing = body?.status === "gone" || body?.status === "unavailable" || body?.status === "failed" ? body.status : undefined;
  return (
    <DetailSheet
      label={file.name}
      docks
      onDismiss={onClose}
      maxWidth={READER_W}
      header={
        <View style={styles.title}>
          <Text variant="headline" numberOfLines={1}>
            {card.name}
          </Text>
          <Text variant="footnote" color="secondary">
            {card.detail}
          </Text>
        </View>
      }
    >
      {body === undefined || body.status === "loading" ? (
        <SkeletonText lines={6} />
      ) : body.status === "text" ? (
        isMarkdown ? (
          <DocumentMarkdown source={body.text} veil={colors.bg.surfaceRaised} />
        ) : (
          <Text variant="body.long" selectable>
            {body.text}
          </Text>
        )
      ) : missing ? (
        <Text variant="body" color="secondary" align="center" style={styles.none}>
          {noTextWords(missing)}
        </Text>
      ) : null}
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  title: { gap: 1 },
  none: { paddingVertical: 48 },
});
