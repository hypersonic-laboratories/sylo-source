/**
 * FileCard: a file or a photo only you have (the photo page of a passport, a receipt), chosen with
 * the system's own pickers. KyKu couldn't ask for a file at all.
 *
 *   ╭──────────────────────────────────────╮  panel 28, the needs-you beam while it waits
 *   │ Sylo needs a photo of Maya’s passport photo page
 *   │ (C) canada.ca asks for it with the renewal form.
 *   │ Demo: the file stays on this phone in this build.
 *   │ [ Choose a photo                   ] │  the photo library (no permission prompt on iOS 14+)
 *   │ [ Not now                          ] │
 *   │            Choose a file             │  Files (a PDF scan), when it takes one: the quiet third
 *   ╰──────────────────────────────────────╯
 *   chosen:  a preview row (the photo itself, or a document glyph · its name · its size), then
 *            "Share with Sylo" · "Not now" · Choose another (quiet)
 *
 *   <FileCard turn={turn} request={file} at={at} answer={answer} name="Sylo" />
 *   fileDev.choose({ kind: 'photo', name: 'Passport photo page.jpg', size: 1_240_000, source: require(…) })
 *
 * - The pickers are required inside the press handlers, so a binary without them never fails to load
 *   Chat (a module's native half is only touched when its code first runs); and a button is shown
 *   only if its native module is in this binary (no placebo controls). Web has both (a file input).
 *   Why `require`, not `await import()`: in dev, Metro serves an `import()` as a separate lazy bundle,
 *   which needs Fast Refresh's HMR client; the headless harness runs without it ("Expected
 *   HMRClient.setup() call at startup"), so the picker never opened there.
 * - No camera: the simulator has none, and a button that fails is a placebo.
 * - What travels: the file's name, as the answer's `picked` ("Shared … with Sylo"). The file itself
 *   stays in this card's state, on this phone (the honest line says so).
 * - The choice is held above the shell, so the receipt is measured with the right name.
 */

import { t } from "@lingui/core/macro";
import { requireOptionalNativeModule } from "expo";
import { Image, type ImageSource } from "expo-image";
import { SymbolView } from "expo-symbols";
import { useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { announce, radius, useReducedMotion, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { FileRequest } from "@/mock/cards/types";
import { PictureRim, Text } from "@/ui";
import { appearStyle } from "../../motion";
import { useChat } from "../../store";
import { CardShell, type ReceiptSpec } from "../CardShell";
import { Actions, CardHead, Note } from "../parts";
import type { RequestCardProps } from "../props";
import { SiteLine, Tile, Tray, useAsk } from "./parts";

/** A file you chose: shown here, never sent anywhere in this build. */
export type ChosenFile = { kind: "photo" | "file"; name: string; size?: number; mimeType?: string; source?: ImageSource };

/** Dev only: put a chosen file on the waiting card without the system picker (features/chat/dev/requests). */
export const fileDev = { choose: (_file: ChosenFile) => {}, open: (_kind: "photo" | "file") => {}, fail: () => {} };

// the native modules this build may or may not carry (the binary decides, not the JS)
const CAN_PHOTO = Platform.OS === "web" || !!requireOptionalNativeModule("ExponentImagePicker");
const CAN_FILE = Platform.OS === "web" || !!requireOptionalNativeModule("ExpoDocumentPicker");

type Outcome = "done" | "declined";

export function FileCard({ turn, request, at, answer, name }: RequestCardProps<FileRequest>) {
  useLanguageUpdates();
  const { fresh, beam } = useAsk(turn.id, request.id, at, !!answer);
  const [file, setFile] = useState<ChosenFile | null>(null);
  const outcome: Outcome | null = !answer ? null : answer.outcome === "done" ? "done" : "declined";
  const shared = answer?.picked?.[0] ?? file?.name ?? t`the file`;
  const receipts: Record<Outcome, ReceiptSpec> = {
    done: { mark: "done", text: t`Shared ${shared} with ${name}` },
    declined: { mark: "neutral", text: t`You said not now. ${name} didn’t get it.` },
  };
  return (
    <CardShell
      outcome={outcome}
      receipts={receipts}
      fresh={fresh}
      beam={beam}
      accessibilityLabel={t`${name} needs ${{ what: request.what }}. ${{ why: request.why }}`}
    >
      <FileBody turnId={turn.id} request={request} name={name} file={file} onFile={setFile} waiting={!answer} />
    </CardShell>
  );
}

function FileBody({
  turnId,
  request,
  name,
  file,
  onFile,
  waiting,
}: {
  turnId: string;
  request: FileRequest;
  name: string;
  file: ChosenFile | null;
  onFile: (f: ChosenFile | null) => void;
  waiting: boolean;
}) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  const [failed, setFailed] = useState<string | null>(null);
  // the preview only animates when you choose (a seeded choice is simply there)
  const [chose, setChose] = useState(false);
  const photos = request.accept.includes("photo") && CAN_PHOTO;
  const files = (request.accept.includes("pdf") || request.accept.includes("file")) && CAN_FILE;

  const take = (f: ChosenFile) => {
    setFailed(null);
    setChose(true);
    onFile(f);
    const name = f.name;
    if (f.size) {
      const bytes = size(f.size);
      announce(t`Chose ${name}, ${bytes}.`);
    } else {
      announce(t`Chose ${name}.`);
    }
  };

  const pickPhoto = async () => {
    try {
      // required here, on press: a binary without the module never breaks Chat on load (see the header)
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const ImagePicker = require("expo-image-picker") as typeof import("expo-image-picker");
      const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: false, quality: 0.9 });
      const a = r.canceled ? null : r.assets[0];
      if (!a) return;
      take({ kind: "photo", name: tidy(a.fileName) ?? "Photo.jpg", size: a.fileSize, mimeType: a.mimeType, source: { uri: a.uri } });
    } catch (e) {
      if (__DEV__) console.warn("[FileCard] the photo picker failed", e);
      setFailed(t`Your photos didn’t open. Try again.`);
    }
  };

  const pickFile = async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const DocumentPicker = require("expo-document-picker") as typeof import("expo-document-picker");
      const only = request.accept.includes("file") ? "*/*" : request.accept.includes("photo") ? ["application/pdf", "image/*"] : "application/pdf";
      const r = await DocumentPicker.getDocumentAsync({ type: only, copyToCacheDirectory: true, multiple: false });
      const a = r.canceled ? null : r.assets[0];
      if (!a) return;
      const image = a.mimeType?.startsWith("image/");
      take({ kind: image ? "photo" : "file", name: a.name, size: a.size, mimeType: a.mimeType, source: image ? { uri: a.uri } : undefined });
    } catch (e) {
      if (__DEV__) console.warn("[FileCard] the file picker failed", e);
      setFailed(t`Your files didn’t open. Try again.`);
    }
  };

  useEffect(() => {
    if (!__DEV__ || !waiting) return;
    fileDev.choose = take;
    fileDev.open = (kind) => void (kind === "photo" ? pickPhoto() : pickFile());
    fileDev.fail = () => setFailed(t`Your photos didn’t open. Try again.`);
    return () => {
      fileDev.choose = () => {};
      fileDev.open = () => {};
      fileDev.fail = () => {};
    };
  });

  const share = () => file && useChat.getState().answer(turnId, request.id, "done", [file.name]);
  const notNow = () => useChat.getState().answer(turnId, request.id, "declined");
  // "Choose another" opens the picker the first one came from
  const again = file?.kind === "photo" && photos ? pickPhoto : files ? pickFile : pickPhoto;

  return (
    <>
      <View style={styles.head}>
        <CardHead title={t`${name} needs ${{ what: request.what }}`} />
        <SiteLine site={request.site} text={request.why} />
      </View>

      {file ? (
        <Animated.View style={chose ? appearStyle(reduced, 0) : null}>
          <Preview file={file} />
        </Animated.View>
      ) : null}

      {failed ? <Note glyph={{ ios: "exclamationmark.circle.fill", android: "error", web: "error" }} tone="danger" text={failed} /> : null}
      {!file && !photos && !files ? <Note text={t`This build can’t open your photos or files yet.`} tone="secondary" /> : null}

      {/* honest about this build: nothing leaves the phone; said before you choose, like every card's note */}
      <Note text={t`Demo: the file stays on this phone in this build.`} />

      {file ? (
        <Actions
          primary={{ label: t`Share with ${name}`, haptic: "commit", hint: t`${name} uses it for this errand only`, onPress: share }}
          extra={photos || files ? { label: t`Choose another`, haptic: "select", hint: t`Opens the picker again`, onPress: again } : undefined}
          notNow={notNow}
          notNowHint={t`${name} doesn’t get it.`}
        />
      ) : (
        <Actions
          primary={
            photos
              ? { label: t`Choose a photo`, haptic: "select", hint: t`Opens your photo library`, onPress: pickPhoto }
              : files
                ? { label: t`Choose a file`, haptic: "select", hint: t`Opens Files`, onPress: pickFile }
                : undefined
          }
          extra={photos && files ? { label: t`Choose a file`, haptic: "select", hint: t`Opens Files, for a scan or a PDF`, onPress: pickFile } : undefined}
          notNow={notNow}
          notNowHint={t`${name} doesn’t get it.`}
        />
      )}
    </>
  );
}

