// The clients' session as a browser's companion (client protocol, rules 250 to 260), and the device list and a removal as a full device hears
// them: a companion's connection sends nothing before its proof, opens with it, ends with its grant, and sends nothing only a device sends.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS_MINOR } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import { type ClientFrame, COMPANION_MINOR, type ServerFrame } from "./frames.ts";
import { REMOTE_MODELS_MINOR } from "./remote-models.ts";
import { BARRIER_WIRE, type ChatEvent, ChatSession, SESSION_MINOR, type SessionSigner, type Step } from "./session.ts";

/** What a build says in `hello` before its device can answer a sign-in: every capability but `signin_answers`, which follows the device. */
const HELLO_CAPS = ADVERTISED_CAPS.filter((name) => name !== "signin_answers");

const AT = Date.UTC(2026, 9, 15, 12, 0, 0);
const KEY = "A".repeat(40);
const CHALLENGE = "c".repeat(43);
const COMPANION = { grant: "g".repeat(200), proof: "p".repeat(100) };

function companion(signs?: SessionSigner): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    client: "test-browser/1.0",
    now: () => AT,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    companion: true,
    ...(signs === undefined ? {} : { signer: signs }),
  });
}

function device(): ChatSession {
  return new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
}

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error(`the client wrote a frame the server would refuse: ${decoded.code}`);
    }
    return decoded.frame;
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  const steps = frames.map((frame) => chat.received(encodeServerFrame(frame)));
  return {
    frames: steps.flatMap((step) => step.frames),
    events: steps.flatMap((step) => step.events),
    shouldReconnect: steps.some((step) => step.shouldReconnect),
  };
}

function kinds(step: Step): ChatEvent["kind"][] {
  return step.events.map((event) => event.kind);
}

/** A companion's first welcome: the challenge its proof signs, and nothing of the transcript (rule 250). */
const challenged: ServerFrame = { type: "welcome", minor: COMPANION_MINOR, serverMinor: COMPANION_MINOR, activationKey: KEY, challenge: CHALLENGE };
/** The welcome once the proof passed, as a client's connection gets one (rule 251). */
const proven: ServerFrame = { type: "welcome", minor: COMPANION_MINOR, latestSeq: 0, serverMinor: COMPANION_MINOR, activationKey: KEY };
const idle: ServerFrame = { type: "presence", state: "idle", since: AT };
const pong: ServerFrame = { type: "pong" };
const signer: SessionSigner = {
  session: (activationKey) => ({ type: "session", intent: "i".repeat(10), sealedKeys: activationKey }),
  subIntent: (activationKey) => ({ type: "session", intent: "s".repeat(10), sealedKeys: activationKey }),
};

/** A companion connected and proven, its sync over. */
function opened(chat = companion()): ChatSession {
  chat.connected();
  feed(chat, challenged);
  chat.prove(CHALLENGE, COMPANION);
  feed(chat, proven, idle, pong);
  return chat;
}

