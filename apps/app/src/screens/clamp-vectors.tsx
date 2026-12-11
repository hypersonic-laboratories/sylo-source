/**
 * /clamp-vectors, dev builds only: every vector of ui/clamp-vectors.json drawn by the native clamp view (modules/sylo-clamp) in a box `cols` columns wide (a monospace
 * face, so a column is one letter), so a rig can read the drawn text of each back (a uiautomator dump on Android: `text` is what is drawn, `content-desc` the vector's
 * name) and hold it to `expect`. The box's width is measured, not assumed: the screen shows the width of "0" and of "…" it measured, and a vector is exact only where they
 * are equal.
 */
import * as Application from "expo-application";
import { Redirect } from "expo-router";
import { useState } from "react";
import { type LayoutChangeEvent, PixelRatio, Platform, Text as RNText, ScrollView, StyleSheet, View } from "react-native";
import { DEV_APPLICATION_ID } from "@/core/dev-build/native-build-gate";
import vectors from "@/ui/clamp-vectors.json";
import { SyloClampText } from "../../modules/sylo-clamp";

/**
 * `hug`: the box is the text's own measured box less a pixel (what a chip or a centred title is). `side`: where the text is drawn (read from the pixels, and held to React
 * Native's own text in a box of the same size, the `twin:` row); `align` is its textAlign, `rtl` makes the paragraph run right to left.
 */
type Vector = {
  name: string;
  text: string;
  cols: number;
  limit: number;
  exact: boolean;
  expect: string;
  hug?: boolean;
  align?: string;
  rtl?: boolean;
  side?: string;
};

const FAMILY = Platform.OS === "ios" ? "ui-monospace" : "monospace";
const MONO = { fontFamily: FAMILY, fontSize: 16, lineHeight: 22, color: "#111111" } as const;
const LINE = 22;

export default function ClampVectorsScreen() {
  const [adv, setAdv] = useState<{ zero?: number; dots?: number }>({});
  // dev builds only: a development bundle, or the side-by-side Sylo Dev build (its release bundle has no __DEV__)
  if ((!__DEV__ && Application.applicationId !== DEV_APPLICATION_ID) || SyloClampText === null) return <Redirect href="/" />;
  const zero = adv.zero;
  const dots = adv.dots;
  const ready = zero !== undefined && dots !== undefined;
  const same = ready && Math.abs(zero - dots) < 0.05;
  return (
    <ScrollView style={styles.page} contentContainerStyle={styles.content}>
      <RNText accessibilityLabel="calibration" style={[MONO, styles.row]}>
        {ready ? `adv ${zero.toFixed(2)} ell ${dots.toFixed(2)} ${same ? "mono" : "mixed"}` : "measuring"}
      </RNText>
      <Probes />
      <View style={styles.probes}>
        <RNText
          allowFontScaling={false}
          style={[MONO, styles.probe]}
          onLayout={(e: LayoutChangeEvent) => {
            const w = e.nativeEvent.layout.width / 20;
            setAdv((a) => ({ ...a, zero: w }));
          }}
        >
          {"0".repeat(20)}
        </RNText>
        <RNText
          allowFontScaling={false}
          style={[MONO, styles.probe]}
          onLayout={(e: LayoutChangeEvent) => {
            const w = e.nativeEvent.layout.width / 20;
            setAdv((a) => ({ ...a, dots: w }));
          }}
        >
          {"…".repeat(20)}
        </RNText>
      </View>
      {ready ? (vectors as Vector[]).map((v) => <Row key={v.name} v={v} zero={zero} />) : null}
    </ScrollView>
  );
}

/** One vector: its native box and, for a position vector, React Native's own text in a box of the same size above it. */
function Row({ v, zero }: { v: Vector; zero: number }) {
  // a hug box is the width the platform measured for the text (rounded up to a pixel), less one pixel: the view is laid out that much narrower than its line
  const [measured, setMeasured] = useState<number | undefined>();
  const px = 1 / PixelRatio.get();
  const width = v.hug ? (measured === undefined ? undefined : measured - px) : (v.cols + 0.4) * zero;
  const type = { fontFamily: FAMILY, fontSize: 16, lineHeight: LINE, color: "#111111" } as const;
  return (
    <View>
      {v.hug ? (
        <RNText allowFontScaling={false} style={[type, styles.measure]} onLayout={(e: LayoutChangeEvent) => setMeasured(e.nativeEvent.layout.width)}>
          {v.text}
        </RNText>
      ) : null}
      {v.side && width !== undefined ? (
        <View accessibilityLabel={`twin:${v.name}`} style={[styles.box, { width, height: LINE, direction: v.rtl ? "rtl" : "ltr" }]}>
          <RNText allowFontScaling={false} style={[type, v.align ? { textAlign: v.align as "right" | "center" } : null]} numberOfLines={v.limit}>
            {v.text}
          </RNText>
        </View>
      ) : null}
      {width === undefined ? null : (
        <View style={[styles.box, { width, height: v.limit * LINE }]}>
          {SyloClampText === null ? null : (
            <SyloClampText
              style={styles.fill}
              label={`vector:${v.name}`}
              text={v.text}
              limit={v.limit}
              fontFamily={FAMILY}
              fontSize={16}
              lineHeight={LINE}
              color={0xff111111}
              allowFontScaling={false}
              textBreakStrategy="simple"
              textAlign={v.align}
              paragraphRtl={v.side ? (v.rtl ?? false) : undefined}
            />
          )}
        </View>
      )}
    </View>
  );
}

/**
 * What a screen reader is given by the text that hides under the native view. A rig dumps the tree with `uiautomator dump --compressed` (only what an accessibility service
 * is shown, as TalkBack is) and finds each by its text: the sizing text at one part in a hundred (what ClampedText draws it at) must be there, once, and the same text
 * at alpha 0 must not be (a view at alpha 0 is not visible to the user, so a screen reader leaves it out).
 */
function Probes() {
  return (
    <View style={styles.probes2}>
      <RNText accessibilityLabel="probe:alpha-one-percent" style={[MONO, styles.row, { opacity: 0.01 }]}>
        probe sized at one percent
      </RNText>
      <RNText accessibilityLabel="probe:alpha-zero" style={[MONO, styles.row, { opacity: 0 }]}>
        probe sized at zero
      </RNText>
    </View>
  );
}

const styles = StyleSheet.create({
  measure: { position: "absolute", opacity: 0, alignSelf: "flex-start" },
  probes2: { gap: 6 },
  page: { flex: 1, backgroundColor: "#FFFFFF" },
  content: { paddingTop: 60, paddingHorizontal: 12, paddingBottom: 80, gap: 6 },
  row: { fontSize: 12 },
  probes: { alignItems: "flex-start", height: 0, overflow: "hidden" },
  probe: { alignSelf: "flex-start" },
  box: { backgroundColor: "#EEF2FF" },
  fill: { flex: 1 },
});
