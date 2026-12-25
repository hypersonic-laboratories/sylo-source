/**
 * Report an issue (the founder's reference: "a smaller modal on top of Settings"). On the web, a dialog
 * over Settings (from Help & support) or over the app (the rail's menu, nav/sylonav/RailMenu.web.tsx,
 * opens /settings/report alone); on the phone, a page in Settings.
 *
 *   Report an issue                                         ⊗
 *   ┌ Explain what happened or what's not working…        ┐
 *   └─────────────────────────────────────────────────────┘
 *   Screenshot                              [Retake] [Remove]   (the web and the desktop window)
 *   ┌ Sylo as it was when the report opened               ┐
 *   └─────────────────────────────────────────────────────┘
 *   [ 🖼 Add a screenshot or video ]   (the thumbnails, each with ×)
 *   Category
 *   ( Chat ) ( Errands ) ( Today and Things ) ( Mepedia ) …
 *   ☑ Include the app's logs and diagnostics
 *   ⓘ Prototype: nothing is sent yet.
 *   [ Submit report ]
 *
 * - The web and the desktop window draw their own screenshot of the app from the page (./report-capture.web.ts:
 *   no screen-share prompt, nothing outside Sylo's window, never the dialog itself). The phone has no way for
 *   an app to take its own screenshot: there, the phone's own screenshot, then "Add a screenshot", is the way.
 * - Words are needed (said under the field on Submit, never a disabled button). The draft
 *   lives in the support store, so closing and opening again keeps it.
 * - After: thanks, and what really happened (nothing was sent), with Done.
 *
 * Dev: /settings/report (alone, over the app) · ?from=settings (over Settings) · &state=filled|attached|
 * invalid|sent.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { requireOptionalNativeModule } from "expo";
import { Image } from "expo-image";
import { router, useLocalSearchParams, useRootNavigationState } from "expo-router";
import { SymbolView } from "expo-symbols";
import { type ComponentRef, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, type TextInput, View } from "react-native";
import Animated from "react-native-reanimated";
import { MOCK } from "@/api";
import { announce, cssEase, duration, ms, radius, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { Button, Field, lastWordsTogether, PressableScale, Text } from "@/ui";
import { CheckRow, Chips } from "./controls";
import { ProtoNote } from "./ProtoNote";
import { BLOCK_AIR } from "./page-air";
import { SettingsPage } from "./parts";
import { CAN_CAPTURE } from "./report-capture";
import { findRoute, type NavState, useSettingsShell } from "./shell/context";
import { DIALOG_PAD, SettingsDialog } from "./shell/dialog";
import { type Attachment, CATEGORIES, categoryFor, reportNeedsWords, takeShot, useSupport } from "./support";

/** The photo library: on the web a file input; on the phone only if its native module is in this binary. */
const CAN_PICK = Platform.OS === "web" || !!requireOptionalNativeModule("ExponentImagePicker");

// `__DEV__` first, so Metro leaves the picture out of what ships
const SAMPLE_SHOT = __DEV__ ? (require("./sample-screenshot.jpg") as number) : undefined;

/** Where you were when you opened the report: the app's tab under Settings ("/today"), or Help & support. */
function useWhereFrom(fromSettings: boolean): string {
  const root = useRootNavigationState();
  if (fromSettings) return "/settings/help";
  const tabs = findRoute(root, "(app)")?.state as NavState | undefined;
  const tab = tabs?.routes?.[tabs.index ?? 0]?.name;
  return tab ? `/${tab}` : "/";
}