/** The file you chose: the photo itself (or a document glyph), its name and size. */
function Preview({ file }: { file: ChosenFile }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const kind = file.kind === "photo" ? "Photo" : file.mimeType === "application/pdf" || /\.pdf$/i.test(file.name) ? "PDF" : "File";
  const meta = [kind, file.size ? size(file.size) : null].filter(Boolean).join(" · ");
  return (
    <Tray accessibilityLabel={t`Chosen: ${{ name: file.name }}, ${meta}`}>
      {file.kind === "photo" && file.source ? (
        <View style={styles.thumb}>
          <Image source={file.source} style={StyleSheet.absoluteFill} contentFit="cover" transition={0} accessible={false} />
          {/* images get a 1 pt inside outline */}
          <PictureRim radius={radius.tag} />
        </View>
      ) : (
        <Tile style={styles.thumb}>
          <SymbolView name={{ ios: "doc.text.fill", android: "description", web: "description" }} size={22} tintColor={colors.text.secondary} />
        </Tile>
      )}
      <View style={styles.flex}>
        <Text variant="subheadline.strong">{file.name}</Text>
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {meta}
        </Text>
      </View>
    </Tray>
  );
}

/** Bytes as people read them: "840 KB", "1.2 MB". */
function size(bytes: number) {
  if (bytes < 1_000_000) return `${Math.max(1, Math.round(bytes / 1000))} KB`;
  return `${(bytes / 1_000_000).toFixed(1).replace(/\.0$/, "")} MB`;
}

/** The picker's own file name, minus the camera's shouting ("IMG_0042.JPG" → "IMG_0042.jpg"). */
function tidy(name?: string | null) {
  if (!name) return null;
  return name.replace(/\.(JPE?G|HEIC|PNG)$/, (m) => m.toLowerCase());
}

const THUMB = 52;
const styles = StyleSheet.create({
  head: { gap: 4 },
  flex: { flex: 1, minWidth: 0, gap: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  // a thumbnail's small round, inside the tray's 8 (never rounder than what holds it)
  thumb: { width: THUMB, height: THUMB, borderRadius: radius.tag, borderCurve: "continuous", overflow: "hidden" },
});
