/**
 * A file up close (/file/[id]): full screen on a dark stage, the way Google Drive shows one (./FilePreview.tsx), with its Details in a bottom sheet on a phone and
 * a panel beside it on a wide window (./FileDetails.tsx). Swipe, or the arrow keys, for the file beside it in its folder.
 *
 * - Share and Download make the file from the item (files.ts) and say how it went in a Toast here.
 *
 * Dev (headless): /drive/<id> · ?details=1 (Details open) · ?zoom=2 (a photo zoomed) ·
 * ?rm=1 · ?at=9:41 · /drive/<gone> (the missing state).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { router, useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, setA11yOverride, useTheme } from "@/design";
import { setDevClock } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, Text } from "@/ui";
import { Skeleton, SkeletonBlock, SkeletonText } from "@/ui/Skeleton";
import { FilePreview } from "./FilePreview";
import { useLibrary, useLibraryItem } from "./store";
import type { LibraryItem } from "./types";

export function ItemScreen() {
  const params = useLocalSearchParams<{ id: string; autoplay?: string; zoom?: string; y?: string; rm?: string; at?: string; details?: string }>();
  useState(() => setDevClock(params.at));
  const found = useLibraryItem(params.id);
  // a file that leaves from here (Move to Trash, Restore, Delete forever) stays drawn while the page slides away, never "gone" for a beat
  const last = useRef(found);
  const leaving = useRef(false);
  if (found) last.current = found;
  const item = found ?? (leaving.current ? last.current : undefined);
  // a link that opens before the list is read (the saved line, the web's first load) shows the page's bones, not "gone"
  const loading = useLibrary((s) => s.loading);
  // a long Drive comes in pages: a file on a later page is still on its way while the rest is read, never "deleted" for a beat
  const more = useLibrary((s) => s.documentsMore);
  const waiting = !item && (loading || more === "loading");
  const navigation = useNavigation();
  // Back to the Library, never out of the tab: pop to it when it's beneath; a link that arrived alone
  // (the web's first load of /drive/<id>) puts it in its place instead
  const back = () => (navigation.getState()?.index ? navigation.goBack() : router.replace("/drive"));

  useEffect(() => {
    if (__DEV__ && params.rm === "1") setA11yOverride({ reduceMotion: true });
  }, [params.rm]);

  useEffect(() => {
    if (waiting) void useLibrary.getState().refresh();
  }, [waiting]);

  if (!item) return waiting ? <ItemBones /> : <Gone onBack={back} />;
  const leave = (after: () => void) => {
    leaving.current = true;
    back();
    after();
  };
  const id = item.id;
  const library = useLibrary.getState;
  return (
    <ItemPage
      item={item}
      back={back}
      params={params}
      onTrash={() => leave(() => library().remove([id]))}
      onRestore={() => leave(() => library().restore([id]))}
      onForever={() => leave(() => library().deleteForever([id]))}
    />
  );
}

function ItemPage({
  item,
  back,
  params,
  onTrash,
  onRestore,
  onForever,
}: {
  item: LibraryItem;
  back: () => void;
  params: { autoplay?: string; zoom?: string; y?: string; details?: string };
  onTrash: () => void;
  onRestore: () => void;
  onForever: () => void;
}) {
  useLanguageUpdates();
  return (
    <FilePreview
      item={item}
      back={back}
      onTrash={onTrash}
      onRestore={onRestore}
      onForever={onForever}
      // the next file in place, on the same route: the viewer stays mounted (Details stays docked, the bars as they were) and native plays no modal
      // fade per step, which a replace (a new route each time) did
      openId={(id) => router.setParams({ id })}
      zoom={Number(params.zoom) || undefined}
      details={params.details === "1"}
    />
  );
}

/** The item's page while its list is on its way: bones where the picture and the words will be, in the page's own gutter. */
function ItemBones() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas, paddingTop: insets.top + 96, paddingHorizontal: layout.gutter.compact }]}>
      <Skeleton
        loading
        label={t`Opening`}
        bones={
          <View style={styles.bones}>
            <SkeletonBlock height={280} radius={12} />
            <SkeletonText variant="title.3" widths={["70%"]} />
            <SkeletonText variant="footnote" lines={2} widths={["50%", "35%"]} />
          </View>
        }
      >
        {null}
      </Skeleton>
    </View>
  );
}

/** An item that isn't here (deleted, or a link to one that never was): say so, and the way back. */
function Gone({ onBack }: { onBack: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[styles.fill, styles.gone, { backgroundColor: colors.bg.canvas, paddingTop: insets.top + 96 }]}>
      <Text variant="title.3" align="center" accessibilityRole="header">
        <Trans>This isn’t in your Drive anymore.</Trans>
      </Text>
      <Text variant="body" color="secondary" align="center" style={styles.goneBody}>
        <Trans>It may have been deleted. Everything that’s still there is one tap away.</Trans>
      </Text>
      <Button label={t`Back to Drive`} block={false} onPress={onBack} style={styles.goneButton} />
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  bones: { gap: 16 },
  gone: { alignItems: "center", paddingHorizontal: layout.gutter.compact },
  goneBody: { marginTop: 8, maxWidth: 340 },
  goneButton: { marginTop: 20 },
});
