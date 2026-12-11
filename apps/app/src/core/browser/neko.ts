// A live view's stream: neko's own signalling on the view's connection at the edge's `/view` (the client protocol, rule 340), which your Sylo
// passes on unread, and a peer connection that reaches the box only through the relay the offer named (rule 339). The messages are neko's
// own client's, for the neko the box's image pins: JSON `{ event, payload }` on the socket, input as binary on the data channel neko opens.
// A window with no WebRTC (the Linux app's web view) asks the box for the screen as pictures instead (`pictures`, rule 126 of the browser-box spec): the
// box sends each as one binary JPEG message on this same socket, and the input goes back as neko's own JSON events on it, with no peer at all.
// The session, the token and the relay's credential live in this object alone, never in a log, an error or storage (rule 346).
import type { ViewOffer } from "@sylo/protocol/client/session";
import { controlEvent, positional } from "./input.ts";
import type { Picture } from "./sealed.ts";

export const VIEW_SUBPROTOCOL = "sylo.view";
const BEARER_PREFIX = "sylo.bearer.";
const VIEWER_PREFIX = "sylo.viewer.";
const OPEN = 1;
/** How often a peer that failed is asked for again before the stream gives up, and how long it waits between. */
const PEER_TRIES = 5;
const PEER_RETRY_MS = 1500;
/**
 * How often the peer's stats are read for the first decoded frame, and how many times before the picture shows anyway: a stream's first frame
 * comes within a second or two of its track, so the first reads are close together (a frame is not shown up to a quarter of a second late) and
 * the later ones, for a stream that is slow, are as far apart as they were.
 */
const FRAME_POLL_FAST_MS = 80;
const FRAME_POLLS_FAST = 12;
const FRAME_POLL_MS = 250;
const FRAME_POLLS = FRAME_POLLS_FAST + 40;
/** How long a view that asked for pictures waits for the first before it says the box sends none (an older box ignores the ask): a picture comes in a second or two. */
export const PICTURE_WAIT_MS = 10_000;
/**
 * How long the person's screen may wait for the shape it wants (from the moment the view is live with a settling begun), and how long the box may say nothing
 * at all about a shape it was asked for: the box's nearest mode may be the screen it has, which changes nothing and tells nothing. A reshape shows within
 * about half a second of the ask.
 */
export const RESHAPE_WAIT_MS = 1500;
const RESHAPE_SILENT_MS = 1000;
const RESHAPE_POLL_MS = 40;
/** The least a picture's shape must differ from the box's screen (the log of the ratio of their sides) for the box to be taken to change it: below it the nearest mode is the one it has. */
const RESHAPE_LOG_GAP = 0.08;
/** How near a decoded frame's shape must be to the screen's (the same measure) to be of it. */
const FRAME_SHAPE_LOG_GAP = 0.03;
/** The most a picture message may be, in bytes: what a WebSocket message at Cloudflare may be (1 MiB), which the box keeps under. */
const PICTURE_MAX_BYTES = 1024 * 1024;