export function ReportScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ from?: string; state?: string }>();
  const shell = useSettingsShell();
  const fromSettings = params.from === "settings";
  const where = useWhereFrom(fromSettings);
  const sent = useSupport((s) => s.sentReport);
  const sending = useSupport((s) => s.sending);
  const sendError = useSupport((s) => s.sendError);
  // dev `?state=invalid`: the report as it looks after a submit without words
  const [error, setError] = useState<string | null>(() => (__DEV__ && params.state === "invalid" ? reportNeedsWords() : null));
  const [leaving, setLeaving] = useState(false);

  // a fresh report starts on where you were (its category); dev states seed the rest. Before the
  // first paint: a layout effect, never a store write during a render
  useLayoutEffect(() => {
    const r = useSupport.getState().report;
    if (!r.text && !r.attachments.length) useSupport.getState().setReport({ category: categoryFor(where) });
    if (!__DEV__ || !params.state) return;
    const s = useSupport.getState();
    s.resetReport();
    if (params.state === "invalid") return;
    s.setReport({ text: "The seat map on tap.pt never loaded, and the Lisbon errand waited on it for ten minutes.", category: "errands" });
    if (params.state === "attached" || params.state === "sent")
      s.addAttachments([{ id: "sample", uri: "", name: "Screenshot 2026-10-05 at 9.41.png", kind: "image", width: 780, height: 1688 }]);
    if (params.state === "sent") s.submitReport("/today");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => {
    const go = () => {
      // opened alone (the web shell's menu), closing it closes Settings too; from Help, back to Help
      if (!fromSettings) shell.close({ now: true });
      else if (router.canGoBack()) router.back();
    };
    if (Platform.OS !== "web") return go();
    setLeaving(true);
    setTimeout(go, ms(duration.quick));
  };
  const submit = () => {
    if (useSupport.getState().submitReport(where)) {
      setError(null);
      announce(MOCK ? t`Thanks for the report. In this preview, nothing was sent.` : t`Sending your report.`);
      return;
    }
    setError(reportNeedsWords());
    announce(reportNeedsWords(), { assertive: true, shownIn: "live-region" });
  };
  const done = () => {
    useSupport.getState().resetReport();
    close();
  };

  const body = sent ? <ReportThanks /> : <ReportForm error={error ?? sendError} onTyped={() => setError(null)} />;
  const button = sent ? (
    <Button label={t`Done`} onPress={done} />
  ) : (
    <Button label={t`Submit report`} onPress={submit} loading={sending} accessibilityHint={t`Checks the report first`} />
  );

  if (Platform.OS === "web") {
    return (
      <SettingsDialog label={t`Report an issue`} leaving={leaving} onDismiss={close} scroll={false} maxWidth={540}>
        <DialogTop title={t`Report an issue`} />
        <ScrollView style={styles.shrink} contentContainerStyle={styles.dialogBody} alwaysBounceVertical={false} keyboardShouldPersistTaps="handled">
          {body}
        </ScrollView>
        <View style={styles.dialogFoot}>{button}</View>
      </SettingsDialog>
    );
  }
  return (
    <SettingsPage title={t`Report an issue`}>
      <View style={styles.pageBody}>
        {body}
        {button}
      </View>
    </SettingsPage>
  );
}

/** The dialog's top: its title. The sheet's grabber and the wide card's Close are the way out. */
function DialogTop({ title }: { title: string }) {
  return (
    <View style={styles.dialogTop}>
      <Text variant="title.2" accessibilityRole="header" style={styles.shrink}>
        {title}
      </Text>
    </View>
  );
}

function ReportForm({ error, onTyped }: { error: string | null; onTyped: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const r = useSupport((s) => s.report);
  const set = useSupport.getState().setReport;
  const [failed, setFailed] = useState<string | null>(null);
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  // the files you added; the report's own screenshot has its section (Shot)
  const picked = r.attachments.filter((a) => !a.captured);

  // the web: the words come first, so focus starts in the field (react-native-web's trap would take the X)
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const t = setTimeout(() => field.current?.focus(), 60);
    return () => clearTimeout(t);
  }, []);

  const pick = async () => {
    setFailed(null);
    try {
      // required here, on press: a binary without the module never breaks Settings on load
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ImagePicker = require("expo-image-picker") as typeof import("expo-image-picker");
      const res = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images", "videos"],
        allowsMultipleSelection: true,
        selectionLimit: 4,
        quality: 0.8,
      });
      if (res.canceled) return;
      const files: Attachment[] = res.assets.map((a, i) => ({
        id: `${Date.now()}-${i}`,
        uri: a.uri,
        name: a.fileName ?? (a.type === "video" ? t`Video` : t`Screenshot`),
        kind: a.type === "video" ? "video" : "image",
        width: a.width,
        height: a.height,
        bytes: a.fileSize,
      }));
      useSupport.getState().addAttachments(files);
      announce(files.length === 1 ? `Added ${files[0].name}.` : `Added ${files.length} files.`);
    } catch {
      setFailed(t`Your photos didn’t open. Try again.`);
    }
  };

  return (
    <>
      <Field
        ref={field}
        value={r.text}
        onChangeText={(v) => {
          set({ text: v });
          onTyped();
        }}
        error={error}
        // the error takes the helper's line, so the dialog never grows (a centred card that grew would jump)
        helper={t`What you were doing, and what you expected.`}
        placeholder={t`Explain what happened or what’s not working…`}
        accessibilityLabel={t`What happened`}
        multiline
        textAlignVertical="top"
        inputStyle={styles.long}
      />

      {CAN_CAPTURE ? <Shot /> : null}

      {CAN_PICK ? (
        <View style={styles.attach}>
          {/* an add area the width of the form, its words free to wrap (a pill ran off a 320 pt dialog) */}
          <PressableScale
            onPress={() => void pick()}
            disabled={r.attachments.length >= 4}
            pressScale="pressLarge"
            accessibilityRole="button"
            accessibilityLabel={r.attachments.length ? t`Add another screenshot or video` : t`Add a screenshot or video`}
            accessibilityHint={t`Opens your photos`}
            style={[styles.addTile, { borderColor: colors.border.default }, r.attachments.length >= 4 && styles.addTileOff]}
          >
            <SymbolView name={{ ios: "photo.on.rectangle", android: "photo_library", web: "photo_library" }} size={18} tintColor={colors.text.secondary} />
            <Text variant="subheadline.strong" color="secondary" style={styles.shrink}>
              {r.attachments.length ? t`Add another` : t`Add a screenshot or video`}
            </Text>
          </PressableScale>
          {failed ? (
            <Text variant="footnote" color="danger" accessibilityRole="alert">
              {failed}
            </Text>
          ) : null}
          {picked.length ? (
            <View style={styles.thumbs} accessibilityRole="list" accessibilityLabel={t`Attached`}>
              {picked.map((a) => (
                <Thumb key={a.id} a={a} />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      <View style={styles.section}>
        <Text variant="footnote" color="secondary" accessibilityRole="header">
          <Trans>Category</Trans>
        </Text>
        <Chips id="report-category" label={t`Category`} options={CATEGORIES} value={r.category} onChange={(c) => set({ category: c })} />
      </View>

      {RELEASE.settings.reportDiagnostics ? (
        <CheckRow
          title={t`Include the app’s logs and diagnostics`}
          line={t`What the app recorded while it ran, and this device’s details.`}
          checked={r.diagnostics}
          onChange={(v) => set({ diagnostics: v })}
        />
      ) : null}

      <ProtoNote lead={t`Prototype: nothing is sent yet.`} rest={t`The report works, so you can see how it will.`} />
    </>
  );
}

/**
 * The report's own screenshot of the app (the web and the desktop window: ./report-capture.web.ts): taken as Report an issue opened, shown
 * whole so you can see what goes, with Retake (Sylo as it is behind this window now) and Remove. Without one, Take one.
 */
function Shot() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const capturing = useSupport((s) => s.capturing);
  const shot = useSupport((s) => s.report.attachments.find((a) => a.captured));
  const take = () => void takeShot(colors.bg.canvas);
  const ratio = shot?.width && shot.height ? shot.width / shot.height : 16 / 10;
  return (
    <View style={styles.section}>
      <View style={styles.shotHead}>
        <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.shrink}>
          <Trans>Screenshot</Trans>
        </Text>
        <View style={styles.shotActs}>
          <Button
            label={shot ? t`Retake` : t`Take one`}
            variant="soft"
            size="compact"
            block={false}
            loading={capturing}
            onPress={take}
            accessibilityHint={t`Takes a picture of Sylo as it is behind this window`}
          />
          {shot ? (
            <Button
              label={t`Remove`}
              variant="soft"
              size="compact"
              block={false}
              disabled={capturing}
              onPress={() => useSupport.getState().removeAttachment(shot.id)}
              accessibilityHint={t`Sends the report without it`}
            />
          ) : null}
        </View>
      </View>
      {shot ? (
        <View style={[styles.shotFrame, { aspectRatio: ratio, backgroundColor: colors.bg.sunken }]}>
          <Image
            source={{ uri: shot.uri }}
            style={StyleSheet.absoluteFill}
            contentFit="contain"
            accessibilityLabel={t`Screenshot of Sylo, sent with your report`}
          />
          {/* the picture's own rim where it meets the card */}
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.thumbRim, { borderColor: colors.border.subtle }]} />
        </View>
      ) : null}
      {shot ? (
        <Text variant="footnote" color="tertiary">
          <Trans>It goes with your report. Remove it if it shows something private.</Trans>
        </Text>
      ) : null}
    </View>
  );
}

/** One attachment: its picture (or a video's glyph) and ×. */
function Thumb({ a }: { a: Attachment }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const videoName = a.name;
  const removeName = a.name;
  const source = a.id === "sample" ? SAMPLE_SHOT : { uri: a.uri };
  return (
    <View style={styles.thumb} accessible={false}>
      {a.kind === "image" ? (
        <Image source={source} style={[styles.thumbImage, { backgroundColor: colors.bg.sunken }]} contentFit="cover" accessibilityLabel={a.name} />
      ) : (
        <View style={[styles.thumbImage, styles.video, { backgroundColor: colors.bg.sunken }]} accessible accessibilityLabel={t`${videoName}, a video`}>
          <SymbolView name={{ ios: "play.fill", android: "play_arrow", web: "play_arrow" }} size={20} tintColor={colors.text.secondary} />
        </View>
      )}
      {/* the picture's own rim where it meets the card */}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.thumbRim, { borderColor: colors.border.subtle }]} />
      <PressableScale
        onPress={() => useSupport.getState().removeAttachment(a.id)}
        pressScale="pressSmall"
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel={t`Remove ${removeName}`}
        style={[styles.remove, { backgroundColor: colors.bg.inverse }]}
      >
        <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={10} weight="bold" tintColor={colors.text.inverse} />
      </PressableScale>
    </View>
  );
}

