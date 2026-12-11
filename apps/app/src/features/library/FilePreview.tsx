/**
 * A file up close, the way Google Drive and OneDrive show one: full screen on a dark stage, the file itself, and a bar over it.
 *
 *   ✕  Pepper at home            ⤴  ⤓  ⋯      the name, "3 of 12 in Receipts", Share, Download, Details
 *      [ the file, to pinch and read ]            swipe left and right (the arrow keys, ‹ › on a wide window) for the file beside it
 *   ● ● ◉ ● ●                                    where you are in the folder
 *
 * Details (the ⋯, or `i`): a bottom sheet on a phone, a panel docked beside the file from 900 pt wide (./FileDetails.tsx). Escape or ✕ goes back to the Drive.
 *
 * Dev (headless): /drive/<id>?details=1 opens Details.
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Animated, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import { GestureDetector, useNativeGesture, usePanGesture, useSimultaneousGestures, useTapGesture } from "react-native-gesture-handler";
import { initialWindowMetrics, useSafeAreaInsets } from "react-native-safe-area-context";
import { scheduleOnRN } from "react-native-worklets";
import { useAppsRecord } from "@/apps/record";
import { fileCopy } from "@/core/files/files";
import { storageWords } from "@/core/files/storage-words";
import { openSystem } from "@/core/links/open-url";
import { FloatScope, haptic, colors as palette, radius, useTheme } from "@/design";
import { liveChat } from "@/features/chat/live-chat";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DetailSheet, PressableScale, Text } from "@/ui";
import { keyIsAControls } from "@/ui/keyOwner";
import type { ScrollViewInstance } from "@/ui/rn-refs";
import { Toast } from "@/ui/Toast";
import { addToMusic, addToMusicWords } from "./add-to-music";
import { DetailsSheet } from "./DetailsView";
import { Glyph } from "./DriveFolders";
import { ForeverSheet } from "./DriveSheets";
import { isTile } from "./drive-nav";
import { canWriteDrive } from "./drive-writes";
import { FileDetails } from "./FileDetails";
import { canSave, canShare, savedLine, saveLabel, saveToFiles, shareItem } from "./files";
import { chromeParts, frameOf, isSong, moreActions, placeWords, siblings, stageGestures, swipeStep } from "./preview";
import { appName } from "./storage/model";
import { useDriveTree, useLibrary } from "./store";
import type { LibraryItem } from "./types";
import { Viewer } from "./Viewer";

/** The stage is dark in both themes, as a lightbox is. */
const DARK = palette.dark;
export const STAGE = DARK.bg.canvas;
const INK = DARK.text.primary;
const INK_SOFT = DARK.text.secondary;
const WIDE = 900;
const PANEL_W = 340;

