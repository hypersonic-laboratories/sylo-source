/** The live view's peer connection on the web and in the desktop app: the browser's own WebRTC. */
import type { Peer, PeerFactory } from "@/core/browser/neko";

export const viewPeer: PeerFactory = ({ iceServers, iceTransportPolicy }) =>
  new RTCPeerConnection({
    iceServers: iceServers.map(({ urls, username, credential }) => ({ urls: [...urls], username, credential })),
    iceTransportPolicy,
  }) as unknown as Peer;

/** The web's `<video>` tells of its own first frame (StreamVideo.tsx), so the peer's stats aren't read for it. */
export const framesFromStats = false;