describe("a companion's connection", () => {
  it("says hello at the minor that takes companions, with no barrier: its sync comes only after the proof", () => {
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(COMPANION_MINOR);
    const step = companion().connected();
    expect(sent(step)).toEqual([{ type: "hello", minor: SESSION_MINOR, afterSeq: 0, client: "test-browser/1.0", caps: HELLO_CAPS }]);
  });

  it("carries its grant in the hello of a home channel its proof already proved, and in no other hello (rule 979)", () => {
    expect(sent(companion().connected({ proven: true, grant: COMPANION.grant }))).toEqual([
      { type: "hello", minor: SESSION_MINOR, afterSeq: 0, client: "test-browser/1.0", grant: COMPANION.grant, caps: HELLO_CAPS },
    ]);
    expect(sent(companion().connected({ grant: COMPANION.grant }))).toEqual([
      { type: "hello", minor: SESSION_MINOR, afterSeq: 0, client: "test-browser/1.0", caps: HELLO_CAPS },
    ]);
    expect(sent(device().connected({ proven: true, grant: COMPANION.grant }))[0]).toEqual({
      type: "hello",
      minor: SESSION_MINOR,
      afterSeq: 0,
      caps: HELLO_CAPS,
    });
  });

  it("waits at the welcome for its proof, sending nothing else, not even what the person wrote meanwhile", () => {
    const chat = companion();
    chat.connected();
    chat.send("hello from the browser");
    const step = feed(chat, challenged);
    expect(step.events).toEqual([{ kind: "challenge", activationKey: KEY, challenge: CHALLENGE }]);
    expect(step.frames).toEqual([]);
    expect(chat.isOpen).toBe(false);
    expect(chat.send("and this").frames).toEqual([]);
    expect(chat.typing().frames).toEqual([]);
    expect(chat.keepalive().frames).toEqual([]);
  });

  it("sends its proof, then at the welcome after it a barrier and what waited, and knows the sync is over at the barrier's pong", () => {
    const chat = companion();
    chat.connected();
    chat.send("hello from the browser");
    feed(chat, challenged);
    const step = chat.prove(CHALLENGE, COMPANION);
    expect(sent(step)).toEqual([{ type: "companion", ...COMPANION }]);
    expect(chat.isOpen).toBe(false);
    expect(chat.send("while it checks").frames).toEqual([]);
    const welcomed = feed(chat, proven);
    expect(kinds(welcomed)).toEqual(["welcome"]);
    expect(sent(welcomed)).toEqual([
      { type: "ping" },
      { type: "send", clientMessageId: "msg-1", text: "hello from the browser" },
      { type: "send", clientMessageId: "msg-2", text: "while it checks" },
    ]);
    expect(welcomed.frames[0]).toBe(BARRIER_WIRE);
    expect(chat.isOpen).toBe(true);
    expect(chat.isSyncing).toBe(true);
    expect(feed(chat, idle).frames).toEqual([]);
    expect(kinds(feed(chat, pong))).toEqual(["synced"]);
    expect(chat.isSyncing).toBe(false);
    expect(sent(chat.send("now"))).toEqual([{ type: "send", clientMessageId: "msg-3", text: "now" }]);
  });

  it("opens only at the welcome after its proof: not at a pong, a refusal, a presence or another challenge", () => {
    const chat = companion();
    chat.connected();
    chat.send("waiting");
    feed(chat, challenged);
    chat.prove(CHALLENGE, COMPANION);
    expect(feed(chat, pong, { type: "error", code: "invalid_frame", version: "1.20" }, idle, challenged).frames).toEqual([]);
    expect(chat.isOpen).toBe(false);
    expect(feed(chat, { type: "companion_refused", code: "unavailable" }).frames).toEqual([]);
    expect(chat.isOpen).toBe(false);
  });

  it("reads the welcome after its proof as a client reads its connection's: a transcript reset replays from the start", () => {
    const chat = new ChatSession({ afterSeq: 7, now: () => AT, newId: () => "msg-1", companion: true });
    expect(sent(chat.connected())).toEqual([{ type: "hello", minor: SESSION_MINOR, afterSeq: 7, caps: HELLO_CAPS }]);
    feed(chat, challenged);
    chat.prove(CHALLENGE, COMPANION);
    expect(feed(chat, { ...proven, latestSeq: 3 }).events).toEqual([{ kind: "welcome", latestSeq: 3, isReset: true }]);
    expect(chat.highestSeq).toBe(0);
  });

  it("takes a welcome with no challenge before its proof as a Sylo that takes no companion now", () => {
    const chat = companion();
    chat.connected();
    expect(feed(chat, proven).events).toEqual([{ kind: "companion_refused", code: "unavailable" }]);
    feed(chat, challenged);
    expect(feed(chat, proven).events).toEqual([{ kind: "companion_refused", code: "unavailable" }]);
    expect(chat.isOpen).toBe(false);
  });

  it("sends no proof made for another connection, nor one after its connection closed", () => {
    const chat = companion();
    chat.connected();
    feed(chat, challenged);
    expect(chat.prove("d".repeat(43), COMPANION).frames).toEqual([]);
    expect(chat.isOpen).toBe(false);
    chat.disconnected();
    expect(chat.prove(CHALLENGE, COMPANION).frames).toEqual([]);
    chat.connected();
    expect(chat.prove(CHALLENGE, COMPANION).frames).toEqual([]);
  });

  it("takes a welcome with no challenge as a Sylo that takes no companion now, and tries again later", () => {
    for (const welcome of [
      { type: "welcome", minor: 19, latestSeq: 0, serverMinor: 19, activationKey: KEY },
      { type: "welcome", minor: COMPANION_MINOR, latestSeq: 0, serverMinor: COMPANION_MINOR },
      { type: "welcome", minor: COMPANION_MINOR, serverMinor: COMPANION_MINOR, challenge: CHALLENGE },
    ] satisfies ServerFrame[]) {
      const chat = companion();
      chat.connected();
      const step = feed(chat, welcome);
      expect(step.events.at(-1)).toEqual({ kind: "companion_refused", code: "unavailable" });
      expect(step.shouldReconnect).toBe(true);
      expect(chat.hasEnded).toBe(false);
      expect(chat.isOpen).toBe(false);
    }
  });

  it("tries again after a refusal for now, and ends its login after any other", () => {
    const chat = companion();
    chat.connected();
    feed(chat, challenged);
    expect(feed(chat, { type: "companion_refused", code: "unavailable" }).events).toEqual([{ kind: "companion_refused", code: "unavailable" }]);
    expect(chat.hasEnded).toBe(false);
    for (const code of ["cancelled", "expired", "unknown_key", "wrong_challenge"]) {
      const refused = companion();
      refused.connected();
      feed(refused, challenged);
      expect(feed(refused, { type: "companion_refused", code }).events).toEqual([{ kind: "companion_refused", code }]);
      expect(refused.hasEnded).toBe(true);
    }
  });

  it("ends its login when the grant ends, however it ends", () => {
    for (const reason of ["ended", "expired", "removed"] as const) {
      const chat = opened();
      expect(feed(chat, { type: "companion_end", reason }).events).toEqual([{ kind: "companion_end", reason }]);
      expect(chat.hasEnded).toBe(true);
    }
  });

  it("sends nothing only a full device sends, and says so as your Sylo would refuse it", () => {
    const chat = opened(companion(signer));
    expect(feed(chat, { type: "rekey", activationKey: KEY }).frames).toEqual([]);
    const refusals = (step: Step) => ({ frames: step.frames, events: step.events });
    expect(refusals(chat.approve("card-1", "a".repeat(80)))).toEqual({ frames: [], events: [{ kind: "refused", code: "device_required" }] });
    expect(refusals(chat.signRoutine("card-2", "r".repeat(80)))).toEqual({ frames: [], events: [{ kind: "refused", code: "device_required" }] });
    expect(refusals(chat.renewRoutine("R".repeat(22), "r".repeat(80), "I".repeat(43)))).toEqual({
      frames: [],
      events: [{ kind: "refused", code: "device_required" }],
    });
    expect(refusals(chat.connectAccount("connect-1", "google", "read", "web"))).toEqual({
      frames: [],
      events: [
        { kind: "refused", code: "device_required" },
        { kind: "account_not_sent", connectId: "connect-1" },
      ],
    });
    expect(refusals(chat.disconnectAccount("connect-2", "conn-1")).events.at(-1)).toEqual({ kind: "account_not_sent", connectId: "connect-2" });
    expect(refusals(chat.setAutonomy("op-1", "proactive", 1, "store-1"))).toEqual({
      frames: [],
      events: [{ kind: "autonomy_result", opId: "op-1", outcome: "refused", code: "device_required" }],
    });
    const asked = feed(chat, { type: "intent_request", requestId: "req-1", scope: "files", state: "open", reason: "use" });
    expect(asked.frames).toEqual([]);
  });

  it("lists and reads a computer's sessions, and on a Sylo that did not say remote_any_client is refused, as it would refuse it, every Remote ask that acts on the computer: speaking, starting, ending a turn and asking for its models (rules 844 and 1044)", () => {
    const chat = companion();
    chat.connected();
    feed(chat, { ...challenged, minor: REMOTE_MODELS_MINOR, serverMinor: REMOTE_MODELS_MINOR });
    chat.prove(CHALLENGE, COMPANION);
    feed(chat, { ...proven, minor: REMOTE_MODELS_MINOR, serverMinor: REMOTE_MODELS_MINOR }, idle, pong);
    expect(sent(chat.remote({ type: "remote_list", requestId: "rq-1" }))).toEqual([{ type: "remote_list", requestId: "rq-1" }]);
    const acts = [
      { type: "remote_models", requestId: "rq-2", hostId: "host-1" },
      { type: "remote_interrupt", requestId: "rq-3", hostId: "host-1", run: "r0000000000000001" },
      { type: "remote_send", requestId: "rq-4", hostId: "host-1", run: "r0000000000000001", text: "go" },
    ] as const;
    for (const frame of acts) {
      const step = chat.remote(frame);
      expect(step.frames).toEqual([]);
      // told as your Sylo would refuse it, and the request itself is settled in the same step (no wait for an answer that cannot come)
      expect(step.events).toEqual([
        { kind: "refused", code: "device_required" },
        { kind: "remote_not_sent", requestId: frame.requestId, code: "device_required" },
      ]);
    }
  });

  // Capability `remote_any_client` (rules 253 and 844): a browser's companion is a full Remote client where its connection said so, and where it did not (an older Sylo)
  // every ask that acts on the computer is settled in the step, device_required, never waited on. `remote_companion_files` opens nothing now.
  describe("asking the computer to act, on a connection that said remote_any_client", () => {
    const Session = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
    const File = { type: "remote_file", requestId: "rq-9", hostId: "host-1", session: Session, path: "~/a/plan.md", part: 1 } as const;
    const acts = [
      { type: "remote_send", requestId: "rq-1", hostId: "host-1", session: Session, text: "go" },
      { type: "remote_send", requestId: "rq-1b", hostId: "host-1", run: "r0000000000000001", text: "go", mode: "acceptEdits", model: "opus" },
      { type: "remote_start", requestId: "rq-2", hostId: "host-1", folder: "~/a", text: "go" },
      { type: "remote_interrupt", requestId: "rq-3", hostId: "host-1", run: "r0000000000000001" },
      File,
      { type: "remote_models", requestId: "rq-5", hostId: "host-1" },
      { type: "remote_setup", requestId: "rq-6", hostId: "host-1", do: "enable" },
    ] as const;
    const openedWith = (caps: string[] | undefined) => {
      const chat = companion();
      chat.connected();
      feed(chat, challenged);
      chat.prove(CHALLENGE, COMPANION);
      feed(chat, { ...proven, minor: CAPS_MINOR, serverMinor: CAPS_MINOR, ...(caps === undefined ? {} : { caps }) } as ServerFrame, idle, pong);
      return chat;
    };

    it("sends every one on the wire exactly as a full device's connection does", () => {
      const chat = openedWith(["remote_any_client"]);
      for (const frame of acts) {
        const step = chat.remote(frame);
        expect(sent(step), frame.type).toEqual([frame]);
        expect(
          step.events.filter((event) => event.kind === "remote_not_sent" || event.kind === "refused"),
          frame.type,
        ).toEqual([]);
      }
    });

    it("settles every one at once, device_required, on a connection that did not say it, with nothing on the wire and no wait", () => {
      const chat = openedWith(undefined);
      for (const frame of acts) {
        const step = chat.remote(frame);
        expect(step.frames, frame.type).toEqual([]);
        expect(step.events, frame.type).toContainEqual({ kind: "remote_not_sent", requestId: frame.requestId, code: "device_required" });
      }
    });

    it("is not opened by the earlier remote_companion_files, which is a name kept and does nothing", () => {
      const chat = openedWith(["remote_companion_files"]);
      for (const frame of acts) {
        const step = chat.remote(frame);
        expect(step.frames, frame.type).toEqual([]);
        expect(step.events, frame.type).toContainEqual({ kind: "remote_not_sent", requestId: frame.requestId, code: "device_required" });
      }
    });
  });

  it("takes no device list: that is for the full devices", () => {
    const chat = opened();
    expect(kinds(feed(chat, { type: "devices", devices: [], logins: [] }))).toEqual([]);
    expect(chat.devices).toBeUndefined();
  });
});