export function FilePreview({
  item,
  back,
  openId,
  onTrash,
  onRestore,
  onForever,
  zoom,
  details: detailsFirst,
}: {
  item: LibraryItem;
  back: () => void;
  /** Shows another file of the folder in this same place. */
  openId: (id: string) => void;
  /** Move to Trash (a plain tap), Restore, and Delete forever (held first, here): the page that opened this one leaves with the file. */
  onTrash?: () => void;
  onRestore?: () => void;
  onForever?: () => void;
  zoom?: number;
  details?: boolean;
}) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const screen = useWindowDimensions();
  // the room it is given (the web's shell keeps a sidebar beside it), not the window's
  const [box, setBox] = useState<{ width: number; height: number } | null>(null);
  const { width, height } = box ?? screen;
  const now = useNow();
  const tree = useDriveTree();
  const drive = useLibrary((s) => s.items);
  const inTrash = useLibrary((s) => s.trash.files);
  // a file in Trash is stepped among the others in Trash
  const items = item.trashedAt === undefined ? drive : inTrash;
  const near = siblings(items, item);
  const [open, setOpen] = useState(detailsFirst === true);
  const [menu, setMenu] = useState(false);
  const [forever, setForever] = useState(false);
  const name = item.title;
  const [hidden, setHidden] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<"share" | "save" | null>(null);
  const [copying, setCopying] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const scroller = useRef<ScrollViewInstance>(null);
  // a swipe to another file starts it fresh: not zoomed, no leftover note, at its own top (the route stays the same one: ItemScreen's openId)
  const firstId = useRef(item.id);
  useEffect(() => {
    if (item.id === firstId.current) return;
    firstId.current = item.id;
    setZoomed(false);
    setNote(null);
    setCopying(false);
    scroller.current?.scrollTo({ y: 0, animated: false });
  }, [item.id]);
  const wide = width >= WIDE;
  const panel = wide && open;
  const stageW = panel ? width - PANEL_W : width;

  const step = (dir: -1 | 1) => {
    const id = dir < 0 ? near.prev : near.next;
    if (id === undefined) return;
    haptic("select");
    openId(id);
  };
  const stepRef = useRef(step);
  stepRef.current = step;
  const zoomedRef = useRef(false);
  zoomedRef.current = zoomed;
  // decided on the JS thread: swipeStep is plain code, which the pan's worklet may not call, and the zoom flag is read live there
  const swiped = (dx: number, dy: number, vx: number) => {
    const dir = swipeStep(dx, dy, vx, zoomedRef.current);
    if (dir !== 0) stepRef.current(dir);
  };

  // a video's own touches (play, controls, the seek bar) are the player's: the stage's tap and swipe wait for its native gesture to fail
  const frame = frameOf(item);
  const yieldToPlayer = stageGestures(frame, item.kind === "document" ? item.file.mime : "").yieldToPlayer;
  const player = useNativeGesture({ disallowInterruption: true });
  const waitFor = yieldToPlayer ? [player] : undefined;

  const swipe = usePanGesture({
    requireToFail: waitFor,
    activeOffsetX: [-24, 24],
    failOffsetY: [-18, 18],
    maxPointers: 1,
    onDeactivate: (e) => {
      "worklet";
      scheduleOnRN(swiped, e.translationX, e.translationY, e.velocityX);
    },
  });

  // one tap on the stage hides the bars and the dots (and the status bar), the next brings them back, as Google Drive's does
  const tapped = () => setHidden((h) => !h);
  const stageTap = useTapGesture({
    requireToFail: waitFor,
    maxDistance: 10,
    onActivate: () => {
      "worklet";
      scheduleOnRN(tapped);
    },
  });
  const stageGesture = useSimultaneousGestures(swipe, stageTap);

  // the web: the arrow keys step, `i` shows or hides Details, Escape puts Details away and then goes back
  useEffect(() => {
    if (Platform.OS !== "web") return;
    // the More menu or Delete forever up: its keys are its own (Escape closes it alone; arrows never switch the file behind it)
    if (menu || forever) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        tag === "IFRAME" ||
        (e.target as HTMLElement | null)?.isContentEditable ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      )
        return;
      // a key pressed on a control (a bar button, a menu row) is the control's: only the stage is the preview's own
      // the tile still focused under the preview (the Drive's) is not a control of the preview's: its arrows step the files
      if (keyIsAControls(e, isTile)) return;
      if (e.key === "ArrowLeft") stepRef.current(-1);
      else if (e.key === "ArrowRight") stepRef.current(1);
      else if (e.key === "i") setOpen((o) => !o);
      else if (e.key === "Escape") {
        e.preventDefault();
        if (open) setOpen(false);
        else back();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, back, menu, forever]);

  const share = async () => {
    if (busy) return;
    setBusy("share");
    if ((await shareItem(item, scheme)) === "failed") setNote(t`Couldn’t share it. Try again.`);
    setBusy(null);
  };
  const save = async () => {
    if (busy) return;
    setBusy("save");
    const r = await saveToFiles(item, scheme);
    if (r.kind === "saved") haptic("success");
    const line = savedLine(r);
    if (line) setNote(line);
    setBusy(null);
  };

  const folderOf = item.remote?.app;
  const musicOn = useAppsRecord().added("music");
  const sendToMusic = () => {
    const chat = liveChat()?.chat;
    const id = item.remote?.id;
    if (!chat?.takesMusic || id === undefined) return;
    setNote(t`Adding ${item.title} to Music`);
    void addToMusic(chat, id).then((answer) => setNote(addToMusicWords(item.title, answer)));
  };
  const parts = chromeParts(hidden, open || menu);
  const shown = parts.rest;
  // the bar and the dots are laid over the stage, which never reads `hidden`: nothing moves when they fade
  const fade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    Animated.timing(fade, { toValue: shown ? 1 : 0, duration: 160, useNativeDriver: true }).start();
  }, [shown, fade]);
  // taken once: the status bar hiding changes the inset the window reports
  const top = useRef(initialWindowMetrics?.insets.top ?? insets.top).current;
  const barH = top + 60;
  const dotsH = insets.bottom + 28;
  const copy = async () => {
    const chat = liveChat()?.chat;
    const id = item.remote?.id;
    if (!chat || id === undefined || copying) return;
    setCopying(true);
    const answer = await fileCopy(chat, id);
    setCopying(false);
    setNote(answer === "done" ? t`Saved a copy to your Drive.` : answer === "full" ? (storageWords("drive_full") ?? "") : t`Couldn’t save a copy.`);
  };
  // a Where row opens that folder in the Drive
  const goWhere = (folder: string | null) => {
    setOpen(false);
    router.dismissTo(folder === null ? "/drive" : { pathname: "/drive", params: { folder } });
  };

  const details = (
    <FileDetails
      item={item}
      tree={tree}
      now={now}
      appName={folderOf === undefined ? undefined : appName(folderOf)}
      copying={copying}
      onCopy={() => void copy()}
      onGo={goWhere}
    />
  );

  // a picture kept as a file (a JPEG in Files) is shown as a photo is, on the stage itself, not on a paper card
  const card = frame === "card";
  const viewerW = Math.max(240, Math.min(stageW - 32, card ? 640 : 900));
  const isVideo = yieldToPlayer;
  const photoMax = height - insets.top - insets.bottom - 200;
  return (
    <View style={[styles.fill, { backgroundColor: STAGE }, wide && styles.row]} onLayout={(e) => setBox(e.nativeEvent.layout)}>
      <View style={styles.fill}>
        <View style={[styles.bar, { paddingTop: top + 8 }]} pointerEvents="box-none">
          <View style={styles.closeDisc}>
            <Animated.View style={[styles.closeBacking, { opacity: fade.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) }]} pointerEvents="none" />
            <Tool ios="xmark" web="close" label={t`Close`} hint={t`Goes back to your Drive`} onPress={back} />
          </View>
          <Animated.View style={[styles.barRest, { opacity: fade }]} pointerEvents={shown ? "auto" : "none"}>
            <View style={styles.fill}>
              <Text variant="headline" numberOfLines={1} accessibilityRole="header" style={{ color: INK }}>
                {item.title}
              </Text>
              {near.count > 1 ? (
                <Text variant="footnote" numberOfLines={1} style={{ color: INK_SOFT }}>
                  {placeWords(near, tree)}
                </Text>
              ) : null}
            </View>
            {item.kind === "link" ? (
              <Tool ios="arrow.up.forward.app" web="open_in_new" label={t`Open ${item.link.domain}`} onPress={() => void openSystem(item.link.url)} />
            ) : null}
            {canShare(item) ? (
              <Tool
                ios="square.and.arrow.up"
                web="ios_share"
                label={t`Share`}
                hint={t`Opens the share sheet for this file`}
                busy={busy === "share"}
                onPress={share}
              />
            ) : null}
            {canSave(item) ? (
              <Tool
                ios="arrow.down.to.line"
                web="download"
                label={saveLabel()}
                hint={t`Saves a copy of this file to your device`}
                busy={busy === "save"}
                onPress={save}
              />
            ) : null}
            <Tool ios="ellipsis" web="more_horiz" label={t`More`} hint={t`Details`} active={open || menu} onPress={() => setMenu(true)} />
          </Animated.View>
        </View>
        <GestureDetector gesture={stageGesture}>
          <View style={StyleSheet.absoluteFill}>
            <ScrollView
              ref={scroller}
              style={styles.fill}
              contentContainerStyle={[styles.stage, { paddingTop: barH + 4, paddingBottom: dotsH }]}
              showsVerticalScrollIndicator={false}
            >
              {card ? (
                <View style={[styles.card, { width: viewerW, backgroundColor: colors.bg.surface }]}>
                  <Viewer key={item.id} item={item} width={viewerW - 24} now={now} compact={false} scroller={scroller} />
                </View>
              ) : (
                <Viewer
                  key={item.id}
                  item={item}
                  width={isVideo ? viewerW : Math.min(viewerW, Math.max(240, photoMax))}
                  now={now}
                  zoom={zoom}
                  scroller={scroller}
                  onZoomed={setZoomed}
                  player={isVideo ? player : undefined}
                />
              )}
            </ScrollView>
            {(wide || Platform.OS === "web") && near.prev !== undefined ? <Step side="start" label={t`Previous file`} onPress={() => step(-1)} /> : null}
            {(wide || Platform.OS === "web") && near.next !== undefined ? <Step side="end" label={t`Next file`} onPress={() => step(1)} /> : null}
          </View>
        </GestureDetector>
        <Animated.View style={[styles.dotsWrap, { opacity: fade }]} pointerEvents="none">
          <Dots at={near.at} count={near.count} bottom={insets.bottom + 12} />
        </Animated.View>
      </View>
      {panel ? (
        // beside the dark stage, on its own ground: a floating layer's (FloatScope), so on the sky or a picture, where the page's canvas is clear and
        // the stage showed through it, its words still have the ground they are drawn for
        <FloatScope>
          <WidePanel top={insets.top + 16}>{details}</WidePanel>
        </FloatScope>
      ) : null}
      {open && !wide ? <DetailsSheet onDismiss={() => setOpen(false)}>{details}</DetailsSheet> : null}
      {menu ? (
        <DetailSheet label={t`More`} onDismiss={() => setMenu(false)} maxWidth={420} avoidKeyboard={false}>
          <View style={styles.menu}>
            {moreActions(item, canWriteDrive(), musicOn && isSong(item) && liveChat()?.chat.takesMusic === true, useLibrary.getState().docTrash()).map(
              (action) => {
                const words = {
                  details: open ? t`Hide details` : t`Details`,
                  music: t`Add to Music`,
                  trash: t`Move to Trash`,
                  restore: t`Restore`,
                  forever: t`Delete forever`,
                }[action];
                const press = () => {
                  setMenu(false);
                  if (action === "details") setOpen((o) => !o);
                  else if (action === "music") sendToMusic();
                  else if (action === "trash") onTrash?.();
                  else if (action === "restore") onRestore?.();
                  else setForever(true);
                };
                return (
                  <PressableScale
                    key={action}
                    accessibilityRole="button"
                    accessibilityLabel={words}
                    testID={`more-${action}`}
                    onPress={press}
                    style={styles.menuRow}
                  >
                    <Text variant="body" color={action === "forever" || action === "trash" ? "danger" : undefined}>
                      {words}
                    </Text>
                  </PressableScale>
                );
              },
            )}
          </View>
        </DetailSheet>
      ) : null}
      {forever ? (
        <ForeverSheet
          title={t`Delete ${name} forever?`}
          label={t`Delete forever`}
          action={t`Delete ${name} forever`}
          onConfirm={() => onForever?.()}
          onDismiss={() => setForever(false)}
        />
      ) : null}
      <StatusBar style="light" hidden={!shown} />
      <Toast message={note} onDone={() => setNote(null)} bottom={insets.bottom + 12} />
    </View>
  );
}

