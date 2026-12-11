/**
 * LiveStage: a real browser task's live picture, where the sample's page sketch goes: the box's screen, fit to the width (the chat card's
 * window and a closed browser's last look). Driving it is the takeover's (takeover/), which draws and handles its own.
 */

import { t } from "@lingui/core/macro";
import { type ReactNode, useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import type { KeptFrame } from "@/core/browser/last-frames";
import type { PeerStream } from "@/core/browser/neko";
import type { ViewState } from "@/core/browser/views";
import { useTheme } from "@/design";
import { StillImage } from "@/features/sylo/StillImage";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";
import { type ClosedPictures, type Picture, shownPicture } from "./closedPicture";
import { PreviewSkeleton, PreviewWords } from "./PreviewSkeleton";
import { StagePage } from "./StagePage";
import { StreamVideo } from "./StreamVideo";
import { STUCK_CONNECT_MS, useLongReconnect, useSlowConnect } from "./use-slow";
import {
  BIOMETRIC_KEY_WAIT_TEXT,
  BIOMETRIC_WAIT_TEXT,
  DEVICE_WAIT_TEXT,
  HANDS_WATCH_LABEL,
  HELD_WAIT_TEXT,
  handsWaitText,
  isLive,
  needsCanReopen,
  needsPageText,
  picturePlays,
  QUEUED_WAIT_TEXT,
  REOPEN_TEXT,
  STUCK_CONNECT_TEXT,
  type StageWait,
  stagePicture,
  stageWait,
  unavailableText,
  viewOff,
  WATCH_AGAIN_TEXT,
  waitWords,
  wordsShow,
} from "./waiting";

export type StageFit = "width" | "contain";

/** The wait a stage stands in: a closed browser's, else the view's. */
function waitOf(closed: boolean | undefined, state: ViewState, played: PeerStream | undefined, queued: boolean, needsYou: boolean) {
  return closed === true ? "closed" : stageWait(state, played, queued, needsYou);
}

export function LiveStage({
  state,
  width,
  height,
  crop,
  fit,
  label,
  closed,
  still,
  kept,
  pictures,
  loadedAt,
  onPictureLoaded,
  pending,
  mark,
  onWatch,
  onSwitch,
  otherTitle,
  reasonBelow,
  queued,
  needsYou,
  held,
  heldWords,
  onLive,
}: {
  state: ViewState;
  width: number;
  /** The frame's height: the page fits in it for `contain`, and only its top this tall is in view otherwise. */
  height?: number;
  /** Shows only the top of the page, this tall (the card's window). */
  crop?: number;
  fit: StageFit;
  label: string;
  /** The task's browser has closed: no stream is coming, so the box says so instead of connecting; with a `still` it shows the last page and says nothing (the screen's title does). */
  closed?: boolean;
  /**
   * The last still of this task's page (features/sylo/taskThumbs.ts), drawn dimmed under "Connecting to the browser…" until the first frame
   * plays and then faded out over it; none: the box is plain until the stream comes.
   */
  still?: string | undefined;
  /**
   * The phone's own last frame of this task's stream (core/browser/last-frames.ts): what a view that was live and is reconnecting stands on, before any still.
   * Required, so no stage is drawn without it; the view's hook gives it (`useLiveView`). A closed browser's stage ignores it (its pictures are drawn in the same box).
   */
  kept: KeptFrame | undefined;
  /**
   * A closed task's pictures (./closedPicture.ts): the box is laid out by the picture shown, at the width, so the whole page scrolls in the screen's
   * view; the small one stays until the full one has loaded (`loadedAt` is its `at`, told by `onPictureLoaded`). Says nothing: the title says it closed.
   */
  pictures?: ClosedPictures | undefined;
  loadedAt?: number | undefined;
  onPictureLoaded?: ((at: number) => void) | undefined;
  /** A closed task's page still is being asked for and none is held: the box stays plain with no words. */
  pending?: boolean | undefined;
  /** What stands in the box while it connects with no still to show (the site's mark): never a blank box. */
  mark?: ReactNode;
  /** Plays this task here while another one streams (the lease, core/browser/views.ts): the quiet Watch of an idle stage. */
  onWatch?: () => void;
  /**
   * Hands back the task that is in the person's hands on this screen and plays this one (`take`: and takes it): the idle stage's button while their hands are full,
   * where Watch alone could do nothing.
   */
  onSwitch?: ((take: boolean) => void) | undefined;
  /** The title of the task in the person's hands that this one waits behind (`state.blockedRun`), for the words of that wait. */
  otherTitle?: string | undefined;
  /** The caller says why the hands are full, and offers the way on, outside a box too small for the words (the task detail's frame): the box keeps neither. */
  reasonBelow?: boolean | undefined;
  /** The task is queued, waiting for a browser: its box waits with it instead of saying the view isn't available (the full view says the same). */
  queued?: boolean | undefined;
  /** The task waits on the person, not on a browser: the words its box says instead of connecting ("{name} needs you"); never a spinner. */
  needsYou?: string | undefined;
  /**
   * The view is held back for the person's press (a task in their own Chrome, watched sealed, which opens only on their press): no stream is
   * coming by itself, so the box says "Tap Watch to see this page" over the bones of a browser, or rests on its still. Never "Sealed", never a spinner.
   */
  held?: boolean | undefined;
  /** What a held box says in place of "Tap Watch to see this page.": a task in the person's own Chrome that this client cannot watch at all says where it runs. */
  heldWords?: string | undefined;
  /** Told whether real video frames are on screen (`isLive`), so the screen can draw its "Live" marker beside the picture, never over it. */
  onLive?: (live: boolean) => void;
}) {
  const { colors } = useTheme();
  const shown = closed === true && pictures !== undefined ? shownPicture(pictures, loadedAt) : undefined;
  const { width: sw, height: sh } = shown ? { width: shown.w, height: shown.h } : state.screen;
  const k = fit === "contain" && height ? Math.min(width / sw, height / sh) : width / sw;
  const vw = Math.max(0, sw * k);
  const vh = Math.max(0, sh * k);
  // The stream whose first frame the web's video showed; phones learn it from the view's state.
  const [played, setPlayed] = useState<PeerStream | undefined>(undefined);
  // held for a press: nothing is on its way, so there is nothing to connect to
  const holding = held === true && closed !== true && state.stream === undefined && !picturePlays(state);
  const waitNow = holding ? undefined : waitOf(closed, state, played, queued === true, needsYou !== undefined);
  // a view with no picture after STUCK_CONNECT_MS is not left on "Connecting": it says so, and the button asks again (the timer starts over on the press)
  const [attempt, setAttempt] = useState(0);
  const stuck = useSlowConnect(waitNow === "connecting", closed !== true && isLive(state, played), STUCK_CONNECT_MS, attempt);
  const wait: typeof waitNow = stuck ? "unavailable" : waitNow;
  const watchAgain =
    onWatch === undefined
      ? undefined
      : () => {
          setAttempt((n) => n + 1);
          onWatch();
        };
  // the one rule for what stands under the words (waiting.ts): the kept frame of a stream that was live, else the still, else the bones of a first start
  const keptHere = closed === true ? undefined : kept;
  const picture = stagePicture(state, { kept: keptHere, still }, Date.now());
  // (the still stays under the playing video, which fades it out)
  const under = picture.kind === "kept" || picture.kind === "still" ? picture.uri : picture.kind === "video" ? still : undefined;
  // nothing of the page to show yet and a first frame on its way (or held for a press): the box is the bones of a browser, filling the frame (a plain grey band in a black box says nothing)
  const preparing = (holding || wait === "connecting" || wait === "queued") && picture.kind === "placeholder" && shown === undefined && pending !== true;
  const boxH = crop ?? (preparing && height ? Math.max(vh, height) : fit === "contain" && height ? height : vh);
  const live = closed !== true && isLive(state, played);
  // a first frame that takes longer than usual says so, instead of "Connecting" for as long as it takes
  const slow = useSlowConnect(wait === "connecting", live);
  // a view that drops after it was live is reconnecting, and says so (and, after a while with the person's hold, that they still have control)
  const long = useLongReconnect(viewOff(state));
  useEffect(() => {
    onLive?.(live);
    // a stage that goes while live leaves no "Live" behind it
    return () => onLive?.(false);
  }, [live, onLive]);

  return (
    <View
      style={[styles.box, { width, height: boxH, backgroundColor: pending === true || preparing ? colors.bg.canvas : colors.bg.sunken }]}
      accessible
      accessibilityLabel={label}
    >
      <View style={{ width: vw, height: vh }}>
        {state.stream ? <StreamVideo stream={state.stream} width={vw} height={vh} onFirstFrame={setPlayed} /> : null}
        {shown && pictures ? <ClosedImages pictures={pictures} shown={shown} onLoaded={onPictureLoaded} /> : null}
        <StagePage state={state} kept={keptHere} still={still} width={vw} height={vh} playing={wait === undefined && !holding} />
      </View>
      {/* opaque under the bones: a stream with no frame yet is a black box, which must never show between them (the full view's backdrop does the same) */}
      {preparing ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: colors.bg.canvas }]} /> : null}
      {preparing ? <PreviewSkeleton width={width} height={boxH} /> : null}
      {preparing ? (
        <PreviewWords words={holding ? (heldWords ?? HELD_WAIT_TEXT()) : wait === "queued" ? QUEUED_WAIT_TEXT() : waitWords(state, slow, long)} height={boxH} />
      ) : null}
      {wait !== undefined && !preparing && wordsShow(wait, under !== undefined || shown !== undefined || pending === true) ? (
        <Waiting
          wait={wait}
          seen={Math.min(boxH, height ?? boxH)}
          dimmed={under !== undefined && (wait === "connecting" || wait === "idle" || wait === "queued")}
          mark={mark}
          onWatch={state.blockedBy === "hands" ? (onSwitch === undefined ? undefined : () => onSwitch(false)) : stuck ? watchAgain : onWatch}
          inHands={state.blockedBy === "hands"}
          otherTitle={otherTitle}
          reasonBelow={reasonBelow === true}
          unavailable={wait === "needs" ? (needsYou ?? "") : stuck ? STUCK_CONNECT_TEXT() : unavailableText(state)}
          // a task that waits on the person says what it asks even where its view is gone, and a page that is not showing has a button that opens it again
          ask={wait === "unavailable" ? needsYou : undefined}
          note={wait === "needs" ? needsPageText(state) : undefined}
          reopen={wait === "needs" && needsCanReopen(state)}
          connecting={waitWords(state, slow, long)}
        />
      ) : null}
    </View>
  );
}

