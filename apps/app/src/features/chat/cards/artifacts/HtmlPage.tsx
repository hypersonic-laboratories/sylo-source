/**
 * HtmlPage: a document whose format is a web page, drawn as the page (the reader's body, and the Library's viewer). It fills the space it is given
 * and scrolls inside itself; its frame is outside content (ui/WebPageFrame.tsx).
 *
 *   <HtmlPage html={source} title="Trip planner" onShare={…} />
 *
 * - Too large to hand to a frame (about 1.4 MB): it says so plainly and offers Share, which gives the file.
 * - A build without the native view shows the page's source as code, with a line saying why. Never a blank.
 * - Where a page's scripts don't run yet (the desktop app), a line above it says so. `scripts={false}` draws it with none (the Library's folded pane and every thumbnail: a preview); a page your Sylo wrote, opened on its own screen, runs its scripts in the frame's opaque-origin sandbox; a file from outside (a download, an attachment) never does.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import { tooLarge } from "@/ui/pageDocument";
import { pageFrameAvailable, pageScriptsRun, WebPageFrame } from "@/ui/WebPageFrame";
import { CodeView } from "./CodeView";

export function HtmlPage({ html, title, onShare, scripts = true }: { html: string; title: string; onShare?: () => void; scripts?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  if (tooLarge(html)) {
    return (
      <View style={styles.state}>
        <Text variant="title.2" accessibilityRole="header">
          <Trans>This page is too large to show here</Trans>
        </Text>
        <Text variant="body" color="secondary">
          <Trans>You can still share it or save it as a file and open it somewhere else.</Trans>
        </Text>
        {onShare ? <Button variant="secondary" label={t`Share`} onPress={onShare} /> : null}
      </View>
    );
  }
  if (!pageFrameAvailable) {
    return (
      <ScrollView style={styles.fill} contentContainerStyle={styles.source}>
        <Text variant="footnote" color="secondary">
          <Trans>This version of Sylo can’t show web pages yet. Here is the page’s source.</Trans>
        </Text>
        <CodeView code={html} language="html" label={t`HTML`} corner={12} open={open} onToggle={() => setOpen((o) => !o)} />
      </ScrollView>
    );
  }
  const frame = <WebPageFrame html={html} title={title} scripts={scripts} style={[styles.fill, { borderColor: colors.border.subtle }]} />;
  // a page asked to run no script (a stored file, a preview) says nothing: it is drawn as it is
  if (pageScriptsRun || !scripts) return frame;
  return (
    <View style={styles.fill}>
      <Text variant="footnote" color="secondary" style={styles.note}>
        <Trans>The desktop app shows this page without its scripts for now. Open it on your phone or on the web to use it.</Trans>
      </Text>
      {frame}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  state: { gap: 14, padding: 20, paddingTop: 24 },
  source: { padding: 16, gap: 12 },
  note: { paddingHorizontal: 16, paddingVertical: 8 },
});
