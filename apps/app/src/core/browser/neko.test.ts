// A live view's stream against neko's signalling as its own client speaks it: the view's connection with the session and token as
// subprotocols, a peer that gathers relay candidates alone with the offer's credential, video only, input only while this view holds control.
import type { ViewOffer } from "@sylo/protocol/client/session";
import { describe, expect, it } from "vitest";
import { nekoInput } from "./input.ts";
import {
  answerTakesVideo,
  countsFrames,
  decodedFrames,
  decodedVideo,
  type NekoEnd,
  type NekoPhase,
  NekoStream,
  type Peer,
  type PeerChannel,
  type PeerStats,
  type PeerStream,
  PICTURE_WAIT_MS,
  RESHAPE_WAIT_MS,
  type ViewSocket,
  videoSize,
} from "./neko.ts";
import type { Picture } from "./sealed.ts";

const OFFER: ViewOffer = {
  view: "view-1",
  runId: "run-1",
  session: "s".repeat(43),
  expires: 0,
  ice: [{ urls: ["turns:relay.example.com:443?transport=tcp"], username: "viewer", credential: "secret" }],
  iceExpires: 0,
};

class FakeSocket implements ViewSocket {
  readyState = 1;
  onopen: ViewSocket["onopen"] = null;
  onmessage: ViewSocket["onmessage"] = null;
  onclose: ViewSocket["onclose"] = null;
  onerror: ViewSocket["onerror"] = null;
  readonly sent: { event: string; payload?: unknown }[] = [];
  closed = false;
  send(data: string): void {
    this.sent.push(JSON.parse(data));
  }
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  say(event: string, payload?: unknown): void {
    this.onmessage?.({ data: JSON.stringify({ event, payload }) });
  }
}

class FakeChannel implements PeerChannel {
  readyState = "open";
  binaryType = "blob";
  readonly sent: ArrayBuffer[] = [];
  send(data: ArrayBuffer): void {
    this.sent.push(data);
  }
}

/** An SDP of these lines, as WebRTC writes one. */
const sdp = (...lines: string[]): string => `${lines.join("\r\n")}\r\n`;
const AUDIO = "m=audio 9 UDP/TLS/RTP/SAVPF 111";
const VIDEO_TAKEN = "m=video 9 UDP/TLS/RTP/SAVPF 102";
const VIDEO_TURNED_DOWN = "m=video 0 UDP/TLS/RTP/SAVPF 0";
const DATA = "m=application 9 UDP/DTLS/SCTP webrtc-datachannel";

/** The answer the next peers make: a test that needs the answer to take or turn down the video sets it, and puts it back. */
let nextAnswer = "answer-sdp";

class FakePeer implements Peer {
  connectionState = "new";
  remoteDescription: unknown = null;
  localDescription: { sdp?: string } | null = null;
  ontrack: Peer["ontrack"] = null;
  ondatachannel: Peer["ondatachannel"] = null;
  onicecandidate: Peer["onicecandidate"] = null;
  onconnectionstatechange: Peer["onconnectionstatechange"] = null;
  readonly candidates: unknown[] = [];
  closed = false;
  readonly config: unknown;
  constructor(config: unknown) {
    this.config = config;
  }
  async setRemoteDescription(description: { type: string; sdp: string }): Promise<void> {
    this.remoteDescription = description;
  }
  async createAnswer(): Promise<{ type: string; sdp: string }> {
    return { type: "answer", sdp: nextAnswer };
  }
  async setLocalDescription(description: { type: string; sdp?: string }): Promise<void> {
    this.localDescription = { sdp: description.sdp ?? "" };
  }
  async addIceCandidate(candidate: unknown): Promise<void> {
    this.candidates.push(candidate);
  }
  close(): void {
    this.closed = true;
  }
  connect(state: string): void {
    this.connectionState = state;
    this.onconnectionstatechange?.({});
  }
}

/** A peer whose stats count its inbound video's decoded frames, as a browser's and react-native-webrtc's do. */
class CountingPeer extends FakePeer {
  framesDecoded = 0;
  statsRead = 0;
  getStats: () => Promise<PeerStats> = async () => {
    this.statsRead += 1;
    return new Map<string, unknown>([
      ["pair", { type: "candidate-pair", state: "succeeded" }],
      ["in", { type: "inbound-rtp", kind: "video", framesDecoded: this.framesDecoded }],
    ]);
  };
}

/** A peer whose stats say the size of the frames it decodes, which a test moves on. */
class SizedPeer extends CountingPeer {
  frame = { width: 1920, height: 1200 };
  override getStats: () => Promise<PeerStats> = async () =>
    new Map<string, unknown>([["in", { type: "inbound-rtp", kind: "video", framesDecoded: 5, frameWidth: this.frame.width, frameHeight: this.frame.height }]]);
}