/** Over the whole box until the first frame plays, its words in the part the person sees: the card's top, or the frame. */
function Waiting({
  wait,
  seen,
  dimmed,
  mark,
  onWatch,
  inHands,
  otherTitle,
  reasonBelow,
  unavailable,
  ask,
  note,
  reopen,
  connecting,
}: {
  wait: NonNullable<StageWait> | "closed";
  seen: number;
  dimmed: boolean;
  mark?: ReactNode;
  onWatch: (() => void) | undefined;
  inHands: boolean;
  otherTitle: string | undefined;
  reasonBelow: boolean;
  unavailable: string;
  /** What the task asks of the person, above the words of a view that is gone. */
  ask?: string | undefined;
  /** What a task that waits on the person says of its page, under its ask. */
  note?: string | undefined;
  /** The page is not showing and a press opens it again (the "needs you" box's button). */
  reopen?: boolean;
  /** What a box that connects says (`waitWords`). */
  connecting: string;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // another task streams: this one rests on its stage, and its Watch (when a screen can play it) takes the stream
  if (wait === "idle") {
    return (
      <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { backgroundColor: dimmed ? colors.bg.scrim : colors.bg.sunken }]}>
        <View style={[styles.waiting, { height: seen }]} pointerEvents="box-none">
          {dimmed ? null : mark}
          {onWatch && !(inHands && reasonBelow) ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={inHands ? HANDS_WATCH_LABEL() : t`Watch`}
              onPress={onWatch}
              hitSlop={12}
              style={[styles.watch, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}
            >
              <Text variant="footnote" style={styles.strong}>
                {inHands ? HANDS_WATCH_LABEL() : t`Watch`}
              </Text>
            </Pressable>
          ) : null}
          {inHands && !reasonBelow ? (
            // on its own surface: over a dimmed still the words would be as pale as the picture
            <View style={[styles.why, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}>
              <Text variant="footnote" color="secondary" align="center" maxFontSizeMultiplier={1.6}>
                {handsWaitText(otherTitle)}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    );
  }
  // a view that is gone, with a way to ask for it again: the words and the button take touches, the rest of the box none
  const again = (wait === "unavailable" || reopen === true) && onWatch !== undefined;
  // a frame too small for the site's mark, the ask and the words and the button together (the task sheet's): the button is what must show, so the mark and the
  // ask (which the sheet says above the frame) give way, and the words keep to two lines
  const tight = again && seen < TIGHT_BELOW;
  const lines = tight ? 2 : undefined;
  return (
    // over a still, the box is dimmed and the still shows through; otherwise it is plain
    <View pointerEvents={again ? "box-none" : "none"} style={[StyleSheet.absoluteFill, { backgroundColor: dimmed ? colors.bg.scrim : colors.bg.sunken }]}>
      <View style={[styles.waiting, tight ? styles.waitingTight : null, { height: seen }]}>
        {dimmed || tight ? null : mark}
        {ask === undefined || tight ? null : (
          <Text variant="footnote" color={dimmed ? undefined : "secondary"} align="center" style={[styles.strong, dimmed ? { color: ON_STILL } : null]}>
            {ask}
          </Text>
        )}
        {wait === "connecting" || wait === "queued" ? <ActivityIndicator color={dimmed ? ON_STILL : colors.text.tertiary} /> : null}
        {tight && wait === "needs" ? null : (
          <Text
            variant="footnote"
            color={dimmed ? undefined : "tertiary"}
            align="center"
            numberOfLines={lines}
            style={dimmed ? { color: ON_STILL } : undefined}
          >
            {wait === "connecting"
              ? connecting
              : wait === "queued"
                ? QUEUED_WAIT_TEXT()
                : wait === "closed"
                  ? t`The browser has closed.`
                  : wait === "device"
                    ? DEVICE_WAIT_TEXT()
                    : wait === "biometric"
                      ? BIOMETRIC_WAIT_TEXT()
                      : wait === "biometric-key"
                        ? BIOMETRIC_KEY_WAIT_TEXT()
                        : unavailable}
          </Text>
        )}
        {note === undefined ? null : (
          <Text
            variant="footnote"
            color={dimmed ? undefined : "tertiary"}
            align="center"
            numberOfLines={lines}
            style={dimmed ? { color: ON_STILL } : undefined}
          >
            {note}
          </Text>
        )}
        {again ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={reopen === true ? REOPEN_TEXT() : WATCH_AGAIN_TEXT()}
            onPress={onWatch}
            hitSlop={12}
            // the one thing to press in this box: solid, in the inverse pair (17:1 words, 15:1 against the box in light), where a surface pill on the sunken box was 1.1:1
            style={[styles.watch, { backgroundColor: colors.bg.inverse, borderColor: colors.bg.inverse }]}
          >
            <Text variant="footnote" color="inverse" style={styles.strong}>
              {reopen === true ? REOPEN_TEXT() : WATCH_AGAIN_TEXT()}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

/**
 * A closed task's page, filling the box (which is the shown picture's own shape): the small still under, the full one over it, kept hidden until it
 * has loaded so the swap is one frame with no empty box between.
 */
function ClosedImages({ pictures, shown, onLoaded }: { pictures: ClosedPictures; shown: Picture; onLoaded: ((at: number) => void) | undefined }) {
  const { full, small } = pictures;
  return (
    <>
      {small ? <StillImage uri={small.uri} /> : null}
      {full ? (
        <View style={[StyleSheet.absoluteFill, { opacity: full === shown ? 1 : 0 }]} pointerEvents="none">
          <StillImage uri={full.uri} onLoad={() => onLoaded?.(full.at)} />
        </View>
      ) : null}
    </>
  );
}

/** A frame shorter than this (pt) is the task sheet's: too small for the mark, the ask, the words and the button together. */
const TIGHT_BELOW = 180;

/** The words over a dimmed still: white, as on any picture. */
const ON_STILL = "#fff";

const styles = StyleSheet.create({
  box: { overflow: "hidden", alignItems: "center" },
  waiting: { alignItems: "center", justifyContent: "center", gap: 10, padding: 16 },
  waitingTight: { gap: 6, padding: 8 },
  watch: { paddingHorizontal: 16, paddingVertical: 8, borderRadius: 999, borderWidth: StyleSheet.hairlineWidth },
  strong: { fontWeight: "600" },
  why: { maxWidth: 280, paddingHorizontal: 14, paddingVertical: 8, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth },
});
