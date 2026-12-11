import { describe, expect, test } from "vitest";

import { CallListener, type ListenPeer, type ListenPhase, listenEndLine, listenRefusedLine, noPeerWords } from "./listen";

const OFFER = {
  callId: "call-1",
  listen: "listen-1",
  sdp: "v=0\r\na=sendonly\r\n",
  ice: [{ urls: ["turn:turn.example.com:3478"], username: "listener", credential: "relay-pass" }],
  iceExpires: 1,
};

class FakePeer implements ListenPeer {
  connectionState = "new";
  iceGatheringState = "gathering";
  localDescription: { sdp?: string } | null = null;
  ontrack: ListenPeer["ontrack"] = null;
  onconnectionstatechange: ListenPeer["onconnectionstatechange"] = null;
  onicegatheringstatechange: ListenPeer["onicegatheringstatechange"] = null;
  remote: string | undefined;
  closed = false;
  config: unknown;
  async setRemoteDescription(description: { type: "offer"; sdp: string }) {
    this.remote = description.sdp;
  }
  async createAnswer() {
    return { type: "answer", sdp: "v=0\r\na=recvonly\r\n" };
  }
  async setLocalDescription(description: { type: string; sdp?: string }) {
    this.localDescription = { sdp: `${description.sdp}a=candidate:relay\r\n` };
  }
  close() {
    this.closed = true;
  }
}

function setUp(gather: "wait" | "complete" = "complete") {
  const peer = new FakePeer();
  if (gather === "complete") peer.iceGatheringState = "complete";
  const answers: [string, string][] = [];
  const phases: ListenPhase[] = [];
  const played: unknown[] = [];
  let stopped = 0;
  let timeout: (() => void) | undefined;
  const listener = new CallListener({
    peer: (config) => {
      peer.config = config;
      return peer;
    },
    play: (stream) => {
      played.push(stream);
      return () => {
        stopped += 1;
      };
    },
    answer: (listen, sdp) => answers.push([listen, sdp]),
    onPhase: (phase) => phases.push(phase),
    later: (_ms, run) => {
      timeout = run;
      return () => {
        timeout = undefined;
      };
    },
  });
  return { peer, listener, answers, phases, played, stopped: () => stopped, timeout: () => timeout?.() };
}

describe("listening in", () => {
  test("reaches the call through the offer's relays alone, and answers with its gathered description", async () => {
    const { peer, listener, answers } = setUp();
    await listener.offered(OFFER);
    expect(peer.config).toEqual({ iceServers: OFFER.ice, iceTransportPolicy: "relay" });
    expect(peer.remote).toBe(OFFER.sdp);
    expect(answers).toEqual([["listen-1", "v=0\r\na=recvonly\r\na=candidate:relay\r\n"]]);
  });

  test("waits for its relay candidates, or answers with those it has when they take too long", async () => {
    const gathered = setUp("wait");
    const done = gathered.listener.offered(OFFER);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(gathered.answers).toEqual([]);
    gathered.peer.iceGatheringState = "complete";
    gathered.peer.onicegatheringstatechange?.({});
    await done;
    expect(gathered.answers).toHaveLength(1);
    const slow = setUp("wait");
    const late = slow.listener.offered(OFFER);
    await new Promise((resolve) => setTimeout(resolve, 0));
    slow.timeout();
    await late;
    expect(slow.answers).toHaveLength(1);
  });

  test("plays the call's audio once a track comes, and stops it with the peer when closed", async () => {
    const { peer, listener, phases, played, stopped } = setUp();
    await listener.offered(OFFER);
    peer.ontrack?.({ track: { kind: "video" }, streams: ["v"] });
    expect(played).toEqual([]);
    peer.ontrack?.({ track: { kind: "audio" }, streams: ["stream-1"] });
    expect(played).toEqual(["stream-1"]);
    expect(phases).toEqual([{ kind: "on" }]);
    listener.close();
    expect(stopped()).toBe(1);
    expect(peer.closed).toBe(true);
    expect(phases.at(-1)).toEqual({ kind: "off" });
  });

  test("ends with a problem when the peer fails, and takes no offer once closed", async () => {
    const { peer, listener, phases } = setUp();
    await listener.offered(OFFER);
    peer.connectionState = "failed";
    peer.onconnectionstatechange?.({});
    expect(phases.at(-1)).toEqual({ kind: "off", problem: noPeerWords() });
    const other = setUp();
    other.listener.close();
    await other.listener.offered(OFFER);
    expect(other.answers).toEqual([]);
  });

  test("says why listening stopped only when trying again may help", () => {
    expect(listenEndLine("closed")).toBeUndefined();
    expect(listenEndLine("ended")).toBeUndefined();
    expect(listenEndLine("unavailable")).toBe("Listening stopped. Try again.");
    expect(listenRefusedLine("no_audio")).toBe("This call keeps no audio to listen to.");
  });
});