describe("the device list and a removal, on a full device", () => {
  const listed: ServerFrame = {
    type: "devices",
    devices: [{ device: "D".repeat(22), seen: AT }],
    logins: [{ grant: "G".repeat(43), device: "D".repeat(22), exp: AT + 43_200_000, first: AT, open: 1 }],
  };

  it("holds the list your Sylo says, the latest each time", () => {
    const chat = device();
    chat.connected();
    const step = feed(chat, { type: "welcome", minor: COMPANION_MINOR, latestSeq: 0, serverMinor: COMPANION_MINOR }, listed);
    expect(step.events.at(-1)).toEqual({ kind: "devices", devices: { type: "devices", devices: listed.devices, logins: listed.logins } });
    expect(chat.devices?.logins).toHaveLength(1);
  });

  it("connects no more once your Sylo says this device was removed", () => {
    const chat = device();
    chat.connected();
    feed(chat, { type: "welcome", minor: COMPANION_MINOR, latestSeq: 0, serverMinor: COMPANION_MINOR });
    const removed = { type: "device_removed", device: "D".repeat(22), at: AT } as const;
    expect(feed(chat, removed).events).toEqual([{ kind: "device_removed", removed }]);
    expect(chat.hasEnded).toBe(true);
  });

  it("takes no companion's frames: they aren't its", () => {
    const chat = device();
    chat.connected();
    feed(chat, { type: "welcome", minor: COMPANION_MINOR, latestSeq: 0, serverMinor: COMPANION_MINOR });
    expect(kinds(feed(chat, { type: "companion_end", reason: "ended" }, { type: "companion_refused", code: "expired" }))).toEqual([]);
    expect(chat.hasEnded).toBe(false);
  });
});