function setup(options: { readonly framesFromStats?: boolean; readonly statsless?: boolean; readonly sized?: boolean } = {}) {
  const sockets: { url: string; protocols: string[]; socket: FakeSocket }[] = [];
  const peers: FakePeer[] = [];
  const told: string[] = [];
  const streams: (PeerStream | undefined)[] = [];
  const timers: (() => void)[] = [];
  const delays: number[] = [];
  const neko = new NekoStream({
    url: "wss://edge.example.com/view",
    token: "token-1",
    offer: OFFER,
    socket: (url, protocols) => {
      const socket = new FakeSocket();
      sockets.push({ url, protocols, socket });
      return socket;
    },
    peer: (config) => {
      let peer: FakePeer = new CountingPeer(config);
      if (options.statsless === true) {
        peer = new FakePeer(config);
      } else if (options.sized === true) {
        peer = new SizedPeer(config);
      }
      peers.push(peer);
      return peer;
    },
    later: (ms, run) => {
      delays.push(ms);
      timers.push(run);
      // (a wait that is cancelled is no longer pending, as with a real timer)
      return () => {
        const at = timers.indexOf(run);
        if (at >= 0) {
          timers.splice(at, 1);
          delays.splice(at, 1);
        }
      };
    },
    framesFromStats: options.framesFromStats === true,
    events: {
      phase: (phase: NekoPhase, end?: NekoEnd) => told.push(`phase ${phase}${end === undefined ? "" : ` ${end}`}`),
      stream: (stream) => streams.push(stream),
      frame: () => told.push("frame"),
      host: (holds, elsewhere) => told.push(`host ${holds}${elsewhere === true ? " elsewhere" : ""}`),
      screen: ({ width, height }) => told.push(`screen ${width}x${height}`),
      settling: (settling) => told.push(`settling ${settling}`),
      clipboard: (text) => told.push(`clipboard ${text}`),
      focus: (focused) => told.push(`focus ${focused}`),
    },
  });
  neko.start();
  const socket = sockets[0]?.socket ?? new FakeSocket();
  // (the timers a test fires by the delay it asked for, the others left)
  const fire = (ms: number): void => {
    const at = delays.indexOf(ms);
    const run = timers[at];
    delays.splice(at, 1);
    timers.splice(at, 1);
    run?.();
  };
  return { neko, sockets, socket, peers, told, streams, timers, delays, fire };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const init = { session_id: "me", control_host: { has_host: false }, screen_size: { width: 768, height: 1536, rate: 30 } };

describe("the shape of the picture", () => {
  const live = async (t: ReturnType<typeof setup>) => {
    t.socket.say("system/init", { ...init, screen_size: { width: 1920, height: 1200, rate: 30 } });
    t.socket.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    t.peers[0]?.connect("connected");
    t.told.length = 0;
  };

  it("is written the moment the hold is here, from a shape told before it, and the view settles until a frame of the new shape has played", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.neko.viewport(390, 760);
    expect(t.socket.sent.some((m) => m.event === "sylo/viewport")).toBe(false);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    expect(t.socket.sent.at(-1)).toEqual({ event: "sylo/viewport", payload: { width: 390, height: 760 } });
    // settling is told before the hold is, so the screen never shows a hold that takes a tap on the old shape
    expect(t.told).toEqual(["settling true", "host true"]);
    t.socket.say("screen/updated", { width: 768, height: 1536, rate: 30 });
    expect(t.told.at(-1)).toBe("screen 768x1536");
    // the screen has changed but the frames are still of the old shape
    await settle();
    expect(t.told).not.toContain("settling false");
    (t.peers[0] as SizedPeer).frame = { width: 768, height: 1536 };
    t.fire(40);
    await settle();
    expect(t.told.at(-1)).toBe("settling false");
  });

  it("is written at once for a hold that is already here, and not again for the same shape", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    t.neko.viewport(390, 760);
    t.neko.viewport(390, 760);
    expect(t.socket.sent.filter((m) => m.event === "sylo/viewport")).toHaveLength(1);
    t.neko.viewport(400, 760);
    expect(t.socket.sent.filter((m) => m.event === "sylo/viewport")).toHaveLength(2);
  });

  it("says its shape again for the next stretch of control, the box having taken its desktop shape back", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.neko.viewport(390, 760);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    t.socket.say("control/host", { has_host: false });
    expect(t.told).toContain("settling false");
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    expect(t.socket.sent.filter((m) => m.event === "sylo/viewport")).toHaveLength(2);
  });

  it("does not settle for a shape the screen already has, such as a desktop's window on a desktop screen", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.neko.viewport(1280, 800);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    expect(t.socket.sent.at(-1)).toEqual({ event: "sylo/viewport", payload: { width: 1280, height: 800 } });
    expect(t.told).toEqual(["host true"]);
  });

  it("stops waiting for a box that says nothing, and for one that never shows the shape", async () => {
    const silent = setup({ sized: true });
    await live(silent);
    silent.neko.viewport(390, 760);
    silent.socket.say("control/host", { has_host: true, host_id: "me" });
    silent.fire(1000);
    expect(silent.told.at(-1)).toBe("settling false");

    const slow = setup({ sized: true });
    await live(slow);
    slow.neko.viewport(390, 760);
    slow.socket.say("control/host", { has_host: true, host_id: "me" });
    slow.socket.say("screen/updated", { width: 768, height: 1536, rate: 30 });
    await settle();
    expect(slow.told).not.toContain("settling false");
    slow.fire(RESHAPE_WAIT_MS);
    expect(slow.told.at(-1)).toBe("settling false");
  });

  it("settles from the press on Take control, before the hold, and stays settling through the hold's write until a frame of the shape has played", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.neko.viewport(390, 760);
    t.neko.wants(true);
    expect(t.told).toEqual(["settling true"]);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    expect(t.socket.sent.at(-1)).toEqual({ event: "sylo/viewport", payload: { width: 390, height: 760 } });
    // (one settling, not a second one for the hold)
    expect(t.told).toEqual(["settling true", "host true"]);
    t.socket.say("screen/updated", { width: 768, height: 1536, rate: 30 });
    await settle();
    expect(t.told).not.toContain("settling false");
    (t.peers[0] as SizedPeer).frame = { width: 768, height: 1536 };
    t.fire(40);
    await settle();
    expect(t.told.at(-1)).toBe("settling false");
  });

  it("settles from the press even before the screen has measured its shape, and ends once that shape is the box's own or the ceiling passes", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.neko.wants(true);
    expect(t.told).toEqual(["settling true"]);
    // (the shape told is already the box's: nothing to wait for)
    t.neko.viewport(1280, 800);
    expect(t.told).toEqual(["settling true", "settling false"]);
    const never = setup({ sized: true });
    await live(never);
    never.neko.wants(true);
    never.fire(RESHAPE_WAIT_MS);
    expect(never.told).toEqual(["settling true", "settling false"]);
  });

  it("gives a hold that comes late in the press's wait a whole wait of its own, so it never takes touches on the old shape", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.neko.viewport(390, 760);
    t.neko.wants(true);
    expect(t.delays.filter((ms) => ms === RESHAPE_WAIT_MS)).toHaveLength(1);
    const press = t.timers[t.delays.indexOf(RESHAPE_WAIT_MS)];
    // the hold comes, and the shape is written: the press's ceiling is no longer the one that is pending
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    expect(t.socket.sent.at(-1)).toEqual({ event: "sylo/viewport", payload: { width: 390, height: 760 } });
    expect(t.delays.filter((ms) => ms === RESHAPE_WAIT_MS)).toHaveLength(1);
    expect(t.timers[t.delays.indexOf(RESHAPE_WAIT_MS)]).not.toBe(press);
    // (the one pending is the write's: firing it is the only way the settling ends with the box not yet reshaped, and it is bounded)
    expect(t.told).toEqual(["settling true", "host true"]);
    t.fire(RESHAPE_WAIT_MS);
    expect(t.told.at(-1)).toBe("settling false");
    expect(t.delays.filter((ms) => ms === RESHAPE_WAIT_MS)).toHaveLength(0);
  });

  it("is bounded by the person alone: a box that keeps writing shapes never restarts the ceiling, so the picture cannot be hidden for as long as it writes", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.neko.viewport(390, 760);
    t.neko.wants(true);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    const writes = () => t.socket.sent.filter((m) => (m as { event?: string }).event === "sylo/viewport").length;
    const ceilings = () => t.delays.filter((ms) => ms === RESHAPE_WAIT_MS);
    expect(writes()).toBe(1);
    expect(ceilings()).toHaveLength(1);
    const pending = t.timers[t.delays.indexOf(RESHAPE_WAIT_MS)];
    // the box writes shape after shape: the ask is deduped, so the one ceiling is never replaced, and no further write is made
    for (let i = 0; i < 100; i += 1) {
      t.socket.say("screen/updated", i % 2 === 0 ? { width: 1280, height: 800, rate: 30 } : { width: 1920, height: 1200, rate: 30 });
    }
    expect(writes()).toBe(1);
    expect(ceilings()).toHaveLength(1);
    expect(t.timers[t.delays.indexOf(RESHAPE_WAIT_MS)]).toBe(pending);
    // firing it ends the settling whatever the box does, and its later shapes do not settle again
    t.fire(RESHAPE_WAIT_MS);
    expect(t.told.at(-1)).toBe("settling false");
    const settled = t.told.filter((m) => m === "settling true").length;
    for (let i = 0; i < 20; i += 1) {
      t.socket.say("screen/updated", i % 2 === 0 ? { width: 1280, height: 800, rate: 30 } : { width: 1920, height: 1200, rate: 30 });
    }
    expect(t.told.filter((m) => m === "settling true")).toHaveLength(settled);
    expect(ceilings()).toHaveLength(0);
  });

  it("does not hide a picture for ever when the hold never comes to this view: the press settles for the ceiling and no longer", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.neko.viewport(390, 760);
    t.neko.wants(true);
    expect(t.told).toEqual(["settling true"]);
    t.fire(RESHAPE_WAIT_MS);
    expect(t.told).toEqual(["settling true", "settling false"]);
    // the same press is not waited on again
    t.socket.say("screen/updated", { width: 1920, height: 1200, rate: 30 });
    t.socket.say("screen/updated", { width: 1280, height: 800, rate: 30 });
    t.socket.say("screen/updated", { width: 1920, height: 1200, rate: 30 });
    expect(t.told.filter((m) => m === "settling true")).toHaveLength(1);
  });

  it("ends the wait of a press that is let go, and of one for a screen that already has the shape", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.neko.viewport(390, 760);
    t.neko.wants(true);
    t.neko.wants(false);
    expect(t.told).toEqual(["settling true", "settling false"]);
    const desktop = setup({ sized: true });
    await live(desktop);
    desktop.neko.viewport(1280, 800);
    desktop.neko.wants(true);
    expect(desktop.told).toEqual([]);
  });

  it("settles for a hold that comes in neko's own hello, before the stream is live, and stops when the box says nothing of the shape", async () => {
    const t = setup({ sized: true });
    t.neko.viewport(390, 760);
    t.socket.say("system/init", { session_id: "me", control_host: { has_host: true, host_id: "me" }, screen_size: { width: 1920, height: 1200, rate: 30 } });
    expect(t.socket.sent.at(-1)?.event).toBe("signal/request");
    expect(t.socket.sent.filter((m) => m.event === "sylo/viewport")).toEqual([{ event: "sylo/viewport", payload: { width: 390, height: 760 } }]);
    expect(t.told).toEqual(["screen 1920x1200", "settling true", "host true"]);
    t.socket.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    t.peers[0]?.connect("connected");
    // the box is still 1920x1200: the shape never came, so the wait ends on the box's silence
    t.fire(1000);
    expect(t.told.at(-1)).toBe("settling false");
  });

  it("settles for a press with no view open: a stream made for it says so before its hello, and holds the screen back until the shape has come", async () => {
    const t = setup({ sized: true });
    t.neko.wants(true);
    t.neko.viewport(390, 760);
    expect(t.told).toEqual(["settling true"]);
    t.socket.say("system/init", { session_id: "me", control_host: { has_host: true, host_id: "me" }, screen_size: { width: 1920, height: 1200, rate: 30 } });
    t.socket.say("screen/updated", { width: 768, height: 1536, rate: 30 });
    t.socket.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    // not live yet: no frame has been read, and the ceiling has not begun
    expect(t.told.filter((m) => m === "settling false")).toHaveLength(0);
    (t.peers[0] as SizedPeer).frame = { width: 768, height: 1536 };
    t.peers[0]?.connect("connected");
    await settle();
    // the first frame the peer decodes is of the shape asked
    expect(t.told.at(-1)).toBe("settling false");
  });

  it("holds no touch while settling, and lets a key and every release through", async () => {
    const t = setup({ sized: true });
    await live(t);
    const channel = new FakeChannel();
    t.peers[0]?.ondatachannel?.({ channel });
    t.neko.viewport(390, 760);
    t.neko.wants(true);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    t.neko.send([nekoInput.touch("begin", 1, 10, 10, 255), nekoInput.touch("update", 1, 12, 10, 255), nekoInput.button(1, true)]);
    t.neko.send([nekoInput.touch("end", 1, 12, 10, 0), nekoInput.button(1, false), nekoInput.key(97, true), nekoInput.move(1, 2)]);
    expect(channel.sent).toHaveLength(3);
    expect(t.neko.drive).toMatchObject({ inputs: 3, dropped: 4 });
  });

  it("is over with the view", async () => {
    const t = setup({ sized: true });
    await live(t);
    t.neko.viewport(390, 760);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    t.neko.close();
    expect(t.told).toContain("settling false");
  });

  it("reads the size of the newest decoded frame from the stats, and nothing else of them", () => {
    const report = new Map<string, unknown>([
      ["a", { type: "inbound-rtp", kind: "audio", frameWidth: 1, frameHeight: 1 }],
      ["b", { type: "inbound-rtp", kind: "video", frameWidth: 390, frameHeight: 760, ssrc: 7 }],
    ]);
    expect(videoSize(report)).toEqual({ width: 390, height: 760 });
    expect(videoSize(new Map())).toBeUndefined();
  });
});

