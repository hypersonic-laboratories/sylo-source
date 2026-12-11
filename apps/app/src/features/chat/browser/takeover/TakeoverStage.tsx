// The takeover's picture: the box's whole Chrome window, edge to edge in its rounded frame, zoomed and panned by the person's fingers, with
// the pointer where they last touched. Nothing else is on it: no caption, no text box (which browser it is, and "Live", are the header's).

import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { KeptFrame } from "../../../../core/browser/last-frames";
import type { PeerStream } from "../../../../core/browser/neko";
import type { ViewState } from "../../../../core/browser/views";
import { radius } from "../../../../design";
import { Text } from "../../../../ui";
import { PreviewFill } from "../live/PreviewSkeleton";
import { StagePage } from "../live/StagePage";
import { StreamVideo } from "../live/StreamVideo";
import { useInputNote } from "../live/use-input-note";
import { STUCK_CONNECT_MS, useLongReconnect, useSlowConnect } from "../live/use-slow";
import {
  BIOMETRIC_KEY_WAIT_TEXT,
  BIOMETRIC_WAIT_TEXT,
  DEVICE_WAIT_TEXT,
  dimWords,
  HANDS_WATCH_LABEL,
  handsWaitText,
  hasFrame,
  isLive,
  needsCanReopen,
  needsPageText,
  pictureDim,
  QUEUED_WAIT_TEXT,
  REOPEN_TEXT,
  STUCK_CONNECT_TEXT,
  stagePicture,
  stageWait,
  takesTouches,
  unavailableText,
  viewOff,
  WATCH_AGAIN_TEXT,
  waitWords,
} from "../live/waiting";
import { InputLayer } from "./InputLayer";
import { PANEL, type PanelPalette } from "./TakeoverPanel";
import type { Takeover } from "./use-takeover";
import { toFrame } from "./viewport";

const CURSOR = 16;
/** What the stage says while the box takes the shape of the person's screen, the same words the header has for the moment. */
const TAKING_CONTROL_WAIT_TEXT = () => t`Taking control…`;