/** The part of a WebSocket the stream uses: a browser's and React Native's both have it. */
export interface ViewSocket {
  readonly readyState: number;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { readonly data: unknown }) => void) | null;
  onclose: ((event: { readonly code: number }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  /** "arraybuffer" for a view that takes pictures: a browser's and React Native's both have it. */
  binaryType?: string;
  send(data: string): void;
  close(code?: number): void;
}
export type ViewSocketFactory = (url: string, protocols: string[]) => ViewSocket;

/**
 * A view's connection opened before its offer (capability `view_late_session`): `sylo.view` and the token alone, so the socket's setup runs while the offer
 * is on its way. The edge parks it, passing nothing, until the stream presents the offer's session as its first message (`NekoStream` with `early`).
 */
export function openEarlyView(socket: ViewSocketFactory, endpoint: { readonly url: string; readonly token: string }): ViewSocket {
  return socket(endpoint.url, [VIEW_SUBPROTOCOL, `${BEARER_PREFIX}${endpoint.token}`]);
}

/** The part of an RTCDataChannel the stream uses. */
export interface PeerChannel {
  readonly readyState: string;
  binaryType: string;
  send(data: ArrayBuffer): void;
}

/** A video stream as the platform's peer connection hands it over: `<video>` takes it on the web, `RTCView` its URL on phones. */
export interface PeerStream {
  // biome-ignore lint/style/useNamingConvention: react-native-webrtc's own method.
  toURL?(): string;
}

/** A peer's stats report: a browser's RTCStatsReport and react-native-webrtc's Map both walk their entries this way. */
export interface PeerStats {
  forEach(callback: (stat: unknown) => void): void;
}

/** An ICE candidate as the platform hands it over. */
export interface PeerCandidate {
  // biome-ignore lint/style/useNamingConvention: WebRTC's own method.
  toJSON(): unknown;
}

/** The part of an RTCPeerConnection the stream uses: a browser's and react-native-webrtc's both have it. */
export interface Peer {
  readonly connectionState: string;
  readonly remoteDescription: unknown;
  readonly localDescription: { readonly sdp?: string } | null;
  ontrack: ((event: { readonly track: { readonly kind: string }; readonly streams: readonly PeerStream[] }) => void) | null;
  ondatachannel: ((event: { readonly channel: PeerChannel }) => void) | null;
  onicecandidate: ((event: { readonly candidate: PeerCandidate | null }) => void) | null;
  onconnectionstatechange: ((event: unknown) => void) | null;
  setRemoteDescription(description: { type: "offer" | "answer"; sdp: string }): Promise<void>;
  createAnswer(): Promise<{ type: string; sdp?: string }>;
  setLocalDescription(description: { type: string; sdp?: string }): Promise<void>;
  addIceCandidate(candidate: unknown): Promise<void>;
  getStats?(): Promise<PeerStats>;
  close(): void;
}

/** A peer connection that gathers relay candidates alone, so the stream never comes straight from the box (rule 339). */
export type PeerFactory = (config: { readonly iceServers: ViewOffer["ice"]; readonly iceTransportPolicy: "relay" | "all" }) => Peer;

export type NekoPhase = "connecting" | "live" | "ended";
/** Why a stream ended: the view's connection closed, neko said so, or no peer could be had through the relay. */
export type NekoEnd = "closed" | "disconnected" | "no_peer";

export interface NekoEvents {
  phase(phase: NekoPhase, end?: NekoEnd): void;
  /** The view's socket to the edge opened (a mark for the speed of the preview). */
  socketOpen?(): void;
  /** A step of the way to the first frame (`neko:init`, `neko:provide`, `peer:connected`), named for the phone harness's trace; content-free. */
  mark?(name: string): void;
  stream(stream: PeerStream | undefined): void;
  /** The stream's first frame was decoded, as the peer's stats tell it: only with `framesFromStats`. */
  frame(): void;
  /**
   * Whether this view's session holds control in neko now (only then does neko take its input), and whether another session does: another of the
   * person's views is driving, which this one cannot hand back.
   */
  host(holds: boolean, elsewhere?: boolean): void;
  /**
   * The page as a picture, for a view that asked for pictures (`pictures`): one JPEG, with the box's screen size, which input is given in. The first
   * one makes the view live.
   */
  picture?(picture: Picture): void;
  /** A view that asked for pictures has had none for `PICTURE_WAIT_MS`: the box sends none (an older box), so no live view can be shown here. */
  noPictures?(): void;
  /** The box's screen, in its own pixels. */
  screen(size: { readonly width: number; readonly height: number }): void;
  /**
   * The stream is settling: the person wants the browser (or holds it) and its picture is not yet of the shape their screen asked for, so a tap now would land
   * on a frame about to change. No tap is taken and the old shape is not drawn. Told true once, from the press on Take control or the hold, and false once
   * a frame of the new shape has played, the box has shown it will not change, or `RESHAPE_WAIT_MS` has passed with the view live.
   */
  settling?(settling: boolean): void;
  /** Text copied in the page, which neko tells a session that holds control and may read the clipboard. */
  clipboard(text: string): void;
  /** Whether the page's focus is on a field that takes text, as the box says while this view holds control (`sylo/focus`, the browser-box spec, rule 127). */
  focus(focused: boolean): void;
}

export interface NekoOptions {
  /** The edge's `/view`, on the host the client connection reaches. */
  readonly url: string;
  /** The device's session token, as its client connection offers it. */
  readonly token: string;
  readonly offer: ViewOffer;
  readonly socket: ViewSocketFactory;
  /** The connection `openEarlyView` made for this view: the stream presents the offer's session on it instead of opening one with the session in its upgrade. */
  readonly early?: ViewSocket;
  readonly peer: PeerFactory;
  readonly events: NekoEvents;
  /** A local build reaching a box in Docker, which has no relay behind the edge's placeholder credential: any candidate, not relay alone. */
  readonly direct?: boolean;
  /** Tells of the first frame from the peer's stats: on phones, whose video view tells of none. The web's `<video>` tells its own. */
  readonly framesFromStats?: boolean;
  /**
   * This window has no WebRTC: the view asks the box for pictures (`sylo/pictures`) instead of a peer, takes them as binary messages on the socket and
   * drives the box with neko's JSON events on it. `peer` is never called.
   */
  readonly pictures?: boolean;
  /** The clock a picture is stamped with, which a test may give. */
  readonly now?: () => number;
  /** Runs `run` after `ms`; what it returns cancels it. */
  readonly later?: (ms: number, run: () => void) => () => void;
}

/** Whether a stats report counts a decoded frame of inbound video: the first frame of a stream a phone's video view tells nothing of. */
export function decodedVideo(report: PeerStats): boolean {
  let decoded = false;
  report.forEach((stat) => {
    const entry = record(stat);
    const video = entry.kind === "video" || entry.mediaType === "video";
    if (entry.type === "inbound-rtp" && video && typeof entry.framesDecoded === "number" && entry.framesDecoded > 0) {
      decoded = true;
    }
  });
  return decoded;
}

/**
 * Whether a stats report can say how many frames of inbound video were decoded: it has an inbound video entry that counts them. A report that can,
 * and counts none, is a stream with no picture yet (or none it can decode): the wait goes on over it, never a black box shown as if it played.
 */
export function countsFrames(report: PeerStats): boolean {
  let counts = false;
  report.forEach((stat) => {
    const entry = record(stat);
    const video = entry.kind === "video" || entry.mediaType === "video";
    if (entry.type === "inbound-rtp" && video && typeof entry.framesDecoded === "number") {
      counts = true;
    }
  });
  return counts;
}

/**
 * Whether an answer takes the offer's video: a video section with a port. A device with no decoder for the box's codec answers it with port 0 (the
 * section rejected), and then its stats have no inbound video to count frames with, and no frame will ever play.
 */
export function answerTakesVideo(sdp: string): boolean {
  return sdp.split(/\r?\n/).some((line) => line.startsWith("m=video ") && !line.startsWith("m=video 0 "));
}

/** How many frames of inbound video a stats report counts as decoded, for the log of a view that is driven: a count, nothing of the report is kept. */
export function decodedFrames(report: PeerStats): number {
  let frames = 0;
  report.forEach((stat) => {
    const entry = record(stat);
    const video = entry.kind === "video" || entry.mediaType === "video";
    if (entry.type === "inbound-rtp" && video && typeof entry.framesDecoded === "number") {
      frames += entry.framesDecoded;
    }
  });
  return frames;
}

/** The size of the newest frame of inbound video a stats report holds, in pixels: for telling whether the picture has the shape the screen has now. Nothing else of the report is kept. */
export function videoSize(report: PeerStats): { readonly width: number; readonly height: number } | undefined {
  let size: { readonly width: number; readonly height: number } | undefined;
  report.forEach((stat) => {
    const entry = record(stat);
    const video = entry.kind === "video" || entry.mediaType === "video";
    if (
      entry.type === "inbound-rtp" &&
      video &&
      typeof entry.frameWidth === "number" &&
      typeof entry.frameHeight === "number" &&
      entry.frameWidth > 0 &&
      entry.frameHeight > 0
    ) {
      size = { width: entry.frameWidth, height: entry.frameHeight };
    }
  });
  return size;
}

type Message = { readonly event: string; readonly payload: unknown };

/** The bytes of a binary message as a socket hands them over (an ArrayBuffer, or a view of one); undefined for anything else, a Blob or a string included. */
function bytesOf(data: unknown): Uint8Array | undefined {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  return ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : undefined;
}

function record(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

const LATER = (ms: number, run: () => void): (() => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

/** The settling being waited out: its three waits (the ceiling, the box's silence, the frame's shape being read), each cancelled with it. */
interface Settling {
  ceiling: (() => void) | undefined;
  silent: (() => void) | undefined;
  poll: (() => void) | undefined;
  /** The box has said its screen changed since the shape was written, so the wait is for a frame of it. */
  moved: boolean;
}

export class NekoStream {
  readonly #options: NekoOptions;
  readonly #later: (ms: number, run: () => void) => () => void;
  #socket: ViewSocket | undefined;
  #peer: Peer | undefined;
  #channel: PeerChannel | undefined;
  /** neko trickles candidates before its offer is applied: held until it is. */
  #candidates: unknown[] = [];
  #session: string | undefined;
  #host: boolean = false;
  #elsewhere: boolean = false;
  #failures = 0;
  #retry: (() => void) | undefined;
  /** The watch for the current peer's first frame, while one runs: a newer one, or the peer's close, ends it. */
  #frames: { cancel: (() => void) | undefined } | undefined;
  #phase: NekoPhase = "connecting";
  /** This device's answer to the current peer turned the video down (no decoder for its codec): no picture will come, so none is shown. */
  #noVideo = false;
  /** The input messages sent, and those dropped for want of control or an open channel: counted for the log of a view that is driven. */
  #inputs = 0;
  #dropped = 0;
  /** The box's screen as last told, which a picture's size is: until neko says, the desktop's. */
  #size: { readonly width: number; readonly height: number } = { width: 1920, height: 1200 };
  #pictureCount = 0;
  /** The wait for the first picture, while it runs. */
  #pictureWait: (() => void) | undefined;
  /** The shape of the picture's frame as last told, and the one last written to the box for the stretch this view holds control. */
  #shape: { readonly width: number; readonly height: number } | undefined;
  #written: string | undefined;
  /** The person has pressed Take control and the hold is not necessarily here yet (told by `wants`). */
  #wants: boolean = false;
  /** The pre-hold wait of this stretch ran its course: it is not begun again for the same press. */
  #waited: boolean = false;
  /** The one settling state every path goes through, while the picture is not yet the shape asked for. */
  #settling: Settling | undefined;

  constructor(options: NekoOptions) {
    this.#options = options;
    this.#later = options.later ?? LATER;
  }

  get phase(): NekoPhase {
    return this.#phase;
  }

  /** Whether neko takes this view's input now: its session holds control and the data channel is open (the socket, for a view of pictures). */
  get canDrive(): boolean {
    return this.#host && (this.#options.pictures === true ? this.#socket?.readyState === OPEN : this.#channel?.readyState === "open");
  }

  /** What a log of this view's driving holds: flags and counts, never the input itself. */
  get drive(): { readonly host: boolean; readonly channel: boolean; readonly inputs: number; readonly dropped: number } {
    const channel = this.#options.pictures === true ? this.#socket?.readyState === OPEN : this.#channel?.readyState === "open";
    return { host: this.#host, channel, inputs: this.#inputs, dropped: this.#dropped };
  }

  /** How many frames of the video the peer has decoded so far; none when the peer can't say. Never throws. */
  async framesDecoded(): Promise<number | undefined> {
    try {
      const report = await this.#peer?.getStats?.();
      return report === undefined ? undefined : decodedFrames(report);
    } catch {
      return undefined;
    }
  }

  start(): void {
    const { url, token, offer, early } = this.#options;
    const socket = early ?? this.#options.socket(url, [VIEW_SUBPROTOCOL, `${BEARER_PREFIX}${token}`, `${VIEWER_PREFIX}${offer.session}`]);
    this.#socket = socket;
    // (the socket object is made, its open still to come: with `view:socket` this is the phone's own share of the time to the view's socket)
    this.#options.events.mark?.("view:endpoint");
    if (this.#options.pictures === true) {
      socket.binaryType = "arraybuffer";
    }
    socket.onmessage = (event) => {
      if (typeof event.data === "string") {
        this.#heard(event.data);
      } else if (this.#options.pictures === true) {
        this.#picture(event.data);
      }
    };
    // A connection opened before the offer presents the session as its first message, the moment it is open (it may be already).
    const opened = (): void => {
      if (early !== undefined) {
        socket.send(JSON.stringify({ type: "join", session: offer.session }));
        this.#options.events.mark?.("view:join");
      }
      this.#options.events.socketOpen?.();
    };
    socket.onopen = opened;
    socket.onclose = () => this.#end("closed");
    socket.onerror = () => undefined;
    if (early !== undefined && socket.readyState === OPEN) {
      opened();
    }
  }

  /** Sends input messages, in order, while this view holds control; anything else is dropped. */
  send(messages: readonly ArrayBuffer[]): void {
    if (this.#options.pictures === true) {
      this.#sendEvents(messages);
      return;
    }
    const channel = this.#channel;
    if (!this.canDrive || channel === undefined) {
      this.#dropped += messages.length;
      return;
    }
    for (const message of messages) {
      // while settling the picture is of a shape about to change: a touch or a move named in the old one lands in the wrong place, a key does not
      if (this.#settling !== undefined && positional(message)) {
        this.#dropped += 1;
      } else {
        this.#inputs += 1;
        channel.send(message);
      }
    }
  }

  /** No data channel: the same input as neko's own JSON events on the socket, which it takes from the session that holds control alone. */
  #sendEvents(messages: readonly ArrayBuffer[]): void {
    if (!this.canDrive) {
      this.#dropped += messages.length;
      return;
    }
    for (const message of messages) {
      const event = controlEvent(message);
      if (event === undefined) {
        this.#dropped += 1;
      } else {
        this.#inputs += 1;
        this.#say(event.event, event.payload);
      }
    }
  }

  /**
   * The shape of this view's picture, in points, for the box's screen to take while this view holds control (`sylo/viewport`, the browser-box
   * spec, rule 126). The box answers with neko's own `screen/updated`.
   */
  viewport(width: number, height: number): void {
    this.#shape = { width: Math.round(width), height: Math.round(height) };
    this.#consider();
  }

  /**
   * The person wants the browser (they pressed Take control, before the hold is here) or no longer does. Their press is where settling begins, so a picture of the
   * old shape is not drawn from then on, and not only from the hold.
   */
  wants(wants: boolean): void {
    if (wants === this.#wants) {
      return;
    }
    this.#wants = wants;
    this.#consider();
  }

  /**
   * The one place the shape of the picture is settled. It is called whatever changed (the press, the hold, the shape told, the screen), in whatever phase, and
   * from the answers it keeps: the shape the box was last told for this stretch, and whether the picture is yet of it.
   * - Holding: the shape is said to the box once for each stretch, as soon as the hold is here, and the picture settles until a frame of it has played.
   * - Wanting, not yet holding: it settles from the press when the screen is not of the shape asked, so the old shape is not drawn while the hold is awaited.
   * Every wait is bounded by `RESHAPE_WAIT_MS` once the view is live, and by the box's silence, so a picture is never hidden for good.
   */
  #consider(): void {
    if (this.#phase === "ended") {
      return;
    }
    if (!this.#wants && !this.#host) {
      this.#waited = false;
      this.#endSettling();
      return;
    }
    const shape = this.#shape;
    if (shape === undefined) {
      // (the screen has not told its shape yet, so a picture of the box's own cannot be told to fit: it waits for the shape, bounded like the rest)
      if (!this.#host && !this.#waited && this.#options.pictures !== true) {
        this.#settle();
      }
      return;
    }
    const { width, height } = this.#size;
    const differs = Math.abs(Math.log(shape.width / shape.height) - Math.log(width / height)) >= RESHAPE_LOG_GAP;
    if (this.#host) {
      this.#tell(shape, differs);
    } else if (!differs || this.#options.pictures === true) {
      this.#endSettling();
    } else if (!this.#waited) {
      this.#settle();
    }
  }

  /** Holding: the shape is said to the box once for each stretch, and the picture settles until a frame of it has played. */
  #tell(shape: { readonly width: number; readonly height: number }, differs: boolean): void {
    const key = `${shape.width}x${shape.height}`;
    if (key === this.#written) {
      return;
    }
    this.#written = key;
    this.#say("sylo/viewport", shape);
    // (a view of pictures has no stream to hide)
    if (!differs || this.#options.pictures === true) {
      this.#endSettling();
      return;
    }
    // (the box takes the nearest of its modes: if that is the screen it has, it tells nothing, and the wait for it is short)
    const settling = this.#settle();
    // (each ask the box is given has its own bounded wait: the ceiling runs from this write, so a hold that comes late in the press's wait still gets the whole of it,
    // and the total stays bounded, at most the press's wait and then this one)
    settling.ceiling?.();
    settling.ceiling = undefined;
    this.#bound();
    settling.silent?.();
    settling.silent = this.#later(RESHAPE_SILENT_MS, () => this.#endSettling());
    settling.moved = false;
    settling.poll?.();
    settling.poll = undefined;
  }

  /** Settling begins (or is already on), told once before anything else the screen is told. */
  #settle(): Settling {
    let settling = this.#settling;
    if (settling === undefined) {
      settling = { ceiling: undefined, silent: undefined, poll: undefined, moved: false };
      this.#settling = settling;
      this.#options.events.settling?.(true);
      this.#bound();
    }
    return settling;
  }

  /** The ceiling runs while the view is live, since before it there is no picture to hide: from the last write to the box, or from live for a press. */
  #bound(): void {
    const settling = this.#settling;
    if (settling !== undefined && settling.ceiling === undefined && this.#phase === "live") {
      settling.ceiling = this.#later(RESHAPE_WAIT_MS, () => this.#endSettling());
      this.#look(settling);
    }
  }

  /** The settling is over, shown or given up on. */
  #endSettling(): void {
    const settling = this.#settling;
    if (settling === undefined) {
      return;
    }
    this.#settling = undefined;
    // (a press that settled once and ended is not settled again by the same press: the hold's own write settles anew)
    this.#waited = this.#wants && !this.#host;
    settling.ceiling?.();
    settling.silent?.();
    settling.poll?.();
    this.#options.events.settling?.(false);
  }

  /** The screen came to another size: if this view asked for a shape and wrote it, the wait goes on until a frame of the screen has played. */
  #reshaped(): void {
    const settling = this.#settling;
    if (settling === undefined || this.#written === undefined) {
      return;
    }
    settling.silent?.();
    settling.silent = undefined;
    settling.moved = true;
    this.#look(settling);
  }

  /** Reads the newest frame's shape against the screen's until they are one; a view with no peer yet is read when it is live. */
  #look(settling: Settling): void {
    if (!settling.moved || this.#phase !== "live" || settling.poll !== undefined || this.#settling !== settling) {
      return;
    }
    const stats = this.#peer?.getStats?.();
    if (stats === undefined) {
      this.#endSettling();
      return;
    }
    void stats.then(
      (report) => {
        if (this.#settling !== settling) {
          return;
        }
        const size = videoSize(report);
        const { width, height } = this.#size;
        if (size === undefined || Math.abs(Math.log(size.width / size.height) - Math.log(width / height)) < FRAME_SHAPE_LOG_GAP) {
          this.#endSettling();
        } else {
          settling.poll = this.#later(RESHAPE_POLL_MS, () => {
            settling.poll = undefined;
            this.#look(settling);
          });
        }
      },
      () => this.#endSettling(),
    );
  }

  /** Puts `text` on the box's clipboard, for the page to paste (neko's `clipboard/set`); only while this view holds control. */
  setClipboard(text: string): void {
    if (this.#host) {
      this.#say("clipboard/set", { text });
    }
  }

  close(): void {
    this.#end("closed");
  }

  #heard(text: string): void {
    let message: Message;
    try {
      const parsed = record(JSON.parse(text));
      if (typeof parsed.event !== "string") {
        return;
      }
      message = { event: parsed.event, payload: parsed.payload };
    } catch {
      return;
    }
    const payload = record(message.payload);
    switch (message.event) {
      case "system/init":
        this.#init(payload);
        break;
      case "system/heartbeat":
        this.#say("client/heartbeat");
        break;
      case "system/disconnect":
        this.#end("disconnected");
        break;
      case "signal/provide":
        this.#options.events.mark?.("neko:provide");
        void this.#provide(payload).catch(() => this.#failed());
        break;
      case "signal/offer":
      case "signal/restart":
        void this.#answer(payload).catch(() => this.#failed());
        break;
      case "signal/candidate":
        this.#candidate(message.payload);
        break;
      case "signal/close":
        this.#failed();
        break;
      case "control/host":
        this.#hostIs(payload);
        break;
      case "screen/updated":
        this.#screen(payload);
        break;
      case "clipboard/updated":
        if (typeof payload.text === "string") {
          this.#options.events.clipboard(payload.text);
        }
        break;
      case "sylo/focus":
        this.#options.events.focus(payload.focused === true);
        break;
      default:
        break;
    }
  }

  #init(payload: Readonly<Record<string, unknown>>): void {
    this.#options.events.mark?.("neko:init");
    this.#session = typeof payload.session_id === "string" ? payload.session_id : undefined;
    // (the screen first: a hold in the same hello is written against the size the box has)
    this.#screen(record(payload.screen_size));
    this.#hostIs(record(payload.control_host));
    this.#request();
  }

  /** Video only: the box's sound would wake a phone's audio session for nothing. A view of pictures asks the box for those instead of a peer. */
  #request(): void {
    if (this.#options.pictures === true) {
      this.#say("sylo/pictures", { on: true });
      this.#options.events.mark?.("pictures:asked");
      this.#awaitPicture();
      return;
    }
    this.#candidates = [];
    this.#say("signal/request", { video: {}, audio: { disabled: true } });
  }

  /** The first picture is waited for `PICTURE_WAIT_MS`; none by then is told (an older box ignores the ask), and a picture that comes later still shows. */
  #awaitPicture(): void {
    if (this.#pictureCount > 0 || this.#pictureWait !== undefined) {
      return;
    }
    this.#pictureWait = this.#later(PICTURE_WAIT_MS, () => {
      this.#pictureWait = undefined;
      if (this.#pictureCount === 0 && this.#phase !== "ended") {
        this.#options.events.noPictures?.();
      }
    });
  }

  /** A binary message on a view of pictures: one JPEG, or nothing. The box's screen size is what its pixels are, for input and the frame. */
  #picture(data: unknown): void {
    const jpeg = bytesOf(data);
    if (jpeg === undefined || jpeg.byteLength < 5 || jpeg.byteLength > PICTURE_MAX_BYTES || jpeg[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg[2] !== 0xff) {
      return;
    }
    this.#pictureWait?.();
    this.#pictureWait = undefined;
    this.#pictureCount += 1;
    this.#setPhase("live");
    this.#options.events.picture?.({
      jpeg,
      width: this.#size.width,
      height: this.#size.height,
      seq: this.#pictureCount,
      doc: "",
      at: (this.#options.now ?? Date.now)(),
    });
  }

  async #provide(payload: Readonly<Record<string, unknown>>): Promise<void> {
    this.#closePeer();
    const peer = this.#options.peer({ iceServers: this.#options.offer.ice, iceTransportPolicy: this.#options.direct === true ? "all" : "relay" });
    this.#peer = peer;
    peer.onicecandidate = (event) => {
      if (event.candidate !== null && this.#peer === peer) {
        this.#say("signal/candidate", event.candidate.toJSON());
      }
    };
    peer.ontrack = (event) => {
      if (event.track.kind === "video" && this.#peer === peer) {
        this.#options.events.stream(event.streams[0]);
        if (this.#options.framesFromStats === true) {
          this.#watchFrames(peer);
        }
      }
    };
    peer.ondatachannel = (event) => {
      if (this.#peer === peer) {
        event.channel.binaryType = "arraybuffer";
        this.#channel = event.channel;
      }
    };
    peer.onconnectionstatechange = () => {
      if (this.#peer !== peer) {
        return;
      }
      if (peer.connectionState === "connected") {
        this.#options.events.mark?.("peer:connected");
        this.#failures = 0;
        this.#setPhase("live");
      } else if (peer.connectionState === "failed") {
        this.#failed();
      }
    };
    await this.#answer(payload);
  }

  async #answer(payload: Readonly<Record<string, unknown>>): Promise<void> {
    const peer = this.#peer;
    if (peer === undefined || typeof payload.sdp !== "string") {
      return;
    }
    await peer.setRemoteDescription({ type: "offer", sdp: payload.sdp });
    for (const candidate of this.#candidates.splice(0)) {
      await peer.addIceCandidate(candidate).catch(() => undefined);
    }
    const answer = await peer.createAnswer();
    await peer.setLocalDescription(answer);
    const sdp = peer.localDescription?.sdp ?? answer.sdp;
    if (this.#peer === peer) {
      this.#noVideo = sdp !== undefined && !answerTakesVideo(sdp);
    }
    if (this.#peer === peer && sdp !== undefined) {
      this.#say("signal/answer", { sdp });
    }
  }

  #candidate(candidate: unknown): void {
    const peer = this.#peer;
    if (peer?.remoteDescription) {
      void peer.addIceCandidate(candidate).catch(() => undefined);
    } else {
      this.#candidates.push(candidate);
    }
  }

  /**
   * Reads the peer's stats until a frame of its video was decoded, and tells of it. A peer that can't say shows the picture anyway rather than keep
   * it hidden (at once, or once the watch runs out); a peer whose stats count frames and have counted none, or whose answer turned the video down
   * (no decoder here for the box's codec), keeps the wait, read as often as a slow stream's, until its peer goes: its picture is black, and showing
   * it would put a black box where the bones of a browser and their words were.
   * Only the frame count is read: nothing of the report is kept.
   */
  #watchFrames(peer: Peer): void {
    this.#frames?.cancel?.();
    const watch: { cancel: (() => void) | undefined } = { cancel: undefined };
    this.#frames = watch;
    let polls = 0;
    const told = (): void => {
      if (this.#frames === watch) {
        this.#frames = undefined;
        this.#options.events.frame();
      }
    };
    const look = (): void => {
      watch.cancel = undefined;
      if (this.#frames !== watch) {
        return;
      }
      const stats = peer.getStats?.();
      if (stats === undefined) {
        told();
        return;
      }
      void stats.then((report) => {
        polls += 1;
        if (decodedVideo(report) || (polls >= FRAME_POLLS && !countsFrames(report) && !this.#noVideo)) {
          told();
        } else if (this.#frames === watch) {
          watch.cancel = this.#later(polls <= FRAME_POLLS_FAST ? FRAME_POLL_FAST_MS : FRAME_POLL_MS, look);
        }
      }, told);
    };
    look();
  }

  /** No media path through the relay: a new peer is asked for, a few times, then the stream gives up. */
  #failed(): void {
    if (this.#phase === "ended") {
      return;
    }
    this.#closePeer();
    this.#setPhase("connecting");
    this.#failures += 1;
    if (this.#failures > PEER_TRIES) {
      this.#end("no_peer");
      return;
    }
    this.#retry?.();
    this.#retry = this.#later(PEER_RETRY_MS * this.#failures, () => this.#request());
  }

  #hostIs(payload: Readonly<Record<string, unknown>>): void {
    const holds = payload.has_host === true && this.#session !== undefined && payload.host_id === this.#session;
    const elsewhere = payload.has_host === true && this.#session !== undefined && !holds;
    if (holds !== this.#host || elsewhere !== this.#elsewhere) {
      this.#host = holds;
      this.#elsewhere = elsewhere;
      if (!holds) {
        // the box takes its desktop shape back with the control: the next stretch says its shape again
        this.#written = undefined;
        this.#endSettling();
      }
      // (the shape goes first, so the view is settling before it is told to hold)
      this.#consider();
      this.#options.events.host(holds, elsewhere);
    }
  }

  #screen(payload: Readonly<Record<string, unknown>>): void {
    const { width, height } = payload;
    if (typeof width === "number" && typeof height === "number" && width > 0 && height > 0) {
      const changed = width !== this.#size.width || height !== this.#size.height;
      this.#size = { width, height };
      this.#options.events.screen({ width, height });
      if (changed) {
        this.#reshaped();
        this.#consider();
      }
    }
  }

  #say(event: string, payload?: unknown): void {
    const socket = this.#socket;
    if (socket?.readyState === OPEN) {
      socket.send(JSON.stringify(payload === undefined ? { event } : { event, payload }));
    }
  }

  #setPhase(phase: NekoPhase, end?: NekoEnd): void {
    if (this.#phase !== phase) {
      this.#phase = phase;
      this.#options.events.phase(phase, end);
      if (phase === "live") {
        this.#bound();
      }
    }
  }

  #closePeer(): void {
    const peer = this.#peer;
    this.#peer = undefined;
    this.#noVideo = false;
    this.#channel = undefined;
    this.#frames?.cancel?.();
    this.#frames = undefined;
    if (peer !== undefined) {
      peer.ontrack = null;
      peer.ondatachannel = null;
      peer.onicecandidate = null;
      peer.onconnectionstatechange = null;
      peer.close();
      this.#options.events.stream(undefined);
    }
  }

  #end(end: NekoEnd): void {
    if (this.#phase === "ended") {
      return;
    }
    this.#retry?.();
    this.#pictureWait?.();
    this.#pictureWait = undefined;
    this.#endSettling();
    this.#closePeer();
    const socket = this.#socket;
    this.#socket = undefined;
    if (socket !== undefined) {
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      socket.close(1000);
    }
    if (this.#host || this.#elsewhere) {
      this.#host = false;
      this.#elsewhere = false;
      this.#options.events.host(false, false);
    }
    this.#setPhase("ended", end);
  }
}
