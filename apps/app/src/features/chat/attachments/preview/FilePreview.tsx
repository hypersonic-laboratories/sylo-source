/**
 * A staged file to look at before it is sent, full screen on a phone and a page on the desktop (a Modal either way): the file the person chose,
 * read on this device and shown by what it is.
 *
 *   PDF        its pages (Android draws them with the phone's own renderer, pinch to zoom, a page pill; the web uses the browser's viewer)
 *   Markdown   as a document, in the app's own type
 *   Code       with line numbers and colours, unfolded
 *   Text       in the reader type, selectable
 *   Table      a CSV or TSV as a table that scrolls
 *   Office     a Word file as a document, an Excel workbook as a table per sheet, a PowerPoint deck as its slides' words (an extract, not a rendering)
 *   Other      one line, and the file offered to another app
 *
 * Nothing leaves the device. A file that cannot be read says so in a plain line; never a blank page.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Modal, Platform, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { typeScale, useTheme } from "@/design";
import { CodeView } from "@/features/chat/cards/artifacts/CodeView";
import { DocumentMarkdown } from "@/features/chat/cards/artifacts/DocumentMarkdown";
import { LANGUAGE_NAME } from "@/features/chat/cards/artifacts/syntax";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, Text } from "@/ui";
import { SkeletonText } from "@/ui/Skeleton";
import { SidePanel } from "@/ui/side-panel/SidePanel";
import { useSidePanel } from "@/ui/side-panel/use-side-panel";
import { kindName, kindWord, sizeWords } from "../limits";
import { AudioBody } from "./AudioBody";
import { guessDelimiter, parseCsv, type Table } from "./csv";
import { languageOf, MAX_TEXT_CHARS, type PreviewKind, previewKind } from "./kind";
import { MAX_OFFICE_BYTES, type OfficeDoc, readOffice } from "./office";
import { PdfView } from "./PdfView";
import { type Pending, PendingBody } from "./Pending";
import { addressOf, openElsewhere, readBytes, readText, release } from "./read-source";
import { TableView } from "./TableView";
import { VideoBody } from "./VideoBody";

const WEB = Platform.OS === "web";

/** `folder`: where the file lies, for the links in it to its neighbours (a Markdown file's `[next](b.md)`), in the form a file link takes; none where it lies nowhere. */
export type PreviewFile = { name: string; mime: string; size: number; source: unknown; folder?: string };

type Body = { state: "loading" } | { state: "text"; text: string } | { state: "failed"; words: string };

/** The surface the file is read on: the page's own colour, on a page of its own and in the side panel beside the page alike. */
const SurfaceContext = createContext<string | undefined>(undefined);
function useSurface(): string {
  const { colors } = useTheme();
  return useContext(SurfaceContext) ?? colors.bg.canvas;
}

/**
 * The page a file (or a folder's listing) is shown on: a title and a close control over a body, in the one right side panel beside the page on a wide web window and
 * a page of its own everywhere else. `lead` is a control before the title (a folder's back). The body is drawn on the page's own colour.
 */
export function PreviewShell({
  title,
  detail,
  onClose,
  lead,
  children,
}: {
  title: string;
  detail?: string | undefined;
  onClose: () => void;
  lead?: ReactNode;
  children: ReactNode;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const beside = useSidePanel().fits;
  const surface = colors.bg.canvas;
  const page = (
    <SurfaceContext value={surface}>
      <View style={[styles.fill, { backgroundColor: surface }]}>
        <View style={[styles.head, { paddingTop: Platform.OS === "ios" ? 16 : insets.top + 8, borderBottomColor: colors.separator }]}>
          {lead}
          <View style={styles.title}>
            <Text variant="headline" numberOfLines={1}>
              {title}
            </Text>
            {detail === undefined ? null : (
              <Text variant="footnote" color="secondary">
                {detail}
              </Text>
            )}
          </View>
          <PressableScale onPress={onClose} accessibilityLabel={t`Close`} hitSlop={8} style={[styles.close, { backgroundColor: colors.bg.muted }]}>
            <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={16} weight="semibold" tintColor={colors.text.primary} />
          </PressableScale>
        </View>
        <View style={[styles.body, { paddingBottom: insets.bottom }]}>{children}</View>
      </View>
    </SurfaceContext>
  );
  // a wide web window reads the file beside the page, in the one right side panel; everywhere else it is a page of its own
  if (beside) {
    return (
      <SidePanel label={title} kind="detail" onDismiss={onClose}>
        {page}
      </SidePanel>
    );
  }
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      statusBarTranslucent
      onRequestClose={onClose}
      {...(WEB ? ({ "aria-label": title } as object) : null)}
    >
      {page}
    </Modal>
  );
}