describe("a live view's stream", () => {
  it("opens the view's connection with the session and token as subprotocols, and asks neko for video alone", () => {
    const t = setup();
    expect(t.sockets[0]?.url).toBe("wss://edge.example.com/view");
    expect(t.sockets[0]?.protocols).toEqual(["sylo.view", "sylo.bearer.token-1", `sylo.viewer.${"s".repeat(43)}`]);
    t.socket.say("system/init", init);
    expect(t.told).toEqual(["screen 768x1536"]);
    expect(t.socket.sent).toEqual([{ event: "signal/request", payload: { video: {}, audio: { disabled: true } } }]);
  });

  it("answers neko's offer on a peer that gathers relay candidates alone, with the offer's credential, and applies early candidates after", async () => {
    const t = setup();
    t.socket.say("system/init", init);
    t.socket.say("signal/candidate", { candidate: "early" });
    t.socket.say("signal/provide", { sdp: "offer-sdp", iceservers: [{ urls: ["stun:ignored.example.com"] }] });
    await settle();
    const peer = t.peers[0];
    expect(peer?.config).toEqual({ iceServers: OFFER.ice, iceTransportPolicy: "relay" });
    expect(peer?.remoteDescription).toEqual({ type: "offer", sdp: "offer-sdp" });
    expect(peer?.candidates).toEqual([{ candidate: "early" }]);
    expect(t.socket.sent.at(-1)).toEqual({ event: "signal/answer", payload: { sdp: "answer-sdp" } });
    // biome-ignore lint/style/useNamingConvention: WebRTC's own method.
    peer?.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: "mine" }) } });
    expect(t.socket.sent.at(-1)).toEqual({ event: "signal/candidate", payload: { candidate: "mine" } });
    t.socket.say("signal/candidate", { candidate: "late" });
    await settle();
    expect(peer?.candidates).toEqual([{ candidate: "early" }, { candidate: "late" }]);
    const video: PeerStream = {};
    peer?.ontrack?.({ track: { kind: "video" }, streams: [video] });
    peer?.connect("connected");
    expect(t.streams).toEqual([video]);
    expect(t.told).toContain("phase live");
  });

  it("sends input only while neko says this view's session holds control, and answers its heartbeat", async () => {
    const t = setup();
    t.socket.say("system/init", init);
    t.socket.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    const channel = new FakeChannel();
    t.peers[0]?.ondatachannel?.({ channel });
    expect(channel.binaryType).toBe("arraybuffer");
    t.neko.send([nekoInput.move(1, 1)]);
    expect(channel.sent).toEqual([]);
    t.socket.say("control/host", { has_host: true, host_id: "someone-else" });
    t.neko.send([nekoInput.move(1, 1)]);
    expect(channel.sent).toEqual([]);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    expect(t.neko.canDrive).toBe(true);
    t.neko.send([nekoInput.move(2, 2), nekoInput.button(1, true)]);
    expect(channel.sent).toHaveLength(2);
    t.socket.say("control/host", { has_host: false });
    // another session holding it is told apart from nobody holding it
    expect(t.told.filter((line) => line.startsWith("host"))).toEqual(["host false elsewhere", "host true", "host false"]);
    t.socket.say("system/heartbeat");
    expect(t.socket.sent.at(-1)).toEqual({ event: "client/heartbeat" });
    t.socket.say("clipboard/updated", { text: "copied" });
    expect(t.told.at(-1)).toBe("clipboard copied");
  });

  it("tells the box its picture's shape, and the clipboard's text, only while its session holds control, and hears the page's focus", () => {
    const t = setup();
    t.socket.say("system/init", init);
    t.neko.viewport(390, 700.4);
    t.neko.setClipboard("hello");
    expect(t.socket.sent.filter((m) => m.event === "sylo/viewport" || m.event === "clipboard/set")).toEqual([]);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    t.neko.viewport(390, 700.4);
    t.neko.setClipboard("hello");
    expect(t.socket.sent.filter((m) => m.event === "sylo/viewport" || m.event === "clipboard/set")).toEqual([
      { event: "sylo/viewport", payload: { width: 390, height: 700 } },
      { event: "clipboard/set", payload: { text: "hello" } },
    ]);
    t.socket.say("sylo/focus", { focused: true });
    t.socket.say("sylo/focus", { focused: false });
    expect(t.told.filter((line) => line.startsWith("focus"))).toEqual(["focus true", "focus false"]);
  });

  it("asks for a new peer when one fails, gives up after a few, and ends when its connection closes", async () => {
    const t = setup();
    t.socket.say("system/init", init);
    for (let tries = 1; tries <= 5; tries += 1) {
      t.socket.say("signal/provide", { sdp: "offer-sdp" });
      await settle();
      t.peers.at(-1)?.connect("failed");
      expect(t.peers.at(-1)?.closed).toBe(true);
      t.timers.shift()?.();
      expect(t.socket.sent.filter((sent) => sent.event === "signal/request")).toHaveLength(tries + 1);
    }
    t.socket.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    t.peers.at(-1)?.connect("failed");
    expect(t.told.at(-1)).toBe("phase ended no_peer");
    expect(t.socket.closed).toBe(true);

    const u = setup();
    u.socket.onclose?.({ code: 1008 });
    expect(u.told).toEqual(["phase ended closed"]);
    expect(u.neko.phase).toBe("ended");
  });

  it("ignores what isn't neko's JSON, and ends when neko disconnects it", () => {
    const t = setup();
    t.socket.onmessage?.({ data: "not json" });
    t.socket.onmessage?.({ data: JSON.stringify({ payload: {} }) });
    t.socket.onmessage?.({ data: new ArrayBuffer(4) });
    expect(t.told).toEqual([]);
    t.socket.say("system/disconnect", { message: "kicked" });
    expect(t.told).toEqual(["phase ended disconnected"]);
  });
});

