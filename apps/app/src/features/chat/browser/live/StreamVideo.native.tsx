/** The live picture on phones: react-native-webrtc's native video view, on the stream's URL. */
import { RTCView } from "react-native-webrtc";

import type { PeerStream } from "@/core/browser/neko";

/** `RTCView` tells of no frame: the view's state says when the first one was decoded (peer.native.ts), so `onFirstFrame` never runs here. */
export function StreamVideo({ stream, width, height }: { stream: PeerStream; width: number; height: number; onFirstFrame: (stream: PeerStream) => void }) {
  const url = stream.toURL?.();
  return url ? <RTCView streamURL={url} objectFit="cover" zOrder={0} style={{ width, height }} /> : null;
}