/** `pending`: the file is not here yet (or could not come): the page is open with its title and shows that in its body, then the file when it has come. */
export function FilePreview({ file, onClose, pending }: { file: PreviewFile; onClose: () => void; pending?: Pending }) {
  useLanguageUpdates();
  const kind = previewKind(file.name, file.mime);
  const word = kindName(kindWord(file.name, file.mime));
  const size = sizeWords(file.size);
  const detail = file.size > 0 ? t`${word} · ${size}` : word;
  return (
    <PreviewShell title={file.name} detail={detail} onClose={onClose}>
      {pending !== undefined ? (
        <PendingBody pending={pending} name={file.name} onClose={onClose} />
      ) : kind === "pdf" ? (
        <Pdf file={file} />
      ) : kind === "video" ? (
        <Video file={file} />
      ) : kind === "audio" ? (
        <Audio file={file} />
      ) : kind === "other" ? (
        <Other file={file} />
      ) : kind === "office" ? (
        <Office file={file} />
      ) : (
        <Words file={file} kind={kind} />
      )}
    </PreviewShell>
  );
}

/**
 * A file's body alone, drawn by what it is, for a page that brings its own frame (the Files panel's file beside its tree). `source`: a file that is drawn (Markdown)
 * shows its own text instead, line by line with each line's number, as it is written.
 */
export function FileBody({ file, source = false }: { file: PreviewFile; source?: boolean }) {
  const kind = previewKind(file.name, file.mime);
  if (kind === "pdf") return <Pdf file={file} />;
  if (kind === "video") return <Video file={file} />;
  if (kind === "audio") return <Audio file={file} />;
  if (kind === "other") return <Other file={file} />;
  if (kind === "office") return <Office file={file} />;
  return <Words file={file} kind={kind} source={source} />;
}

/** Whether a file has a source to show apart from how it is drawn (Markdown). */
export function hasSourceView(name: string, mime: string): boolean {
  return previewKind(name, mime) === "markdown";
}

function Pdf({ file }: { file: PreviewFile }) {
  const [failed, setFailed] = useState<string>();
  const address = useMemo(() => addressOf(file.source), [file.source]);
  useEffect(() => () => release(address), [address]);
  const fail = useCallback((words: string) => setFailed(words), []);
  return failed === undefined ? <PdfView uri={address} name={file.name} onFail={fail} /> : <Other file={file} words={failed} />;
}

function Video({ file }: { file: PreviewFile }) {
  const [failed, setFailed] = useState<string>();
  const address = useMemo(() => addressOf(file.source), [file.source]);
  useEffect(() => () => release(address), [address]);
  const fail = useCallback((words: string) => setFailed(words), []);
  return failed === undefined ? <VideoBody uri={address} name={file.name} onFail={fail} /> : <Other file={file} words={failed} />;
}

function Audio({ file }: { file: PreviewFile }) {
  const [failed, setFailed] = useState<string>();
  const fail = useCallback((words: string) => setFailed(words), []);
  return failed === undefined ? <AudioBody name={file.name} size={file.size} source={file.source} onFail={fail} /> : <Other file={file} words={failed} />;
}

/** One line of why nothing is drawn, and the file handed to another app. */
function Other({ file, words }: { file: PreviewFile; words?: string }) {
  useLanguageUpdates();
  const [problem, setProblem] = useState<string>();
  return (
    <View style={styles.center}>
      <Text variant="body" color="secondary" align="center">
        {words ?? t`This kind of file can’t be previewed here.`}
      </Text>
      <Button
        variant="secondary"
        label={t`Open in another app`}
        onPress={() => openElsewhere(file.source, file.name, file.mime).then(undefined, () => setProblem(t`Couldn’t open it. Try again.`))}
      />
      {problem ? (
        <Text variant="footnote" color="danger" align="center">
          {problem}
        </Text>
      ) : null}
    </View>
  );
}

