/**
 * How much a page matters, on the page's head: the Relevance meter's bar, the step it is in as a word, whose word it is, and three steps
 * to tap where the person can change it (./ImportanceBar). Drawn only where your Sylo keeps the page and says how much it matters.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import { radius, space, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import type { PageEntry, PagesArticles } from "../pages/source";
import { ImportanceBar } from "./ImportanceBar";

const never = () => () => undefined;
const nothing = () => 0;

export function PageImportance({ page, articles, name }: { page: PageEntry; articles: PagesArticles | undefined; name: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  useSyncExternalStore(articles?.subscribe ?? never, articles?.version ?? nothing, articles?.version ?? nothing);
  const doing = articles?.doing(page.id);
  // what became of the last change is said once, then let go
  useEffect(() => {
    if (doing?.kind === "done") articles?.settle(page.id);
  }, [doing?.kind, articles, page.id]);
  if (page.importance === undefined || articles === undefined) return null;
  const failed = doing?.kind === "failed" ? failedWords(doing.why) : undefined;
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.sunken }]}>
      <ImportanceBar
        title={t`How much this page matters`}
        subject="page"
        importance={page.importance}
        by={page.importanceBy}
        name={name}
        track={colors.bg.canvas}
        busy={doing?.kind === "saving"}
        onSet={(importance) => articles.setImportance(page.id, importance)}
      />
      {failed ? (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" aria-live="polite" style={styles.failed}>
          {failed}
        </Text>
      ) : null}
    </View>
  );
}

/** Why a change didn't happen, in a few words. */
export function failedWords(why: string): string {
  switch (why) {
    case "offline":
      return t`You’re offline. Nothing changed.`;
    case "locked":
      return t`Sealed just now. Nothing changed.`;
    case "busy":
      return t`Busy just now. Nothing changed. Try again in a moment.`;
    case "changed":
    case "reread":
      return t`This page changed meanwhile. Nothing changed. Try again.`;
    case "gone":
      return t`This page is gone.`;
    default:
      return t`That didn’t go through. Nothing changed.`;
  }
}

const styles = StyleSheet.create({
  // 20 above, as the sections under it are 20 below
  card: { marginTop: space[20], padding: space[16], borderRadius: radius.row, borderCurve: "continuous" },
  failed: { marginTop: space[12] },
});
