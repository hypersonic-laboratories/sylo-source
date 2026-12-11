/**
 * The picture of a task in the person's own Chrome: the page's latest sealed frame, drawn to the width the stage gives it.
 *
 * A picture is never swapped in place. An `Image` whose source changes goes blank (the stage's black) until the new picture has been decoded, and a page that
 * is loading sends many in a second: that was the flicker between black and the page. So each picture is laid over the last, which stays beneath it (an
 * `Image` draws nothing until it has loaded, so the one beneath shows through), and the one beneath goes when the new one says it has loaded, which is when
 * the phone has decoded it. One is decoded at a time (pictureLayers.ts): how long that takes is the phone's, a slow one is waited for, and the newest picture
 * that came meanwhile is next, so what was on screen stays until its replacement is, and the stage keeps up with a stream the phone can't.
 *
 * A picture is drawn whole the moment it has loaded: Android's `Image` fades each new picture in over 300 ms unless told not to, and the one beneath goes when
 * the new one loads, so a page that changes faster than that was only ever seen part of the way through a fade over the stage's black: a dark, nearly flat
 * stage for as long as the page kept changing (`fadeDuration={0}`).
 *
 * Nothing here waits on the phone for good. A picture that has not said it loaded `SETTLE_MS` after it began is drawn anyway; one the phone could not decode
 * goes and the one on screen stays; a picture that is the same as the one on screen is not drawn again; a stage that has drawn nothing new for `STALL_MS`
 * while newer pictures are there begins again from the newest; and a new view (the slot's `view`) begins the stage again from its own pictures.
 */

import { t } from "@lingui/core/macro";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { memo, useCallback, useEffect, useReducer, useRef } from "react";
import { Image, View } from "react-native";
import type { PictureSlot } from "@/core/browser/picture-slot";
import type { Picture } from "@/core/browser/sealed";

import { arrived, begun, drawn, failed, mounted, restarted, SETTLE_MS, type Stack, type Layer as Stacked } from "./pictureLayers";

export { SETTLE_MS };

/**
 * How long a stage may go without drawing a picture while newer ones are there before it begins again from the newest: whatever left it waiting (a word
 * from the phone that never came, a layer lost to a remount), the stage heals on its own. Longer than `SETTLE_MS`, which is the usual way it moves on.
 */
export const STALL_MS = 4000;

/** A data URI for the JPEG, which `Image` takes on the web and on phones. */
export function dataUri(jpeg: Uint8Array): string {
  const base64 = encodeBase64url(jpeg).replace(/-/g, "+").replace(/_/g, "/");
  return `data:image/jpeg;base64,${base64}${"=".repeat((4 - (base64.length % 4)) % 4)}`;
}

/** Whether two pictures are the same JPEG: a page that has not changed is sent again as the same bytes, and there is nothing new to draw. */
export function samePicture(a: Picture, b: Picture): boolean {
  if (a === b) {
    return true;
  }
  if (a.jpeg.length !== b.jpeg.length || a.width !== b.width || a.height !== b.height) {
    return false;
  }
  for (let i = 0; i < a.jpeg.length; i++) {
    if (a.jpeg[i] !== b.jpeg[i]) {
      return false;
    }
  }
  return true;
}

/** One picture drawn over the whole stage; the data address is made once for each picture, however often the stage lays out. */
const Layer = memo(function Layer({
  picture,
  number,
  width,
  height,
  onLoad,
  onError,
}: {
  picture: Picture;
  number: number;
  width: number;
  height: number;
  onLoad: (number: number) => void;
  onError: (number: number) => void;
}) {
  return (
    <Image
      source={{ uri: dataUri(picture.jpeg) }}
      style={{ position: "absolute", top: 0, left: 0, width, height }}
      resizeMode="stretch"
      fadeDuration={0}
      onLoad={() => onLoad(number)}
      onError={() => onError(number)}
    />
  );
});

type Word =
  | { arrive: Stacked<Picture> }
  | { drawn: number }
  | { failed: number }
  /** a new view's first picture: nothing of the last view stays (`kept` false), or a stalled stage's newest, over what is on screen (`kept` true) */
  | { begin: Stacked<Picture>; kept: boolean };

function step(current: Stack<Picture>, word: Word): Stack<Picture> {
  if ("arrive" in word) {
    return arrived(current, word.arrive);
  }
  if ("drawn" in word) {
    return drawn(current, word.drawn);
  }
  if ("failed" in word) {
    return failed(current, word.failed);
  }
  return word.kept ? restarted(current, word.begin) : begun(word.begin);
}

