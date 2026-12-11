/**
 * StagePage: the one place that draws the page on a stage, for the card (LiveStage) and the full view (TakeoverStage) alike: the live picture of a view of
 * pictures (SealedPicture), the phone's kept frame of it, and the task's still. The stages keep their own boxes and words; nothing else draws the page.
 *
 * One rule, the one SealedPicture keeps for its own pictures: a layer of the page leaves the stage only once the layer replacing it has said it loaded (or
 * `SETTLE_MS` has passed). So the stage never shows black with only its words between two pictures of the page:
 * - the still (the kept frame, else the server's still, `stagePicture`) lies under the live picture, mounted before it is needed and decoded by then; when its
 *   address changes the new one is laid over the old, which goes on the new one's load (pictureLayers.ts `followed`);
 * - when the view stops, the live picture stays (`frozen`) until the kept frame under it has loaded, never for a still or nothing (waiting.ts `liveLayer`);
 * - on the way back the kept frame stays under the new picture, which covers it once drawn.
 * A stream's video (boxes older than minor 36) is the stage's own; its still lies over it and fades out when its first frame has played, as before.
 *
 * It also tells the stage mark (`stage:<what is drawn>`), content-free, on every change and again when the phase or the reconnecting state changes and
 * when the app comes to the front, so the first line after the person is back always prints.
 */

import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { StyleSheet } from "react-native";
import Animated from "react-native-reanimated";
import type { KeptFrame } from "@/core/browser/last-frames";
import { liveTrace } from "@/core/browser/live-trace";
import type { PictureSlot } from "@/core/browser/picture-slot";
import type { Picture } from "@/core/browser/sealed";
import type { ViewState } from "@/core/browser/views";
import { cssEase, duration, ms, useReducedMotion } from "@/design";
import { StillImage } from "@/features/sylo/StillImage";
import { drawn, followed, type Layer, mounted, SETTLE_MS, type Stack } from "./pictureLayers";
import { SealedPicture } from "./SealedPicture";
import { useAppInFront } from "./use-live";
import { liveLayer, pictureLabel, picturePlays, stagePicture } from "./waiting";

/** How long the still takes to fade out over the playing stream. */
export const STILL_FADE_MS = duration.fast;

/** What the stage has drawn of the page, for its mark. */
type Drawn = "live" | "frozen" | "kept" | "still" | "none";

const NOTHING: Stack<string> = { shown: null, loading: null, waiting: null };

/**
 * The layers of the still under the page: the address it should be (`want`, from `stagePicture`) laid over the one on screen, which goes when the new one has
 * loaded. Kept in state and brought up to date during the render (not in an effect), so the render that wants a new address is the render that mounts it.
 */