// the thanks arrives as Settings' pages do: a short rise on the out curve (Reduce Motion: the fade alone)
const THANKS_IN = {
  animationName: { from: { opacity: 0, transform: [{ translateY: 8 }] }, to: { opacity: 1, transform: [{ translateY: 0 }] } },
  animationDuration: duration.fast,
  animationTimingFunction: cssEase.out,
} as const;
const THANKS_FADE = {
  animationName: { from: { opacity: 0 }, to: { opacity: 1 } },
  animationDuration: duration.crossfade,
  animationTimingFunction: cssEase.out,
} as const;

/** After: thanks, and what really happened. */
function ReportThanks() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  return (
    <Animated.View style={[styles.thanks, reduced ? THANKS_FADE : THANKS_IN]}>
      <View style={[styles.check, { backgroundColor: colors.status.successSubtle }]}>
        <SymbolView name={{ ios: "checkmark", android: "check", web: "check" }} size={20} weight="semibold" tintColor={colors.status.successText} />
      </View>
      <Text variant="title.3" accessibilityRole="header">
        <Trans>Thanks for the report.</Trans>
      </Text>
      <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
        {lastWordsTogether(
          MOCK
            ? t`In this preview nothing is sent, so nobody sees it yet. Once Sylo launches, reports like this go straight to the people who fix things.`
            : t`It goes straight to the people who fix things.`,
        )}
      </Text>
    </Animated.View>
  );
}