function Tool({
  ios,
  web,
  label,
  hint,
  onPress,
  busy = false,
  active = false,
}: {
  ios: string;
  web: string;
  label: string;
  hint?: string;
  onPress: () => void;
  busy?: boolean;
  active?: boolean;
}) {
  return (
    <PressableScale
      onPress={onPress}
      disabled={busy}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityState={{ busy, selected: active }}
      style={[styles.tool, active && styles.toolOn, busy && styles.busy]}
    >
      <Glyph ios={ios} web={web} size={22} tint={INK} weight="regular" />
    </PressableScale>
  );
}

function Step({ side, label, onPress }: { side: "start" | "end"; label: string; onPress: () => void }) {
  return (
    <View pointerEvents="box-none" style={[styles.stepWrap, side === "start" ? { start: 16 } : { end: 16 }]}>
      <PressableScale onPress={onPress} pressScale="pressSmall" accessibilityRole="button" accessibilityLabel={label} style={styles.step}>
        <Glyph
          ios={side === "start" ? "chevron.left" : "chevron.right"}
          web={side === "start" ? "chevron_left" : "chevron_right"}
          size={24}
          tint={INK}
          weight="regular"
        />
      </PressableScale>
    </View>
  );
}

/** At most seven dots, the file's own among them, so twelve files do not draw a row across the screen. */
/** In the column under the file (not over it), so a tall card never runs behind them. */
function Dots({ at, count, bottom }: { at: number; count: number; bottom: number }) {
  if (count < 2) return null;
  const shown = Math.min(count, 7);
  const first = Math.max(0, Math.min(count - shown, at - 1 - Math.floor(shown / 2)));
  return (
    <View style={[styles.dots, { paddingBottom: bottom }]} aria-hidden pointerEvents="none">
      {Array.from({ length: shown }, (_, i) => (
        <View key={first + i} style={[styles.dot, { backgroundColor: first + i + 1 === at ? INK : DARK.text.disabled }]} />
      ))}
    </View>
  );
}

