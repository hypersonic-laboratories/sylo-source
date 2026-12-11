/**
 * Adding a background on a computer: what "+" on Appearance opens there, in place of going straight to the file chooser. It
 * used to go straight to the file picker, with no word on the size it takes or the size that looks best, and no way to drag a picture in.
 *
 *   Add a background
 *   ┌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ┐
 *   ╎            (photo)                ╎   drop a picture anywhere on the sheet, or paste one; the zone lights while one is over it
 *   ╎      Drop a picture here          ╎
 *   ╎   or paste one, or choose a file  ╎
 *   ╎       [ Choose a picture ]        ╎
 *   └ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ╌ ┘
 *   Looks sharpest at 2560 × 1600 or larger, wider than tall.
 *   JPEG, PNG, WebP or AVIF, up to 50 MB.
 *   You can move, zoom and soften it next. It stays on this device.
 *
 * The rules it states are the ones it keeps (./add-rules.ts). A picture is made into a background as one chosen any other way (./use-choose.ts);
 * once it is on show the sheet goes and the editor opens on it. A phone keeps its photo picker: this is the web's and the desktop app's.
 */
import { useLingui } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

import { duration, ms, radius, useTheme, withAlpha } from "@/design";
import { dragCarriesFiles, listenForFiles } from "@/features/chat/attachments/paste";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DetailSheet, Text } from "@/ui";
import { useEscape } from "@/ui/escape";

import { backgroundProblem } from "../words";
import { type AddProblem, MOST_BYTES, pictureIn, SHARP } from "./add-rules";
import type { ChooseProblem } from "./use-choose";

const MB = Math.round(MOST_BYTES / (1024 * 1024));

/**
 * `choose`: makes a picture the background (the chooser with no file). `busy` and `problem` are its own, so a picture being made or refused shows
 * here. `onClose`: the sheet has gone (Escape, the backdrop, the close button, or the picture on show).
 */
export function AddBackgroundSheet({
  choose,
  busy,
  problem,
  onClose,
}: {
  choose: (file?: File) => void;
  busy: boolean;
  problem: ChooseProblem | null;
  onClose: () => void;
}) {
  useLanguageUpdates();
  const { t } = useLingui();
  const { colors } = useTheme();
  const [leaving, setLeaving] = useState(false);
  // a drop or a paste that is no picture, or too large, is said here and goes no further
  const [refused, setRefused] = useState<AddProblem | null>(null);
  const [over, setOver] = useState(false);
  const leave = () => {
    if (leaving) return;
    setLeaving(true);
    setTimeout(onClose, ms(duration.quick));
  };
  useEscape(true, leave);
  // a picture made and nothing wrong: the sheet's work is done. (One in use opens the editor, which closes the sheet first; one kept for dark
  // waits for the night, so the sheet closes here.)
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && problem === null) leave();
    wasBusy.current = busy;
  });

  const take = (files: readonly File[]) => {
    if (busy) return;
    const found = pictureIn(files);
    if (found === null) return;
    if ("why" in found) {
      setRefused(found.why);
      return;
    }
    setRefused(null);
    choose(found.file);
  };
  const latest = useRef(take);
  latest.current = take;

  // a paste anywhere while the sheet is up; a drop anywhere on the page is the sheet's (left alone, the browser would open the file in place of the
  // app); the zone lights while a drag of files is over the window
  useEffect(() => {
    if (typeof document === "undefined") return undefined;
    const stop = listenForFiles(document, (files) => latest.current(files));
    let depth = 0;
    const enter = (e: Event) => {
      if (!dragCarriesFiles((e as DragEvent).dataTransfer)) return;
      depth += 1;
      setOver(true);
    };
    const out = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) setOver(false);
    };
    const dropped = () => {
      depth = 0;
      setOver(false);
    };
    document.addEventListener("dragenter", enter);
    document.addEventListener("dragleave", out);
    document.addEventListener("drop", dropped);
    return () => {
      stop();
      document.removeEventListener("dragenter", enter);
      document.removeEventListener("dragleave", out);
      document.removeEventListener("drop", dropped);
    };
  }, []);

  const said =
    refused === "not-picture" ? t`That isn’t a picture. Try a JPEG, PNG, WebP or AVIF.` : refused === "too-large" ? t`That file is over ${MB} MB.` : null;
  const wrong = said ?? (problem === null ? null : backgroundProblem(problem));
  return (
    <DetailSheet label={t`Add a background`} leaving={leaving} onDismiss={leave} avoidKeyboard={false} maxWidth={480}>
      <Text variant="title.3" accessibilityRole="header" style={styles.title}>
        {t`Add a background`}
      </Text>
      <View
        style={[
          styles.zone,
          {
            borderColor: over ? colors.accent.solid : colors.border.strong,
            backgroundColor: over ? withAlpha(colors.accent.solid, 0.08) : colors.bg.sunken,
          },
        ]}
        testID="background-drop"
      >
        {busy ? (
          <>
            <ActivityIndicator size="small" color={colors.text.secondary} />
            <Text variant="subheadline" color="secondary" align="center">
              {t`Getting it ready…`}
            </Text>
          </>
        ) : (
          <>
            <SymbolView name={{ ios: "photo", android: "image", web: "image" }} size={28} tintColor={over ? colors.accent.text : colors.text.tertiary} />
            <Text variant="headline" align="center">
              {over ? t`Drop it to use it` : t`Drop a picture here`}
            </Text>
            <Text variant="subheadline" color="secondary" align="center">
              {t`or paste one, or choose a file`}
            </Text>
            <View style={styles.act}>
              <Button label={t`Choose a picture`} variant="secondary" size="compact" onPress={() => choose()} />
            </View>
          </>
        )}
      </View>
      {wrong !== null ? (
        <Text variant="footnote" color="danger" accessibilityRole="alert" style={styles.wrong}>
          {wrong}
        </Text>
      ) : null}
      <View style={styles.facts}>
        <Text variant="footnote" color="secondary">
          {t`Looks sharpest at ${SHARP.width} × ${SHARP.height} or larger, wider than tall.`}
        </Text>
        <Text variant="footnote" color="secondary">
          {t`JPEG, PNG, WebP or AVIF, up to ${MB} MB.`}
        </Text>
        <Text variant="footnote" color="secondary">
          {t`You can move, zoom and soften it next. It stays on this device.`}
        </Text>
      </View>
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  title: { marginBottom: 16 },
  zone: {
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 196,
    paddingHorizontal: 20,
    paddingVertical: 24,
    borderRadius: radius.row,
    borderCurve: "continuous",
    borderWidth: 1.5,
    borderStyle: "dashed",
  },
  act: { marginTop: 10 },
  wrong: { marginTop: 10 },
  facts: { marginTop: 14, gap: 4 },
});