const THUMB = 64;

const styles = StyleSheet.create({
  shrink: { flexShrink: 1 },
  dialogTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingStart: DIALOG_PAD,
    paddingEnd: 20,
    paddingTop: 20,
    paddingBottom: 8,
  },
  dialogBody: { paddingHorizontal: DIALOG_PAD, paddingTop: 8, paddingBottom: 8, gap: 20 },
  dialogFoot: { paddingHorizontal: DIALOG_PAD, paddingTop: 12, paddingBottom: DIALOG_PAD },
  pageBody: { marginTop: BLOCK_AIR, gap: 20 },
  long: { minHeight: 140 },
  attach: { gap: 12 },
  addTile: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderWidth: 1.5,
    borderStyle: "dashed",
    borderRadius: radius.row,
    borderCurve: "continuous",
  },
  addTileOff: { opacity: 0.4 },
  thumbs: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  thumb: { width: THUMB, height: THUMB },
  thumbImage: { width: THUMB, height: THUMB, borderRadius: radius.tile, borderCurve: "continuous" },
  thumbRim: { borderRadius: radius.tile, borderCurve: "continuous", borderWidth: 1 },
  video: { alignItems: "center", justifyContent: "center" },
  remove: { position: "absolute", top: -6, end: -6, width: 22, height: 22, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  section: { gap: 10 },
  shotHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  shotActs: { flexDirection: "row", gap: 8 },
  shotFrame: { width: "100%", maxHeight: 260, borderRadius: radius.tile, borderCurve: "continuous", overflow: "hidden" },
  thanks: { gap: 8, paddingVertical: 8 },
  check: { width: 40, height: 40, borderRadius: radius.full, alignItems: "center", justifyContent: "center", marginBottom: 4 },
});