/** Details docked beside the file on a wide window, in the colours of the scope it is drawn in (FilePreview puts it in a floating one). */
function WidePanel({ top, children }: { top: number; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.panel, { backgroundColor: colors.bg.canvas, borderStartColor: colors.separator, paddingTop: top }]}>
      <ScrollView contentContainerStyle={styles.panelBody}>{children}</ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: { flexDirection: "row" },
  bar: {
    position: "absolute",
    top: 0,
    start: 0,
    end: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 8,
    paddingBottom: 8,
    zIndex: 2,
  },
  barRest: { flex: 1, flexDirection: "row", alignItems: "center", gap: 4 },
  closeDisc: { width: 44, height: 44 },
  closeBacking: { position: "absolute", width: 44, height: 44, borderRadius: 22, backgroundColor: "rgba(120,120,125,0.45)" },
  dotsWrap: { position: "absolute", bottom: 0, start: 0, end: 0 },
  tool: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  toolOn: { backgroundColor: DARK.border.default },
  busy: { opacity: 0.5 },
  menu: { gap: 6, paddingVertical: 4 },
  menuRow: { minHeight: 48, justifyContent: "center", paddingHorizontal: 4 },
  stage: { alignItems: "center", paddingVertical: 12, paddingHorizontal: 16, flexGrow: 1, justifyContent: "center" },
  card: { padding: 12, borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  stepWrap: { position: "absolute", top: 0, bottom: 0, justifyContent: "center" },
  step: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: DARK.border.default },
  dots: { flexDirection: "row", gap: 6, justifyContent: "center", paddingTop: 8 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  panel: { width: PANEL_W, borderStartWidth: StyleSheet.hairlineWidth },
  panelBody: { padding: 20, paddingBottom: 40 },
});
