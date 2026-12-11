/**
 * The call's audio on phones: react-native-webrtc plays a remote audio track by itself, through the phone's speaker or what is connected,
 * so there is nothing to start; closing the peer stops it.
 */
import type { ListenStream } from "./listen";

export function playListen(_stream: ListenStream): () => void {
  return () => {};
}