describe("a companion's change to the record of apps (rules 253 and 836, capability companion_offered_apps)", () => {
  const provenWith = (caps: string[]): ServerFrame => ({ ...proven, minor: CAPS_MINOR, serverMinor: CAPS_MINOR, caps }) as ServerFrame;
  const open = (caps: string[]): ChatSession => {
    const chat = companion();
    chat.connected();
    feed(chat, { ...challenged, minor: CAPS_MINOR, serverMinor: CAPS_MINOR } as ServerFrame);
    chat.prove(CHALLENGE, COMPANION);
    feed(chat, provenWith(caps), idle, pong);
    return chat;
  };
  const music = {
    apps: [
      { app: "chat", place: "tab" as const },
      { app: "music", place: "tab" as const },
    ],
  };
  const remote = {
    apps: [
      { app: "chat", place: "tab" as const },
      { app: "remote", place: "tab" as const },
    ],
  };

  it("sends the add of Music once the server said it takes one, and refuses it, sending nothing, before", () => {
    const takes = open(["companion_offered_apps"]);
    expect(takes.refusesApps(music)).toBeUndefined();
    const step = takes.setApps(music);
    expect(sent(step).map((frame) => frame.type)).toEqual(["apps_set"]);
    expect(step.events.filter((event) => event.kind === "refused")).toEqual([]);

    const old = open([]);
    expect(old.refusesApps(music)).toBe("device_required");
    const refused = old.setApps(music);
    expect(refused.frames).toEqual([]);
    expect(refused.events).toContainEqual({ kind: "refused", code: "device_required" });
  });

  it("still refuses any other app, however the server answered", () => {
    const takes = open(["companion_offered_apps"]);
    expect(takes.refusesApps(remote)).toBe("device_required");
    const refused = takes.setApps(remote);
    expect(refused.frames).toEqual([]);
    expect(refused.events).toContainEqual({ kind: "refused", code: "device_required" });
  });
});