function Office({ file }: { file: PreviewFile }) {
  useLanguageUpdates();
  const surface = useSurface();
  const [doc, setDoc] = useState<OfficeDoc | { failed: string } | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (file.size > MAX_OFFICE_BYTES) throw new Error("too large");
        const read = readOffice(await readBytes(file.source), file.name);
        if (alive) setDoc(read);
      } catch {
        if (alive) setDoc({ failed: t`Couldn’t read the words in this file.` });
      }
    })();
    return () => {
      alive = false;
    };
  }, [file.source, file.name, file.size]);
  if (doc === undefined) {
    return (
      <View style={styles.page}>
        <View style={styles.column}>
          <SkeletonText lines={6} />
        </View>
      </View>
    );
  }
  if ("failed" in doc) return <Other file={file} words={doc.failed} />;
  if (doc.type === "sheets") return <TableView sheets={doc.sheets} />;
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.column}>
        <DocumentMarkdown source={doc.text} veil={surface} linksFrom={file.folder} />
      </View>
    </ScrollView>
  );
}

function Words({
  file,
  kind,
  source = false,
}: {
  file: PreviewFile;
  kind: Exclude<PreviewKind, "pdf" | "video" | "audio" | "other" | "office">;
  source?: boolean;
}) {
  useLanguageUpdates();
  const surface = useSurface();
  const [body, setBody] = useState<Body>({ state: "loading" });
  useEffect(() => {
    let alive = true;
    readText(file.source, MAX_TEXT_CHARS).then(
      (text) => alive && setBody({ state: "text", text }),
      () => alive && setBody({ state: "failed", words: t`Couldn’t read this file.` }),
    );
    return () => {
      alive = false;
    };
  }, [file.source]);
  const table = useMemo<Table | undefined>(
    () => (kind === "table" && body.state === "text" ? parseCsv(body.text, guessDelimiter(body.text, file.name)) : undefined),
    [kind, body, file.name],
  );
  if (body.state === "failed") return <Other file={file} words={body.words} />;
  if (body.state === "loading") {
    return (
      <View style={styles.page}>
        <View style={styles.column}>
          <SkeletonText lines={6} />
        </View>
      </View>
    );
  }
  if (source) return <SourceLines text={body.text} />;
  if (table !== undefined) return <TableView sheets={[{ name: file.name, table }]} />;
  const language = languageOf(file.name);
  return (
    <ScrollView contentContainerStyle={styles.page}>
      <View style={styles.column}>
        {kind === "markdown" ? (
          <DocumentMarkdown source={body.text} veil={surface} linksFrom={file.folder} />
        ) : kind === "code" && language !== undefined ? (
          <CodeView
            code={body.text}
            language={language}
            filename={file.name}
            label={LANGUAGE_NAME[language]}
            corner={12}
            foldAt={Number.POSITIVE_INFINITY}
            open
            onToggle={() => {}}
          />
        ) : (
          <Text variant="body.long" selectable>
            {body.text}
          </Text>
        )}
      </View>
    </ScrollView>
  );
}

/** A file's own text, each line beside its number, in the code face; a long line wraps under itself, its number standing once. */
function SourceLines({ text }: { text: string }) {
  const { colors } = useTheme();
  const lines = useMemo(() => text.split("\n"), [text]);
  const gutter = String(lines.length).length;
  return (
    <ScrollView contentContainerStyle={styles.source}>
      {lines.map((line, i) => (
        <View key={i} style={styles.sourceRow}>
          <Text variant="mono.code" style={[styles.sourceNumber, { color: colors.text.tertiary, minWidth: gutter * 9 + 8 }]} selectable={false}>
            {i + 1}
          </Text>
          <Text variant="mono.code" selectable style={styles.sourceText}>
            {line === "" ? " " : line}
          </Text>
        </View>
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  source: { paddingVertical: 16, paddingEnd: 16 },
  sourceRow: { flexDirection: "row", alignItems: "flex-start" },
  sourceNumber: { textAlign: "right", paddingEnd: 16, fontSize: typeScale.footnote.fontSize, lineHeight: 21 },
  sourceText: { flex: 1, fontSize: typeScale.footnote.fontSize, lineHeight: 21 },
  fill: { flex: 1 },
  head: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 20, paddingBottom: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  title: { flex: 1, gap: 1 },
  close: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  body: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16, paddingHorizontal: 32 },
  page: { alignItems: "center", paddingHorizontal: 20, paddingTop: 20, paddingBottom: 32 },
  column: { width: "100%" },
});