function useStillLayers(want: string | undefined): {
  readonly layers: Layer<string>[];
  readonly shown: string | undefined;
  readonly onLoad: (n: number) => void;
} {
  const [held, setHeld] = useState(() => ({ n: 1, stack: followed(NOTHING, want, 1) }));
  const next = followed(held.stack, want, held.n + 1);
  let current = held;
  if (next !== held.stack) {
    current = { n: held.n + 1, stack: next };
    setHeld(current);
  }
  const onLoad = useCallback(
    (n: number) =>
      setHeld((was) => {
        const stack = drawn(was.stack, n);
        return stack === was.stack ? was : { n: was.n, stack };
      }),
    [],
  );
  // an address the phone never says it decoded is drawn after `SETTLE_MS`, so the stage always moves on (as SealedPicture's pictures)
  const decoding = current.stack.loading?.n;
  useEffect(() => {
    if (decoding === undefined) {
      return;
    }
    const timer = setTimeout(() => onLoad(decoding), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [decoding, onLoad]);
  return { layers: mounted(current.stack), shown: current.stack.shown?.picture, onLoad };
}

export function StagePage({
  state,
  kept,
  still,
  width,
  height,
  playing,
}: {
  state: ViewState;
  /** The phone's own last frame of this task's stream (core/browser/last-frames.ts): what a view that was live and is lost stands on, before any still. Given by the view's hook. */
  kept: KeptFrame | undefined;
  /** The task's latest still of its page (features/sylo/taskThumbs.ts): the fallback under the kept frame. */
  still: string | undefined;
  /** The page's box: the live picture and the still fill it from its top left. */
  width: number;
  height: number;
  /** The stage is past its waits, so a stream's first frame has played: its still fades out over it. A view of pictures keeps its still under the picture. */
  playing: boolean;
}) {
  const front = useAppInFront();
  const now = Date.now();
  // the one rule for what stands under the words (waiting.ts); the still stays under the playing video, which fades it out
  const picture = stagePicture(state, { kept, still }, now);
  const uri = picture.kind === "kept" || picture.kind === "still" ? picture.uri : picture.kind === "video" ? still : undefined;
  const under = useStillLayers(uri);
  const plays = picturePlays(state) && state.picture !== undefined;
  // the last live picture and its slot, for the moment after the view stops (the state clears them)
  const last = useRef<{ readonly picture: Picture; readonly slot: PictureSlot | undefined } | undefined>(undefined);
  if (plays && state.picture !== undefined) {
    last.current = { picture: state.picture, slot: state.pictures };
  }
  // when the pictures stopped (or began), for the hold's end
  const [edge, setEdge] = useState({ plays, at: now });
  let since = edge.at;
  if (edge.plays !== plays) {
    since = now;
    setEdge({ plays, at: now });
  }
  // the live picture is on screen (SealedPicture's word): what the hold needs to have anything to keep
  const [liveShown, setLiveShown] = useState(false);
  const layer = liveLayer({ plays, drawn: liveShown, next: picture.kind, nextLoaded: uri !== undefined && under.shown === uri, since, now });
  const sealed = plays && state.picture !== undefined ? { picture: state.picture, slot: state.pictures } : layer === "frozen" ? last.current : undefined;
  // the hold ends by the clock when the kept frame never says it loaded
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (layer !== "frozen") {
      return;
    }
    const timer = setTimeout(tick, Math.max(0, SETTLE_MS - (Date.now() - since)));
    return () => clearTimeout(timer);
  }, [layer, since]);

  const what: Drawn =
    picture.kind === "video" || (layer === "live" && liveShown)
      ? "live"
      : layer === "frozen"
        ? "frozen"
        : under.shown === undefined
          ? "none"
          : under.shown === kept?.uri
            ? "kept"
            : "still";
  // named when it changes and again when the view's phase or reconnecting state does and when the app is back in front: the trace of what a view drew on its way back
  useEffect(() => liveTrace(`stage:${what}`), [what, state.phase, state.reconnecting, front]);

  return (
    <>
      {under.layers.length > 0 ? (
        <Still layers={under.layers} onLoad={under.onLoad} width={width} height={height} fading={state.stream !== undefined && playing} />
      ) : null}
      {sealed ? (
        <SealedPicture
          picture={sealed.picture}
          slot={sealed.slot}
          label={pictureLabel(state)}
          width={width}
          height={height}
          onShown={setLiveShown}
          frozen={layer === "frozen"}
        />
      ) : null}
    </>
  );
}

/**
 * The still, the full size of the page's box and at the top of it: shown at once, so the box is never blank while the stream connects. Over a stream it fades out
 * when the stream's first frame plays (`fading`), then is taken away; under a view of pictures it stays, covered. Its layers (two while one replaces another)
 * are the stack's (`useStillLayers`).
 */
function Still({
  layers,
  onLoad,
  width,
  height,
  fading,
}: {
  layers: Layer<string>[];
  onLoad: (n: number) => void;
  width: number;
  height: number;
  fading: boolean;
}) {
  const reduced = useReducedMotion();
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!fading) {
      setGone(false);
      return;
    }
    const timer = setTimeout(() => setGone(true), reduced ? 0 : ms(STILL_FADE_MS) + 50);
    return () => clearTimeout(timer);
  }, [fading, reduced]);
  if (gone) {
    return null;
  }
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.still,
        { width, height, opacity: fading ? 0 : 1 },
        reduced ? null : ({ transitionProperty: "opacity", transitionDuration: ms(STILL_FADE_MS), transitionTimingFunction: cssEase.out } as object),
      ]}
    >
      {layers.map((each) => (
        <StillImage key={each.n} uri={each.picture} onLoad={() => onLoad(each.n)} />
      ))}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  still: { position: "absolute", top: 0, alignSelf: "center" },
});