describe("a live view's first frame, on phones", () => {
  /** A stream given its peer and its video track, as neko's offer and the track bring them. */
  async function tracked(options: { readonly framesFromStats?: boolean; readonly statsless?: boolean } = { framesFromStats: true }) {
    const t = setup(options);
    t.socket.say("system/init", init);
    t.socket.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    const peer = t.peers[0] instanceof CountingPeer ? t.peers[0] : new CountingPeer({});
    const video: PeerStream = {};
    return { ...t, peer, track: () => peer.ontrack?.({ track: { kind: "video" }, streams: [video] }) };
  }

  it("is told once the peer's stats count a decoded frame of its video, read a moment apart until then", async () => {
    const t = await tracked();
    t.track();
    await settle();
    expect(t.peer.statsRead).toBe(1);
    t.timers.shift()?.();
    await settle();
    expect(t.peer.statsRead).toBe(2);
    expect(t.told).not.toContain("frame");
    t.peer.framesDecoded = 3;
    t.timers.shift()?.();
    await settle();
    expect(t.told.filter((line) => line === "frame")).toHaveLength(1);
    expect(t.timers).toHaveLength(0);
  });

  it("reads no stats where the video tells of its own frame, and none after the peer closed", async () => {
    const web = await tracked({});
    web.track();
    await settle();
    expect(web.peer.statsRead).toBe(0);
    expect(web.told).not.toContain("frame");

    const t = await tracked();
    t.track();
    await settle();
    t.peer.connect("failed");
    // The read that was due, and the new peer's request after it.
    for (const run of t.timers.splice(0)) {
      run();
    }
    await settle();
    expect(t.peer.statsRead).toBe(1);
    expect(t.told).not.toContain("frame");
  });

  it("shows the picture anyway when the peer can't read its stats, its read fails, or its stats never say how many frames were decoded", async () => {
    const none = await tracked({ framesFromStats: true, statsless: true });
    none.peers[0]?.ontrack?.({ track: { kind: "video" }, streams: [{}] });
    expect(none.told).toContain("frame");

    const failing = await tracked();
    failing.peer.getStats = () => Promise.reject(new Error("closed"));
    failing.track();
    await settle();
    expect(failing.told).toContain("frame");

    // stats with no inbound video in them, on a peer whose answer took the video: they can't tell of a frame, so the watch runs out and shows the picture
    nextAnswer = sdp("v=0", VIDEO_TAKEN, "a=mid:1");
    try {
      const silent = await tracked();
      silent.peer.getStats = () => Promise.resolve(new Map());
      silent.track();
      await settle();
      for (let read = 1; read < 52; read += 1) {
        silent.timers.shift()?.();
        await settle();
      }
      expect(silent.told).toContain("frame");
    } finally {
      nextAnswer = "answer-sdp";
    }
  });

  it("never shows the picture of a peer whose answer turned the video down: no decoder here for the box's codec, so nothing will play", async () => {
    // (on an emulator: H264 offered, no H264 decoder, the video section answered with port 0 and no inbound video in the stats)
    nextAnswer = sdp("v=0", VIDEO_TURNED_DOWN, "a=mid:1", DATA);
    try {
      const t = await tracked();
      t.peer.getStats = () => Promise.resolve(new Map());
      t.track();
      await settle();
      for (let read = 1; read < 120; read += 1) {
        t.timers.shift()?.();
        await settle();
      }
      expect(t.told).not.toContain("frame");
    } finally {
      nextAnswer = "answer-sdp";
    }
  });

  it("reads whether an answer took the video from its video section's port", () => {
    expect(answerTakesVideo(sdp("v=0", AUDIO, VIDEO_TAKEN))).toBe(true);
    expect(answerTakesVideo(["v=0", VIDEO_TURNED_DOWN, DATA, ""].join("\n"))).toBe(false);
    expect(answerTakesVideo(sdp("v=0", DATA))).toBe(false);
  });

  it("keeps the wait over a stream whose stats count no decoded frame, however long, and tells of the first one when it comes", async () => {
    // (a phone with no decoder for the box's video: its peer may connect and receive, and nothing plays, so its box stays the bones of a browser, never black)
    const never = await tracked();
    never.track();
    await settle();
    for (let read = 1; read < 120; read += 1) {
      never.timers.shift()?.();
      await settle();
    }
    expect(never.peer.statsRead).toBe(120);
    expect(never.told).not.toContain("frame");
    expect(never.delays.at(-1)).toBe(250);
    never.peer.framesDecoded = 1;
    never.timers.shift()?.();
    await settle();
    expect(never.told.filter((line) => line === "frame")).toHaveLength(1);
    expect(never.timers).toHaveLength(0);
  });

  it("counts frames only where the stats have an inbound video entry that counts them", () => {
    const report = (...stats: unknown[]): PeerStats => new Map(stats.map((stat, at) => [String(at), stat]));
    expect(countsFrames(report({ type: "inbound-rtp", kind: "video", framesDecoded: 0 }))).toBe(true);
    expect(countsFrames(report({ type: "inbound-rtp", kind: "audio", framesDecoded: 0 }))).toBe(false);
    expect(countsFrames(report({ type: "inbound-rtp", kind: "video" }))).toBe(false);
    expect(countsFrames(report())).toBe(false);
  });

  it("reads close together at first, so a frame is never shown a quarter of a second late, and further apart for a stream that is slow", async () => {
    const t = await tracked();
    t.track();
    await settle();
    for (let read = 1; read < 52; read += 1) {
      t.timers.shift()?.();
      await settle();
    }
    // The waits between reads: 80 ms for the first twelve, 250 ms for the rest.
    const waits = t.delays.filter((ms) => ms === 80 || ms === 250);
    expect(waits.slice(0, 12)).toEqual(Array(12).fill(80));
    expect(waits.slice(12, 51)).toEqual(Array(39).fill(250));
  });

  it("counts only inbound video's decoded frames", () => {
    const report = (...stats: unknown[]): PeerStats => new Map(stats.map((stat, at) => [String(at), stat]));
    expect(decodedVideo(report({ type: "inbound-rtp", kind: "video", framesDecoded: 1 }))).toBe(true);
    expect(decodedVideo(report({ type: "inbound-rtp", mediaType: "video", framesDecoded: 2 }))).toBe(true);
    expect(decodedVideo(report({ type: "inbound-rtp", kind: "video", framesDecoded: 0 }))).toBe(false);
    expect(decodedVideo(report({ type: "inbound-rtp", kind: "audio", framesDecoded: 5 }, { type: "outbound-rtp", kind: "video", framesEncoded: 9 }))).toBe(
      false,
    );
    expect(decodedVideo(report())).toBe(false);
  });

  it("counts the frames of inbound video decoded, and the input sent and dropped, for the log of a view that is driven", async () => {
    const report = (...stats: unknown[]): PeerStats => new Map(stats.map((stat, at) => [String(at), stat]));
    expect(decodedFrames(report({ type: "inbound-rtp", kind: "video", framesDecoded: 7 }, { type: "inbound-rtp", kind: "audio", framesDecoded: 5 }))).toBe(7);
    expect(decodedFrames(report())).toBe(0);
    const t = setup();
    expect(await t.neko.framesDecoded()).toBeUndefined();
    t.socket.say("system/init", init);
    t.socket.say("signal/provide", { sdp: "offer-sdp" });
    await settle();
    t.peers[0]?.ondatachannel?.({ channel: new FakeChannel() });
    t.neko.send([nekoInput.move(1, 1)]);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    t.neko.send([nekoInput.move(2, 2), nekoInput.button(1, true)]);
    expect(t.neko.drive).toEqual({ host: true, channel: true, inputs: 2, dropped: 1 });
  });
});