export function TakeoverStage({
  state,
  takeover,
  frame,
  driving,
  label,
  backdrop = "#000000",
  radius: corner = 28,
  sized = false,
  onWatch,
  onSwitch,
  otherTitle,
  queued,
  needsYou,
  needsWhat,
  onLive,
  onFramed,
  palette = PANEL,
  still: serverStill,
  kept,
}: {
  state: ViewState;
  takeover: Takeover;
  frame: { readonly width: number; readonly height: number; readonly fitHeight?: number };
  driving: boolean;
  label: string;
  /** What shows where the window doesn't reach (the bars of a window fitted whole). */
  backdrop?: string;
  /** The picture's corner radius. */
  radius?: number;
  /** The frame is the picture alone, at the `frame`'s size, centred in the panel it is in (no backdrop shows around it), not the area's whole. */
  sized?: boolean;
  /** Plays this task here when another screen took the stream (the lease, core/browser/views.ts). */
  onWatch?: () => void;
  /** Hands back the task in the person's hands on this screen and plays this one, taking it too when `take`: the idle stage's button while their hands are full. */
  onSwitch?: ((take: boolean) => void) | undefined;
  /** The title of the task in their hands that this one waits behind, for the words of that wait. */
  otherTitle?: string | undefined;
  /** The task is queued, waiting for a browser: its stage waits with it instead of saying the view isn't available. */
  queued?: boolean;
  /** The task waits on the person, not on a browser: the words its stage says instead of connecting ("{name} needs you"). */
  needsYou?: string | undefined;
  /** What it needs of the person, in a sentence, under that line. */
  needsWhat?: string | undefined;
  /** Told whether real video frames are on screen, for the header's "Live" marker (never drawn over the picture). */
  onLive?: (live: boolean) => void;
  /** Told whether a frame of the page is on screen (`hasFrame`), which Take control waits for. */
  onFramed?: (framed: boolean) => void;
  /** The colours the waiting words and pills are drawn in: the phone's dark ones, or the wide panel's (the chat's canvas). */
  palette?: PanelPalette;
  /**
   * The task's latest still of its page (features/sylo/taskThumbs.ts): shown where the stream's picture will be, under the words, while the first frame
   * is on its way, so the panel opens on the page and not on bones. Left out, the bones stand in.
   */
  still?: string | undefined;
  /**
   * The phone's own last frame of this task's stream (core/browser/last-frames.ts): what a view that was live and is reconnecting stands on, before any still.
   * Required, so no stage is drawn without it; the view's hook gives it (`useLiveView`).
   */
  kept: KeptFrame | undefined;
}) {
  useLanguageUpdates();
  const { view, scale, cursor } = takeover;
  // the one rule for what stands under the words (live/waiting.ts); the still stays under the playing video, which fades it out
  const picture = stagePicture(state, { kept, still: serverStill }, Date.now());
  const still = picture.kind === "kept" || picture.kind === "still" ? picture.uri : picture.kind === "video" ? serverStill : undefined;
  const { width: sw, height: sh } = state.screen;
  // The stream whose first frame the web's video showed; phones learn it from the view's state.
  const [played, setPlayed] = useState<PeerStream | undefined>(undefined);
  const waitNow = stageWait(state, played, queued === true, needsYou !== undefined);
  // a view with no picture after STUCK_CONNECT_MS is not left on "Connecting": it says so, and Watch again asks anew (the timer starts over on the press)
  const [attempt, setAttempt] = useState(0);
  const stuck = useSlowConnect(waitNow === "connecting", isLive(state, played), STUCK_CONNECT_MS, attempt);
  const wait: typeof waitNow = stuck ? "unavailable" : waitNow;
  // The stream is settling (core/browser/neko.ts, from the press on Take control): the video it has is of the old shape, so it is not drawn, and the page's still stands
  // in under the words, until a frame of the new shape has played or the stream's own ceiling passes. Never a frame the person could tap that is about to change.
  // The video reads `settling` alone, whatever the wait is (so not even the render the stage mounts in, before its own video has played, draws the old shape);
  // `wait` only picks the words over it.
  const veiled = state.stream !== undefined && state.settling === true;
  const reshaping = veiled && wait === undefined;
  const live = isLive(state, played);
  // a first frame that takes longer than usual says so, instead of "Connecting" for as long as it takes
  const slow = useSlowConnect(waitNow === "connecting", live);
  // a view that drops after it was live is reconnecting, and says so (and, after a while with the person's hold, that they still have control)
  const dim = pictureDim(state);
  const long = useLongReconnect(viewOff(state));
  // an input that did not land in the person's own Chrome says so for a moment, unless the page's own state (waiting, reconnecting) is already saying something
  const lost = useInputNote(state.input);
  useEffect(() => {
    onLive?.(live);
    // a stage that goes while live leaves no "Live" behind it
    return () => onLive?.(false);
  }, [live, onLive]);
  const framed = hasFrame(state, played);
  useEffect(() => {
    onFramed?.(framed);
    return () => onFramed?.(false);
  }, [framed, onFramed]);
  const at = cursor ? toFrame(frame, state.screen, view, cursor) : undefined;

  return (
    <View
      style={[
        styles.frame,
        sized ? { flexGrow: 0, flexShrink: 0, flexBasis: "auto", alignSelf: "center", width: frame.width, height: frame.height } : null,
        { backgroundColor: backdrop, borderRadius: corner },
      ]}
      accessible={!driving}
      accessibilityLabel={label}
    >
      {state.stream ? (
        <View style={{ position: "absolute", left: view.x, top: view.y, width: sw * scale, height: sh * scale, opacity: veiled ? 0 : 1 }}>
          <StreamVideo stream={state.stream} width={sw * scale} height={sh * scale} onFirstFrame={setPlayed} />
        </View>
      ) : null}
      <View style={{ position: "absolute", left: view.x, top: view.y, width: sw * scale, height: sh * scale }}>
        <StagePage state={state} kept={kept} still={serverStill} width={sw * scale} height={sh * scale} playing={wait === undefined && !reshaping} />
      </View>
      {dim !== undefined && wait === undefined ? (
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.waiting, { backgroundColor: "rgba(0,0,0,0.45)" }]}>
          <View style={[styles.pill, { backgroundColor: palette.pill }]}>
            <Text variant="subheadline" style={{ color: palette.dim }}>
              {dimWords(dim, state.holdsControl, long)}
            </Text>
          </View>
        </View>
      ) : null}
      {lost !== undefined && dim === undefined && wait === undefined ? (
        <View pointerEvents="none" style={styles.lost} accessibilityLiveRegion="polite">
          <View style={[styles.pill, { backgroundColor: palette.pill }]}>
            <Text variant="subheadline" align="center" style={{ color: palette.dim }}>
              {lost}
            </Text>
          </View>
        </View>
      ) : null}
      {driving && at ? (
        <View pointerEvents="none" style={[styles.cursor, { left: at.x - 2, top: at.y - 2 }]}>
          <View style={styles.cursorOuter} />
          <View style={styles.cursorInner} />
        </View>
      ) : null}
      {/* touches count only once neko has given this view the mouse (before that the box takes none of them), and only over a picture that is live: while the view
          reconnects or its pictures wait, the screen says so and takes no tap that would go nowhere, so a tap the person makes after it says Live is never lost */}
      {driving && takesTouches(state, played) ? <InputLayer takeover={takeover} /> : null}
      {reshaping ? (
        <View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, styles.waiting, { backgroundColor: still === undefined ? palette.body : "rgba(0,0,0,0.28)" }]}
        >
          <View style={[styles.pill, { backgroundColor: palette.pill }]}>
            <ActivityIndicator color={palette.dim} />
            <Text variant="subheadline" style={{ color: palette.dim }}>
              {TAKING_CONTROL_WAIT_TEXT()}
            </Text>
          </View>
        </View>
      ) : wait === "idle" ? (
        <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, styles.waiting, { backgroundColor: palette.body }]}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={state.blockedBy === "hands" ? HANDS_WATCH_LABEL() : t`Watch`}
            onPress={state.blockedBy === "hands" ? (onSwitch === undefined ? undefined : () => onSwitch(false)) : onWatch}
            hitSlop={12}
            style={[styles.pill, { backgroundColor: palette.pill }]}
          >
            <Text variant="subheadline" style={{ color: palette.dim }}>
              {state.blockedBy === "hands" ? HANDS_WATCH_LABEL() : t`Watch`}
            </Text>
          </Pressable>
          {state.blockedBy === "hands" ? (
            <Text variant="footnote" align="center" style={[{ color: palette.dim }, styles.reason]}>
              {handsWaitText(otherTitle)}
            </Text>
          ) : null}
        </View>
      ) : wait === "needs" && still !== undefined ? (
        // the task waits on the person and no picture of the browser is up: the page's latest still stays under what is needed, dimmed, never a bare dark panel
        <View
          pointerEvents={onWatch && needsCanReopen(state) ? "box-none" : "none"}
          style={[StyleSheet.absoluteFill, styles.waiting, { backgroundColor: "rgba(0,0,0,0.28)" }]}
        >
          <NeedsYou title={needsYou ?? ""} what={needsWhat} palette={palette} state={state} onReopen={onWatch} />
        </View>
      ) : (wait === "connecting" || wait === "queued") && still !== undefined ? (
        // the page's latest still is under the words, dimmed, until the first frame plays: the panel opens on the page, not on bones
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.waiting, { backgroundColor: "rgba(0,0,0,0.28)" }]}>
          <View style={[styles.pill, { backgroundColor: palette.pill }]}>
            <ActivityIndicator color={palette.dim} />
            <Text variant="subheadline" style={{ color: palette.dim }}>
              {wait === "queued" ? QUEUED_WAIT_TEXT() : waitWords(state, slow, long)}
            </Text>
          </View>
        </View>
      ) : wait === "connecting" || wait === "queued" ? (
        // no page to show yet: the bones of a browser, with the one light, and the words of what it waits for (never a black box and a spinner)
        <View style={[StyleSheet.absoluteFill, { backgroundColor: palette.body }]} pointerEvents="none">
          <PreviewFill onDark={palette.dark} size={frame} words={wait === "queued" ? QUEUED_WAIT_TEXT() : waitWords(state, slow, long)} />
        </View>
      ) : wait ? (
        <View
          pointerEvents={(wait === "unavailable" || (wait === "needs" && needsCanReopen(state))) && onWatch ? "box-none" : "none"}
          style={[StyleSheet.absoluteFill, styles.waiting, { backgroundColor: palette.body }]}
        >
          {wait === "needs" ? (
            <NeedsYou title={needsYou ?? ""} what={needsWhat} palette={palette} state={state} onReopen={onWatch} />
          ) : (
            <>
              {/* a task that waits on the person and whose view is gone still says what it asks: the reason and the way back come under it */}
              {wait === "unavailable" && needsYou !== undefined ? <NeedsYou title={needsYou} what={needsWhat} palette={palette} /> : null}
              <View style={[styles.pill, wait === "unavailable" && needsYou !== undefined ? styles.under : null, { backgroundColor: palette.pill }]}>
                <Text variant="subheadline" style={{ color: palette.dim }}>
                  {wait === "device"
                    ? DEVICE_WAIT_TEXT()
                    : wait === "biometric"
                      ? BIOMETRIC_WAIT_TEXT()
                      : wait === "biometric-key"
                        ? BIOMETRIC_KEY_WAIT_TEXT()
                        : stuck
                          ? STUCK_CONNECT_TEXT()
                          : unavailableText(state)}
                </Text>
              </View>
            </>
          )}
          {wait === "unavailable" && onWatch ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={WATCH_AGAIN_TEXT()}
              onPress={() => {
                setAttempt((n) => n + 1);
                onWatch();
              }}
              hitSlop={12}
              // the panel's own primary button (white on the dark panel): the pill's grey on grey was 1.1:1 against the body and 6:1 for its words
              style={[styles.pill, styles.again, { backgroundColor: palette.primary }]}
            >
              <Text variant="subheadline" style={{ color: palette.onPrimary, fontWeight: "600" }}>
                {WATCH_AGAIN_TEXT()}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * What the stage says while the task waits on the person and no browser is up to look at: "{name} needs you", under it what is needed, and, while the page
 * is not showing, the one thing to press: Reopen page, which opens the page the task was last on again (never a bare "needs you" with nothing to do).
 */
function NeedsYou({
  title,
  what,
  palette,
  state,
  onReopen,
}: {
  title: string;
  what: string | undefined;
  palette: PanelPalette;
  /** The view's state: what the page is doing under the ask. Left out, the ask stands alone (a view whose own words follow). */
  state?: ViewState;
  onReopen?: (() => void) | undefined;
}) {
  useLanguageUpdates();
  const reopen = state !== undefined && onReopen !== undefined && needsCanReopen(state);
  return (
    <>
      <View
        style={[styles.pill, styles.needs, { backgroundColor: palette.pill }]}
        accessible
        accessibilityLabel={what === undefined ? title : t`${title}. ${what}`}
      >
        <Text variant="subheadline" align="center" style={{ color: palette.dim, fontWeight: "600" }}>
          {title}
        </Text>
        {what !== undefined ? (
          <Text variant="footnote" align="center" style={{ color: palette.dim }}>
            {what}
          </Text>
        ) : null}
      </View>
      {state !== undefined ? (
        <Text variant="footnote" align="center" style={[{ color: palette.dim }, styles.reason]}>
          {needsPageText(state)}
        </Text>
      ) : null}
      {reopen ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={REOPEN_TEXT()}
          onPress={onReopen}
          hitSlop={12}
          // the panel's own primary button (white on the dark panel), as Watch again is
          style={[styles.pill, styles.again, { backgroundColor: palette.primary }]}
        >
          <Text variant="subheadline" style={{ color: palette.onPrimary, fontWeight: "600" }}>
            {REOPEN_TEXT()}
          </Text>
        </Pressable>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: "hidden", borderRadius: 28, borderCurve: "continuous" },
  waiting: { alignItems: "center", justifyContent: "center" },
  lost: { position: "absolute", left: 16, right: 16, bottom: 16, alignItems: "center" },
  reason: { marginTop: 12, paddingHorizontal: 24 },
  under: { marginTop: 12 },
  again: { marginTop: 12 },
  needs: { flexDirection: "column", gap: 4, borderRadius: 20, maxWidth: "86%", paddingVertical: 14 },
  pill: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 18, paddingVertical: 12, borderRadius: radius.full },
  // an arrow: a black triangle over a slightly larger white one
  cursor: { position: "absolute", width: CURSOR, height: CURSOR },
  cursorOuter: {
    position: "absolute",
    width: 0,
    height: 0,
    borderLeftWidth: 6,
    borderRightWidth: 6,
    borderBottomWidth: 15,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    borderBottomColor: "#FFFFFF",
    transform: [{ rotate: "-25deg" }],
  },
  cursorInner: {
    position: "absolute",
    left: 2,
    top: 4,
    width: 0,
    height: 0,
    borderLeftWidth: 4,
    borderRightWidth: 4,
    borderBottomWidth: 10,
    borderLeftColor: "transparent",
    borderRightColor: "transparent",
    borderBottomColor: "#111111",
    transform: [{ rotate: "-25deg" }],
  },
});
