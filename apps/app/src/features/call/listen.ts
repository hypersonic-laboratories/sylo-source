/**
 * Listening in on a call (client protocol, rules 721 and 722): the device takes the media server's offer through the relays it names,
 * TURN only as the browser view's stream does, answers with its own description, and plays both sides of the call. One way: nothing this
 * device has reaches the call. The relay's credential lives in this object and its peer alone, never in a log or storage.
 *
 *   const listener = new CallListener({ peer: viewPeer, play, answer: (listen, sdp) => chat.answerCallListen(listen, sdp), onState });
 *   await listener.offered(offer);   // from the session's `call_listen` event
 *   listener.close();                // the person stopped, the call ended, or the connection went
 *
 * The protocol carries one description each way and no candidates after it, so the answer goes once this side has gathered its relay
 * candidates, or after a short wait with those it has.
 */
import { t } from "@lingui/core/macro";
import type { CallListenOffer } from "@sylo/protocol/client/call-held";

/** A remote stream as the platform hands it over: an `<audio>` element plays it on the web; react-native-webrtc plays it on its own. */
export type ListenStream = unknown;

/** The part of an RTCPeerConnection listening uses: a browser's and react-native-webrtc's both have it. */
export interface ListenPeer {
  readonly connectionState: string;
  readonly iceGatheringState?: string;
  readonly localDescription: { readonly sdp?: string } | null;
  ontrack: ((event: { readonly track: { readonly kind: string }; readonly streams: readonly ListenStream[] }) => void) | null;
  onconnectionstatechange: ((event: unknown) => void) | null;
  onicegatheringstatechange?: ((event: unknown) => void) | null;
  setRemoteDescription(description: { type: "offer"; sdp: string }): Promise<void>;
  createAnswer(): Promise<{ type: string; sdp?: string }>;
  setLocalDescription(description: { type: string; sdp?: string }): Promise<void>;
  close(): void;
}

export type ListenPeerFactory = (config: { readonly iceServers: CallListenOffer["ice"]; readonly iceTransportPolicy: "relay" }) => ListenPeer;

/** Where a listen-in stands for the screen: its peer on its way, playing, or over (with why, when it failed). */
export type ListenPhase = { readonly kind: "connecting" } | { readonly kind: "on" } | { readonly kind: "off"; readonly problem?: string };

export interface ListenerOptions {
  readonly peer: ListenPeerFactory;
  /** Plays the call's audio; what it returns stops it. */
  readonly play: (stream: ListenStream) => () => void;
  /** Sends this device's description for the offer `listen` named. */
  readonly answer: (listen: string, sdp: string) => void;
  readonly onPhase: (phase: ListenPhase) => void;
  /** Runs `run` after `ms`; what it returns cancels it. */
  readonly later?: (ms: number, run: () => void) => () => void;
  /** How long to wait for this side's relay candidates before answering with those it has. */
  readonly gatherMs?: number;
}

const GATHER_MS = 3000;
export const noPeerWords = () => t`Couldn’t connect to the call’s audio.`;

const LATER = (ms: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

export class CallListener {
  readonly #options: ListenerOptions;
  readonly #later: (ms: number, run: () => void) => () => void;
  #peer: ListenPeer | undefined;
  #stop: (() => void) | undefined;
  #closed = false;

  constructor(options: ListenerOptions) {
    this.#options = options;
    this.#later = options.later ?? LATER;
  }

  /** Takes the offer: a peer through its relays alone, its answer once gathered, the audio once a track comes. */
  async offered(offer: CallListenOffer): Promise<void> {
    if (this.#closed) return;
    const peer = this.#options.peer({ iceServers: offer.ice, iceTransportPolicy: "relay" });
    this.#peer = peer;
    peer.ontrack = (event) => {
      const stream = event.streams[0];
      if (event.track.kind !== "audio" || stream === undefined || this.#peer !== peer) return;
      this.#stop?.();
      this.#stop = this.#options.play(stream);
      this.#options.onPhase({ kind: "on" });
    };
    peer.onconnectionstatechange = () => {
      if (this.#peer === peer && (peer.connectionState === "failed" || peer.connectionState === "closed")) this.#end(noPeerWords());
    };
    try {
      await peer.setRemoteDescription({ type: "offer", sdp: offer.sdp });
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      await this.#gathered(peer);
      const sdp = peer.localDescription?.sdp ?? answer.sdp;
      if (this.#peer !== peer || sdp === undefined) return;
      this.#options.answer(offer.listen, sdp);
    } catch {
      if (this.#peer === peer) this.#end(noPeerWords());
    }
  }

  /** Stops listening: the peer and the audio go. The server's end was told, or the person stopped. */
  close(problem?: string): void {
    this.#closed = true;
    this.#end(problem);
  }

  #end(problem?: string): void {
    const peer = this.#peer;
    this.#peer = undefined;
    this.#stop?.();
    this.#stop = undefined;
    if (peer !== undefined) {
      peer.ontrack = null;
      peer.onconnectionstatechange = null;
      peer.close();
    }
    this.#options.onPhase(problem === undefined ? { kind: "off" } : { kind: "off", problem });
  }

  #gathered(peer: ListenPeer): Promise<void> {
    if (peer.iceGatheringState === "complete" || peer.iceGatheringState === undefined) return Promise.resolve();
    return new Promise((resolve) => {
      const cancel = this.#later(this.#options.gatherMs ?? GATHER_MS, () => resolve());
      peer.onicegatheringstatechange = () => {
        if (peer.iceGatheringState === "complete") {
          cancel();
          resolve();
        }
      };
    });
  }
}

/** Why a listen-in ended, as the call screen says it (rule 722); nothing for the person's own stop or the call's end. */
export function listenEndLine(reason: "closed" | "ended" | "expired" | "unavailable"): string | undefined {
  return reason === "expired" || reason === "unavailable" ? t`Listening stopped. Try again.` : undefined;
}

/** Why a listen-in couldn't start, from the server's code (rule 708). */
export function listenRefusedLine(code: string | undefined): string {
  return code === "no_audio" ? t`This call keeps no audio to listen to.` : t`Couldn’t listen in right now.`;
}