describe("a live view of pictures, in a window with no WebRTC", () => {
  /** A JPEG as far as the view looks: its first bytes, then `tag`. */
  const jpeg = (tag: number): ArrayBuffer => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, tag, 1, 2, 3]).buffer;

  function pictured() {
    const sockets: FakeSocket[] = [];
    const pictures: Picture[] = [];
    const told: string[] = [];
    const timers: { ms: number; run: () => void; cancelled: boolean }[] = [];
    let peers = 0;
    const neko = new NekoStream({
      url: "wss://edge.example.com/view",
      token: "token-1",
      offer: OFFER,
      pictures: true,
      now: () => 1234,
      socket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
      peer: () => {
        peers += 1;
        throw new Error("a window with no WebRTC has no peer");
      },
      later: (ms, run) => {
        const timer = { ms, run, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      },
      events: {
        phase: (phase: NekoPhase, end?: NekoEnd) => told.push(`phase ${phase}${end === undefined ? "" : ` ${end}`}`),
        stream: (stream) => told.push(`stream ${stream === undefined ? "none" : "some"}`),
        frame: () => told.push("frame"),
        host: (holds, elsewhere) => told.push(`host ${holds}${elsewhere === true ? " elsewhere" : ""}`),
        screen: ({ width, height }) => told.push(`screen ${width}x${height}`),
        clipboard: (text) => told.push(`clipboard ${text}`),
        focus: (focused) => told.push(`focus ${focused}`),
        picture: (picture) => {
          pictures.push(picture);
          told.push(`picture ${picture.width}x${picture.height}`);
        },
        noPictures: () => told.push("no pictures"),
      },
    });
    neko.start();
    const socket = sockets[0] ?? new FakeSocket();
    const binary = (data: unknown) => socket.onmessage?.({ data });
    return { neko, socket, told, pictures, timers, binary, peers: () => peers };
  }

  it("asks the box for pictures when neko's init comes, takes no peer and sends no signal/request", () => {
    const t = pictured();
    t.socket.say("system/init", init);
    expect(t.socket.sent).toEqual([{ event: "sylo/pictures", payload: { on: true } }]);
    expect(t.peers()).toBe(0);
    expect(t.neko.phase).toBe("connecting");
    t.socket.say("system/heartbeat");
    expect(t.socket.sent.at(-1)).toEqual({ event: "client/heartbeat" });
  });

  it("turns a binary JPEG into a picture with the box's screen size, is live from the first, and takes nothing else for one", () => {
    const t = pictured();
    t.socket.say("system/init", init);
    t.binary(jpeg(1));
    expect(t.told).toContain("screen 768x1536");
    expect(t.pictures).toHaveLength(1);
    expect(t.pictures[0]).toMatchObject({ width: 768, height: 1536, seq: 1, at: 1234 });
    expect([...(t.pictures[0]?.jpeg ?? [])].slice(0, 5)).toEqual([0xff, 0xd8, 0xff, 0xe0, 1]);
    expect(t.neko.phase).toBe("live");
    t.socket.say("screen/updated", { width: 1920, height: 1200, rate: 30 });
    t.binary(jpeg(2));
    t.binary(new Uint8Array(jpeg(3)));
    expect(t.pictures.map((p) => [p.seq, p.width, p.height])).toEqual([
      [1, 768, 1536],
      [2, 1920, 1200],
      [3, 1920, 1200],
    ]);
    // not a JPEG, too short, a string that isn't neko's JSON, a blob: nothing
    t.binary(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2]).buffer);
    t.binary(new ArrayBuffer(3));
    t.binary(new ArrayBuffer(1024 * 1024 + 8));
    t.binary({ size: 10 });
    expect(t.pictures).toHaveLength(3);
    expect(t.told.filter((line) => line === "phase live")).toHaveLength(1);
  });

  it("drives the box with neko's JSON events on the socket, only while this view holds control and the socket is open", () => {
    const t = pictured();
    t.socket.say("system/init", init);
    t.neko.send([nekoInput.move(1, 1)]);
    expect(t.socket.sent.map((message) => message.event)).toEqual(["sylo/pictures"]);
    t.socket.say("control/host", { has_host: true, host_id: "someone-else" });
    t.neko.send([nekoInput.move(1, 1)]);
    expect(t.socket.sent.map((message) => message.event)).toEqual(["sylo/pictures"]);
    t.socket.say("control/host", { has_host: true, host_id: "me" });
    expect(t.neko.canDrive).toBe(true);
    t.neko.send([nekoInput.move(2, 3), nekoInput.button(1, true), nekoInput.button(1, false), nekoInput.touch("begin", 1, 5, 6, 255), new ArrayBuffer(2)]);
    expect(t.socket.sent.slice(1)).toEqual([
      { event: "control/move", payload: { x: 2, y: 3 } },
      { event: "control/buttondown", payload: { code: 1 } },
      { event: "control/buttonup", payload: { code: 1 } },
      { event: "control/touchbegin", payload: { touch_id: 1, x: 5, y: 6, pressure: 255 } },
    ]);
    expect(t.neko.drive).toEqual({ host: true, channel: true, inputs: 4, dropped: 3 });
    // the shape of the frame and the clipboard take the same socket
    t.neko.viewport(400, 700);
    expect(t.socket.sent.at(-1)).toEqual({ event: "sylo/viewport", payload: { width: 400, height: 700 } });
    t.socket.readyState = 3;
    expect(t.neko.canDrive).toBe(false);
    t.neko.send([nekoInput.move(9, 9)]);
    expect(t.neko.drive.dropped).toBe(4);
  });

  it("says the box sends no picture when none comes within the wait (an older box ignores the ask), and still shows one that comes later", () => {
    const t = pictured();
    t.socket.say("system/init", init);
    const wait = t.timers.find((timer) => timer.ms === PICTURE_WAIT_MS);
    expect(wait).toBeDefined();
    expect(t.told).not.toContain("no pictures");
    wait?.run();
    expect(t.told).toContain("no pictures");
    t.binary(jpeg(1));
    expect(t.pictures).toHaveLength(1);
    expect(t.neko.phase).toBe("live");
  });

  it("does not say it once a picture came, or once the view ended", () => {
    const first = pictured();
    first.socket.say("system/init", init);
    const wait = first.timers.find((timer) => timer.ms === PICTURE_WAIT_MS);
    first.binary(jpeg(1));
    expect(wait?.cancelled).toBe(true);
    const second = pictured();
    second.socket.say("system/init", init);
    const later = second.timers.find((timer) => timer.ms === PICTURE_WAIT_MS);
    second.neko.close();
    expect(later?.cancelled).toBe(true);
    expect(second.told).toContain("phase ended closed");
    expect(second.told).not.toContain("no pictures");
  });

  it("changes nothing for a view that did not ask for pictures: it asks for a peer, and ignores binary messages", () => {
    const t = setup();
    t.socket.say("system/init", init);
    expect(t.socket.sent.map((message) => message.event)).toEqual(["signal/request"]);
    t.socket.onmessage?.({ data: jpeg(1) });
    expect(t.told.filter((line) => line.startsWith("picture"))).toEqual([]);
  });
});