export function SealedPicture({
  picture,
  slot,
  width,
  height,
  onShown,
  label = t`The page in your Chrome`,
  frozen = false,
}: {
  /** The picture to begin with, and the one a stage with no `slot` is given afresh each time it changes. */
  picture: Picture;
  /**
   * Where the newest picture of the view is (core/browser/picture-slot.ts). Given, a picture is asked for once the last is drawn, and the ones that came
   * meanwhile are never drawn: the stream may send many a second, and a stage that drew each was drawing faster than a phone can until React gave up.
   */
  slot?: PictureSlot;
  width: number;
  height: number;
  /** Told when a picture is on screen (drawn, or given time to be), and again with `false` when the stage goes: what stands under it can go once it is. */
  onShown?: (shown: boolean) => void;
  /** What the picture is called to a screen reader: the person's Chrome, or the cloud browser when the window has no live stream. */
  label?: string;
  /**
   * The view has stopped and the stage holds this picture a moment while what replaces it loads (StagePage.tsx, waiting.ts `liveLayer`): the stage keeps its
   * layers as drawn and takes nothing from the slot, which the end of the view has cleared. Given up, it takes the newest from the slot again.
   */
  frozen?: boolean;
}) {
  // Pictures are numbered here, in the order they arrive (the channel keeps its order): a view that begins again numbers its own from the start.
  const first = slot?.latest() ?? picture;
  const arrivals = useRef(1);
  const last = useRef(first);
  const view = useRef(slot?.view());
  const [stack, move] = useReducer(step, undefined, () => begun({ n: 1, picture: first }));
  const onLoad = useCallback((number: number) => move({ drawn: number }), []);
  const onError = useCallback((number: number) => move({ failed: number }), []);
  // A picture that has not said it loaded is drawn after `SETTLE_MS`, so the stage always moves on: the timer runs for the one being decoded.
  const decoding = stack.loading?.n;
  useEffect(() => {
    if (decoding === undefined) {
      return;
    }
    const timer = setTimeout(() => move({ drawn: decoding }), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [decoding]);
  useEffect(() => {
    // (a stage with a slot has the newest from it: the picture it was given is only the one it began with)
    if (slot !== undefined || last.current === picture) {
      return;
    }
    const same = samePicture(picture, last.current);
    last.current = picture;
    if (same) {
      return;
    }
    arrivals.current += 1;
    move({ arrive: { n: arrivals.current, picture } });
  }, [picture, slot]);
  // The stage begins again from the slot's newest picture: a new view's first, or the newest of this one when the stage stalled.
  const restart = useCallback(
    (kept: boolean) => {
      const newest = slot?.latest();
      view.current = slot?.view();
      if (newest === undefined) {
        return;
      }
      last.current = newest;
      arrivals.current += 1;
      move({ begin: { n: arrivals.current, picture: newest }, kept });
    },
    [slot],
  );
  // From the slot the newest picture is taken when none is being decoded (a decode is the phone's own pace): the pictures that came meanwhile are passed over.
  const decodingNow = useRef(true);
  const frozenNow = useRef(frozen);
  frozenNow.current = frozen;
  const take = useCallback(() => {
    if (frozenNow.current) {
      return;
    }
    if (slot !== undefined && slot.view() !== view.current) {
      // the view this stage was drawing ended and another began: none of its layers belong on this one's stage
      restart(false);
      return;
    }
    const newest = slot?.latest();
    if (newest === undefined || newest === last.current) {
      return;
    }
    const same = samePicture(newest, last.current);
    last.current = newest;
    if (same) {
      // the page sent what is already there: nothing to decode, and no `Image` of an address already drawn that might never say it loaded again
      return;
    }
    arrivals.current += 1;
    move({ arrive: { n: arrivals.current, picture: newest } });
  }, [slot, restart]);
  // a stage given its slot back takes the newest picture at once (the ones that came while it was frozen were not taken)
  useEffect(() => {
    if (!frozen) {
      take();
    }
  }, [frozen, take]);
  const idle = stack.loading === null;
  useEffect(() => {
    decodingNow.current = !idle;
    if (idle) {
      take();
    }
  }, [idle, take]);
  useEffect(
    () =>
      slot?.subscribe(() => {
        if (!decodingNow.current || slot.view() !== view.current) {
          take();
        }
      }),
    [slot, take],
  );
  // The stage's own watch: nothing drawn for `STALL_MS` (and the size it draws at unchanged) while a newer picture than the one on screen is there, and it
  // begins again from that one. A stage that is up to date has nothing to heal and is left alone.
  const shownLayer = stack.shown;
  useEffect(() => {
    if (slot === undefined || frozen) {
      return;
    }
    const timer = setTimeout(() => {
      const newest = slot.latest();
      if (newest !== undefined && !(shownLayer !== null && samePicture(newest, shownLayer.picture))) {
        restart(true);
      }
    }, STALL_MS);
    return () => clearTimeout(timer);
    // (re-armed by each picture drawn or begun, and by a new size: a stage laid out again is given its full time)
  }, [slot, frozen, shownLayer, decoding, width, height, restart]);
  const onScreen = stack.shown !== null;
  useEffect(() => {
    onShown?.(onScreen);
    return () => onShown?.(false);
  }, [onScreen, onShown]);
  return (
    <View style={{ width, height }} accessible accessibilityLabel={label}>
      {mounted(stack).map((each) => (
        <Layer key={each.n} picture={each.picture} number={each.n} width={width} height={height} onLoad={onLoad} onError={onError} />
      ))}
    </View>
  );
}
