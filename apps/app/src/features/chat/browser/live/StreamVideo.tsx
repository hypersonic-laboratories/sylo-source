/** The live picture on the web and in the desktop app: the stream in a `<video>`, muted, inline, playing as it comes. */
import { useEffect, useRef } from "react";

import type { PeerStream } from "@/core/browser/neko";
import { frameShown } from "@/core/browser/views";

export function StreamVideo({
  stream,
  width,
  height,
  onFirstFrame,
}: {
  stream: PeerStream;
  width: number;
  height: number;
  /** The stream's first frame is on screen: the stage's wait ends. */
  onFirstFrame: (stream: PeerStream) => void;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    // A remote stream exists before its first frame comes: `loadeddata` says the frame is there, `playing` that it plays.
    const shown = () => {
      onFirstFrame(stream);
      frameShown(stream);
    };
    video.addEventListener("loadeddata", shown);
    video.addEventListener("playing", shown);
    video.srcObject = stream as MediaStream;
    void video.play().catch(() => undefined);
    return () => {
      video.removeEventListener("loadeddata", shown);
      video.removeEventListener("playing", shown);
      video.srcObject = null;
    };
  }, [stream, onFirstFrame]);
  return <video ref={ref} autoPlay playsInline muted style={{ width, height, display: "block", objectFit: "fill", pointerEvents: "none" }} />;
}
