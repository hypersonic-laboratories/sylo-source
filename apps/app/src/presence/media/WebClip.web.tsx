/**
 * WebClip (web and the desktop app): one clip in a <video> of its own. Every animated avatar on the web and in the desktop shell plays
 * through it, so the rail's face, the chat's, Your Sylo's and the first-run hello share one path.
 *
 * Why not expo-video's shared player here: its web player keeps every <video> of one player in step (a play, a pause, a seek in one is
 * replayed on the others), so the rail's face and the header's, two views of one idle clip, fought each other: one sat paused on frame 0, the
 * other never loaded, and the page spent two cores undoing each other's events. The phones need the sharing (one decoder, frames in step);
 * a browser decodes a 100 px loop for a few percent of a core, so each view here has its own element and nothing to fight over.
 *
 * Why the bytes come through `fetch` as a blob: see ./clipAddress.ts (WKWebView, the desktop app's engine, will not play from a server with
 * no byte ranges, which is what the desktop app's own asset protocol is). A clip that cannot be fetched falls back to its own address.
 *
 * Why the muted, inline, autoplay attributes: browsers start a video by itself only when it is muted (the clips have no sound anyway) and,
 * in Safari, inline. `muted` is set on the element as well as the attribute: React's `muted` prop does not reach the attribute the engine
 * reads before it decides.
 *
 * Why a WebM beside the mp4: the Linux desktop app's web view (WebKitGTK) has no H.264 decoder in the AppImage (see tools/creature-media/webm.py), so there
 * the clip is its VP9 twin; every other engine keeps the mp4. The choice is the engine's (`playsH264`), and an mp4 an engine said it could play and could
 * not (a decode or "not supported" error, never a network one) moves that clip, and every later one, to its twin.
 *
 * A clear clip (`stacked`: colour on top, transparency below) plays in a <video> nobody sees and is drawn, frame by frame, into a canvas with
 * its halves put together (./stackedAlpha.web.ts), so the page behind the creature shows through.
 *
 * Reduce Motion is the caller's: it mounts a WebClip only while motion is allowed (FilmedCreature's `running`, SyloPresence's `live`, which folds in Reduce
 * Motion), and an unmounted clip is gone with its decoder. A hidden screen or a background tab is not unmounted: the browser suspends a hidden muted video itself.
 */
import { Asset } from "expo-asset";
import { useEffect, useRef, useState } from "react";
import { StyleSheet } from "react-native";

import { clipAddress, h264Failed, playsH264, twinOf } from "./clipAddress";
import { drawStacked, everyFrame } from "./stackedAlpha.web";
import type { WebClipProps } from "./WebClip";

export type { WebClipProps } from "./WebClip";

const MEDIA_ERR_DECODE = 3;
const MEDIA_ERR_SRC_NOT_SUPPORTED = 4;
const FILL = { position: "absolute", top: 0, left: 0, width: "100%", height: "100%", objectFit: "cover", display: "block" } as const;
/** A stacked clip's <video>: decoding, never seen (its canvas is). Kept in the page and on screen: engines stop decoding a video that isn't. */
const UNSEEN = { position: "absolute", top: 0, left: 0, width: 1, height: 1, opacity: 0, pointerEvents: "none" } as const;

export function WebClip({ source, stacked = false, paused = false, loop, onReady, onEnd, style }: WebClipProps) {
  const [webm, setWebm] = useState(() => !playsH264() && twinOf(source) !== null);
  const twin = webm ? twinOf(source) : null;
  const isWebm = twin !== null;
  const uri = Asset.fromModule(twin ?? source).uri;
  const [address, setAddress] = useState<string | null>(null);
  const element = useRef<HTMLVideoElement | null>(null);
  const callbacks = useRef({ onReady, onEnd });
  callbacks.current = { onReady, onEnd };
  const ready = useRef(false);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);

  useEffect(() => {
    let live = true;
    ready.current = false;
    stop.current?.();
    stop.current = null;
    setAddress(null);
    void clipAddress(uri, isWebm ? "video/webm" : "video/mp4").then((a) => {
      if (live) setAddress(a);
    });
    return () => {
      live = false;
    };
  }, [uri, isWebm]);

  // a clip that is not playing a beat after its first frame (an engine that held the autoplay back) is started, unless it is held
  const held = useRef(paused);
  held.current = paused;
  const start = () => {
    const video = element.current;
    if (video !== null && !held.current && video.paused && !video.ended) void video.play().catch(() => undefined);
  };
  // held, then let go: it plays from where it waited (its first frame)
  useEffect(() => {
    const video = element.current;
    if (video === null) return;
    if (paused) video.pause();
    else if (video.paused && !video.ended) void video.play().catch(() => undefined);
  }, [paused]);

  // an mp4 the engine claimed and could not decode: its twin, here and for every clip after
  const failed = () => {
    const code = element.current?.error?.code;
    if (!webm && (code === MEDIA_ERR_DECODE || code === MEDIA_ERR_SRC_NOT_SUPPORTED) && twinOf(source) !== null) {
      h264Failed();
      setWebm(true);
    } else {
      callbacks.current.onEnd?.();
    }
  };

  if (address === null) return null;
  const video = (
    <video
      ref={(video) => {
        element.current = video;
        if (video !== null) {
          video.muted = true;
          video.defaultMuted = true;
        }
      }}
      src={address}
      // what it plays, for a test that watches the page (`idle`, `greeting`, `idle-to-working`): the file's own name, before its theme and hash
      data-clip={(uri.split("/").pop() ?? "").split(".")[0]}
      loop={loop}
      muted
      autoPlay={!paused}
      playsInline
      preload="auto"
      disablePictureInPicture
      disableRemotePlayback
      controls={false}
      tabIndex={-1}
      aria-hidden
      draggable={false}
      style={stacked ? UNSEEN : { ...FILL, ...(StyleSheet.flatten(style) as object | undefined), pointerEvents: "none" }}
      onLoadedData={() => {
        const video = element.current;
        if (stacked && video !== null && canvas.current !== null && stop.current === null) {
          const target = canvas.current;
          const draw = () => {
            if (drawStacked(video, target) && !ready.current) {
              ready.current = true;
              callbacks.current.onReady?.();
            }
          };
          draw();
          stop.current = everyFrame(video, draw);
        } else if (!stacked && !ready.current) {
          ready.current = true;
          callbacks.current.onReady?.();
        }
        start();
      }}
      onCanPlay={start}
      onEnded={() => callbacks.current.onEnd?.()}
      onError={failed}
    />
  );
  if (!stacked) return video;
  return (
    <>
      {video}
      <canvas ref={canvas} aria-hidden style={{ ...FILL, ...(StyleSheet.flatten(style) as object | undefined), pointerEvents: "none" }} />
    </>
  );
}
