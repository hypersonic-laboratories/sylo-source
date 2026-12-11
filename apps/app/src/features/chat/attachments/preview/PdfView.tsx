/**
 * A PDF on Android, in the app: the phone's own PdfRenderer (modules/sylo-files, no library in the APK) draws each page to a JPEG as it scrolls
 * near, so a long document costs the few pages on screen. Pinch zooms a page about your fingers (1× to 4×, double tap too) and a drag scrolls on
 * at 1×; a pill says which page you are on. iOS and a binary without the module cannot draw it: they say so, and the preview offers the file to
 * another app.
 */

import { t } from "@lingui/core/macro";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, FlatList, Image, PixelRatio, StyleSheet, View, type ViewToken } from "react-native";
import { radius, useTheme } from "@/design";
import { Zoomable } from "@/features/library/Zoomable";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { SyloFiles } from "../../../../../modules/sylo-files";
import { renderWidth } from "./pdf-math";

const GAP = 10;

const pageLabel = (name: string, page: number, pages: number) => t`${name}, page ${page} of ${pages}`;

export function PdfView({ uri, name, onFail }: { uri: string; name: string; onFail: (message: string) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [width, setWidth] = useState(0);
  const [doc, setDoc] = useState<{ handle: number; pages: number[][] } | null>(null);
  const [page, setPage] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const handle = useRef<number | null>(null);

  useEffect(() => {
    if (!SyloFiles) {
      onFail(t`This version of the app can’t show PDFs.`);
      return;
    }
    let alive = true;
    // the renderer opens a path on disk, and a file: address spells a space as %20 (the picker's copy of "Lease summary.pdf")
    SyloFiles.open(decodeURI(uri)).then(
      (opened) => {
        if (!alive) {
          SyloFiles?.close(opened.handle);
          return;
        }
        handle.current = opened.handle;
        setDoc(opened);
      },
      () => alive && onFail(t`This PDF couldn’t be opened. It may be damaged or protected.`),
    );
    return () => {
      alive = false;
      if (handle.current !== null) SyloFiles?.close(handle.current);
      handle.current = null;
    };
  }, [uri, onFail]);

  const onViewable = useCallback(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    const first = viewableItems.find((each) => each.isViewable)?.index;
    if (typeof first === "number") setPage(first);
  }, []);

  const pageW = Math.max(0, width - GAP * 2);
  return (
    <View style={styles.fill} onLayout={(e) => setWidth(e.nativeEvent.layout.width)}>
      {doc && pageW > 0 ? (
        <>
          <FlatList
            data={doc.pages}
            keyExtractor={(_, at) => String(at)}
            scrollEnabled={!zoomed}
            contentContainerStyle={{ padding: GAP, gap: GAP }}
            initialNumToRender={2}
            windowSize={5}
            maxToRenderPerBatch={2}
            removeClippedSubviews
            onViewableItemsChanged={onViewable}
            viewabilityConfig={{ itemVisiblePercentThreshold: 40 }}
            renderItem={({ item, index }) => (
              <PdfPage handle={doc.handle} index={index} size={item} width={pageW} label={pageLabel(name, index + 1, doc.pages.length)} onZoomed={setZoomed} />
            )}
          />
          <View style={[styles.pill, { backgroundColor: colors.bg.surfaceRaised }]} pointerEvents="none" accessibilityLiveRegion="polite">
            <Text variant="caption" style={styles.tabular}>{`${page + 1} of ${doc.pages.length}`}</Text>
          </View>
        </>
      ) : (
        <View style={styles.center}>
          <ActivityIndicator accessibilityLabel={t`Opening the PDF`} />
        </View>
      )}
    </View>
  );
}

function PdfPage({
  handle,
  index,
  size,
  width,
  label,
  onZoomed,
}: {
  handle: number;
  index: number;
  size: number[];
  width: number;
  label: string;
  onZoomed: (zoomed: boolean) => void;
}) {
  const [src, setSrc] = useState<string | null>(null);
  const height = Math.round((width * (size[1] ?? 1)) / (size[0] ?? 1));
  useEffect(() => {
    let alive = true;
    SyloFiles?.renderPage(handle, index, renderWidth(width, PixelRatio.get())).then(
      (made) => alive && setSrc(made),
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [handle, index, width]);
  return (
    <View style={[styles.page, { width, height }]}>
      {src ? (
        <Zoomable width={width} height={height} corner={4} label={label} onZoomed={onZoomed}>
          <Image source={{ uri: src }} style={{ width, height }} resizeMode="contain" accessibilityIgnoresInvertColors />
        </Zoomable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  page: { backgroundColor: "#fff", borderRadius: 4, overflow: "hidden", alignSelf: "center" },
  pill: { position: "absolute", bottom: 20, alignSelf: "center", paddingHorizontal: 14, paddingVertical: 6, borderRadius: radius.full },
  tabular: { fontVariant: ["tabular-nums"] },
});
