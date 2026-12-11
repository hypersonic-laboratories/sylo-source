/** The live view's peer connection on phones: react-native-webrtc, with the same interface as a browser's. */
import { RTCPeerConnection } from "react-native-webrtc";

import type { Peer, PeerFactory } from "@/core/browser/neko";

export const viewPeer: PeerFactory = ({ iceServers, iceTransportPolicy }) =>
  new RTCPeerConnection({
    iceServers: iceServers.map(({ urls, username, credential }) => ({ urls: [...urls], username, credential })),
    iceTransportPolicy,
  }) as unknown as Peer;

/**
 * `RTCView` tells of no frame, and a remote track's `unmute` only follows a `mute` (react-native-webrtc marks it muted after 3 s without
 * frames), so the first frame is told from the peer's stats: `framesDecoded` of its inbound video.
 */
export const framesFromStats = true;
