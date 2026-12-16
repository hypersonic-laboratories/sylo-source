// A connection a server a person runs for themselves proves (capability `server_proof`, rules 1168 and 1169), on the client's side: the session sends the
// nonce the device's core drew, and signs for a `welcome` or a `rekey` only once the core passed its proof. An install with no proofs to make says and does
// exactly what it did before, byte for byte.
import { describe, expect, it } from "vitest";
import { ADVERTISED_CAPS, CAPS_MINOR, INSTALL_CAPS } from "./caps.ts";
import { decodeClientFrame, encodeServerFrame } from "./codec.ts";
import type { ServerFrame, SessionFrame } from "./frames.ts";
import { ChatSession, SESSION_MINOR, type ServerProofs, type SessionSigner, type Step } from "./session.ts";

const NONCE = "n".repeat(43);
const NEXT_NONCE = "m".repeat(43);
const FIRST = "first-activation";
const SECOND = "second-activation";
const INJECTED = "injected-activation";
/** The proof the fake core passes for each activation key object, on the connection whose nonce is `NONCE` or `NEXT_NONCE`. */
const PROOF_OF: Readonly<Record<string, string>> = { [FIRST]: "proof-of-first", [SECOND]: "proof-of-second" };
const SESSION: SessionFrame = { type: "session", intent: "intent", sealedKeys: "keys" };
/** A socket whose own proof of the server, asked just before it, said it is a proven connection. */
const PROVEN = { serverProof: true } as const;

const settledCaps = (...extra: string[]) => [...ADVERTISED_CAPS, ...extra].sort();
// A member given as undefined is left out, as the wire has no undefined.
const welcome = (members: { readonly [Name in keyof Extract<ServerFrame, { type: "welcome" }>]?: unknown } = {}): ServerFrame => {
  const frame = {
    type: "welcome",
    minor: CAPS_MINOR,
    latestSeq: 0,
    activationKey: FIRST,
    serverMinor: CAPS_MINOR,
    caps: settledCaps("server_proof"),
    serverProof: PROOF_OF[FIRST],
    ...members,
  };
  return Object.fromEntries(Object.entries(frame).filter(([, value]) => value !== undefined)) as ServerFrame;
};
const plainWelcome: ServerFrame = { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, activationKey: FIRST, serverMinor: CAPS_MINOR, caps: settledCaps() };

/**
 * A fake of the device's core: it draws the nonces it is told, and passes a proof only when it is the one made for the frame's activation, as the core does
 * for a proof whose `aud` names it; anything else is the code it is set to refuse with, `wrong_audience` unless told otherwise.
 */
function fakeCore(nonces: (string | undefined)[], refuseWith = "wrong_audience") {
  const calls: string[] = [];
  const proofs: ServerProofs = {
    opened: () => {
      const nonce = nonces.shift();
      calls.push(`opened ${nonce ?? "none"}`);
      return nonce;
    },
    check: (activationKey, proof) => {
      calls.push(`check ${activationKey}`);
      return PROOF_OF[activationKey] === proof ? { ok: true } : { ok: false, code: refuseWith };
    },
    closed: () => {
      calls.push("closed");
    },
  };
  return { calls, proofs };
}

function signerFor(calls: string[]): SessionSigner {
  return {
    session: (activationKey) => {
      calls.push(`sign ${activationKey}`);
      return SESSION;
    },
    subIntent: (activationKey, scope) => {
      calls.push(`sub ${scope} ${activationKey}`);
      return { ...SESSION, intent: "c3Vi" };
    },
  };
}

function chatWith(options: { readonly calls?: string[]; readonly proofs?: ServerProofs } = {}): ChatSession {
  let next = 0;
  return new ChatSession({
    afterSeq: 0,
    client: "test/1",
    zone: () => "Europe/London",
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    signer: signerFor(options.calls ?? []),
    ...(options.proofs === undefined ? {} : { serverProofs: options.proofs }),
  });
}

function feed(chat: ChatSession, ...frames: ServerFrame[]): Step {
  let last: Step = { frames: [], events: [], shouldReconnect: false };
  for (const frame of frames) {
    last = chat.received(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(settledCaps("server_proof")) }));
  }
  return last;
}

function typesOf(step: Step): string[] {
  return step.frames.map((text) => {
    const decoded = decodeClientFrame(text);
    return decoded.ok ? decoded.frame.type : `refused ${decoded.code}`;
  });
}

describe("an install with no connection proofs", () => {
  it("is not said in any build's capabilities", () => {
    expect(INSTALL_CAPS).toEqual(["server_proof"]);
    expect(ADVERTISED_CAPS).not.toContain("server_proof");
  });

  it("says the hello it always said, byte for byte, whether it has no proofs or a pin whose server proves no connection", () => {
    const before = JSON.stringify({
      v: 1,
      type: "hello",
      minor: SESSION_MINOR,
      afterSeq: 0,
      client: "test/1",
      zone: "Europe/London",
      caps: ADVERTISED_CAPS.filter((name) => name !== "signin_answers"),
    });
    const none = chatWith();
    const unproven = fakeCore([undefined]);
    const pinned = chatWith({ proofs: unproven.proofs });
    expect(none.connected().frames[0]).toBe(before);
    expect(pinned.connected().frames[0]).toBe(before);
    // a socket its own proof didn't say is proven: no nonce is drawn for it
    expect(unproven.calls).toEqual(["closed"]);
  });

  it("signs for a welcome and a rekey as it always did, checking nothing, and sends the same bytes as an install with no pin", () => {
    const run = (proofs: ServerProofs | undefined) => {
      const calls: string[] = [];
      const chat = chatWith({ calls, ...(proofs === undefined ? {} : { proofs }) });
      const sent = [...chat.connected().frames];
      sent.push(...feed(chat, plainWelcome).frames);
      sent.push(...feed(chat, { type: "rekey", activationKey: SECOND }).frames);
      return { sent, calls };
    };
    const unproven = fakeCore([undefined]);
    const none = run(undefined);
    const pinned = run(unproven.proofs);
    expect(pinned.sent).toEqual(none.sent);
    expect(none.calls).toEqual([`sign ${FIRST}`, `sign ${SECOND}`]);
    expect(unproven.calls.filter((call) => call.startsWith("check"))).toEqual([]);
  });
});

describe("a proven connection's hello", () => {
  it("names server_proof among the build's capabilities, in order, and carries the nonce the core drew", () => {
    const core = fakeCore([NONCE]);
    const hello = decodeClientFrame(chatWith({ proofs: core.proofs }).connected(PROVEN).frames[0] ?? "");
    expect(hello.ok && hello.frame).toMatchObject({
      type: "hello",
      caps: settledCaps("server_proof").filter((name) => name !== "signin_answers"),
      serverNonce: NONCE,
    });
  });

  it("draws a new nonce for each connection, dropping the one before, and drops it when the connection closes", () => {
    const core = fakeCore([NONCE, NEXT_NONCE]);
    const chat = chatWith({ proofs: core.proofs });
    chat.connected(PROVEN);
    chat.disconnected();
    const hello = decodeClientFrame(chat.connected(PROVEN).frames[0] ?? "");
    expect(hello.ok && hello.frame.type === "hello" && hello.frame.serverNonce).toBe(NEXT_NONCE);
    expect(core.calls).toEqual(["closed", `opened ${NONCE}`, "closed", "closed", `opened ${NEXT_NONCE}`]);
  });

  it("names server_proof even after a hello an older Sylo refused, and that refusal ends the connection for good", () => {
    const core = fakeCore([NONCE]);
    const chat = chatWith({ proofs: core.proofs });
    chat.connected(PROVEN);
    const step = feed(chat, { type: "error", code: "invalid_frame", version: "1.273" });
    expect(step.events).toContainEqual({ kind: "server_unproven", frame: "welcome", code: "invalid_frame" });
    expect(chat.serverUnproven).toBe("invalid_frame");
  });

  it("refused for anything else goes the way of a lost connection: not stopped, and the next socket's hello asks for its proofs again", () => {
    const core = fakeCore([NONCE, NEXT_NONCE]);
    const chat = chatWith({ proofs: core.proofs });
    chat.connected(PROVEN);
    const step = feed(chat, { type: "error", code: "malformed", version: "1.273" });
    expect(step.events).not.toContainEqual(expect.objectContaining({ kind: "server_unproven" }));
    expect(chat.serverUnproven).toBeUndefined();
    chat.disconnected();
    const hello = decodeClientFrame(chat.connected(PROVEN).frames[0] ?? "");
    expect(hello.ok && hello.frame).toMatchObject({ type: "hello", caps: ["server_proof"], serverNonce: NEXT_NONCE });
  });

  it("carries no nonce where the core drew none: the connection proves nothing, and its welcome is refused, ending it for good", () => {
    const calls: string[] = [];
    const chat = chatWith({ calls, proofs: fakeCore([undefined]).proofs });
    chat.send("Hello");
    const hello = decodeClientFrame(chat.connected(PROVEN).frames[0] ?? "");
    expect(hello.ok && hello.frame).not.toHaveProperty("serverNonce");
    const step = feed(chat, welcome());
    expect(step.frames).toEqual([]);
    expect(calls).toEqual([]);
    expect(step.events).toContainEqual({ kind: "server_unproven", frame: "welcome", code: "no_nonce" });
    expect(chat.serverUnproven).toBe("no_nonce");
  });
});

describe("a proven connection's welcome", () => {
  it("is checked in the core before anything is sent: the session first, signed for its activation, then what waited", () => {
    const calls: string[] = [];
    const core = fakeCore([NONCE]);
    const chat = chatWith({ calls, proofs: core.proofs });
    chat.send("Hello");
    chat.connected(PROVEN);
    const step = feed(chat, welcome());
    expect([...core.calls.filter((call) => call.startsWith("check")), ...calls]).toEqual([`check ${FIRST}`, `sign ${FIRST}`]);
    const types = typesOf(step);
    expect(types[0]).toBe("session");
    expect(types.indexOf("send")).toBeGreaterThan(0);
    expect(chat.serverUnproven).toBeUndefined();
    expect(chat.isOpen).toBe(true);
  });

  for (const [what, frame, code] of [
    ["carries no proof", welcome({ serverProof: undefined }), "missing"],
    ["carries a proof the core refuses", welcome({ serverProof: PROOF_OF[SECOND] ?? "" }), "wrong_audience"],
    ["names another activation than its proof's", welcome({ activationKey: INJECTED }), "wrong_audience"],
    ["didn't settle the capability", { ...plainWelcome, caps: settledCaps() }, "missing"],
    ["carries no activation key", { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, caps: settledCaps("server_proof") }, "missing"],
  ] as const) {
    it(`that ${what} opens nothing, sends and signs nothing, and ends the connection for good`, () => {
      const calls: string[] = [];
      const chat = chatWith({ calls, proofs: fakeCore([NONCE]).proofs });
      chat.send("Hello");
      chat.connected(PROVEN);
      const step = feed(chat, frame as ServerFrame);
      expect(step.frames).toEqual([]);
      expect(calls).toEqual([]);
      expect(step.events).toContainEqual({ kind: "server_unproven", frame: "welcome", code });
      expect(chat.serverUnproven).toBe(code);
      expect(chat.isOpen).toBe(false);
      expect(chat.pending.length).toBe(1);
    });
  }

  it("is checked again on the next connection, which is started afresh", () => {
    const chat = chatWith({ proofs: fakeCore([NONCE, NEXT_NONCE]).proofs });
    chat.connected(PROVEN);
    feed(chat, welcome({ serverProof: undefined }));
    chat.disconnected();
    chat.connected(PROVEN);
    expect(chat.serverUnproven).toBeUndefined();
    feed(chat, welcome());
    expect(chat.isOpen).toBe(true);
  });
});

describe("before a proven connection's welcome", () => {
  it("a rekey is neither checked nor signed for, and the welcome that follows is checked as ever", () => {
    const calls: string[] = [];
    const core = fakeCore([NONCE]);
    const chat = chatWith({ calls, proofs: core.proofs });
    chat.connected(PROVEN);
    const step = feed(chat, { type: "rekey", activationKey: SECOND, serverProof: PROOF_OF[SECOND] ?? "" });
    expect(step.frames).toEqual([]);
    expect([...core.calls.filter((call) => call.startsWith("check")), ...calls]).toEqual([]);
    feed(chat, welcome());
    expect([...core.calls.filter((call) => call.startsWith("check")), ...calls]).toEqual([`check ${FIRST}`, `sign ${FIRST}`]);
  });

  it("a key request names no activation: the last connection's is forgotten, and the request is answered once this welcome is proven", () => {
    const calls: string[] = [];
    const chat = chatWith({ calls, proofs: fakeCore([NONCE, NEXT_NONCE]).proofs });
    chat.connected(PROVEN);
    feed(chat, welcome());
    chat.disconnected();
    expect(chat.activationKey).toBeUndefined();
    chat.connected(PROVEN);
    calls.length = 0;
    const request = { type: "intent_request", requestId: "req-1", state: "open", scope: "files", reason: "use" } as const;
    const step = feed(chat, request);
    expect(step.frames).toEqual([]);
    expect(calls).toEqual([]);
    feed(chat, welcome({ activationKey: SECOND, serverProof: PROOF_OF[SECOND] }), request);
    expect(calls).toEqual([`sign ${SECOND}`, `sub files ${SECOND}`]);
  });

  it("a key request names no activation an unproven connection before it named either", () => {
    const calls: string[] = [];
    const chat = chatWith({ calls, proofs: fakeCore([NONCE]).proofs });
    chat.connected();
    feed(chat, plainWelcome);
    chat.disconnected();
    chat.connected(PROVEN);
    calls.length = 0;
    expect(chat.activationKey).toBeUndefined();
    const step = feed(chat, { type: "intent_request", requestId: "req-1", state: "open", scope: "files", reason: "use" });
    expect(step.frames).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe("a proven connection's rekey", () => {
  function opened() {
    const calls: string[] = [];
    const core = fakeCore([NONCE]);
    const chat = chatWith({ calls, proofs: core.proofs });
    chat.connected(PROVEN);
    feed(chat, welcome());
    calls.length = 0;
    core.calls.length = 0;
    return { chat, calls, core };
  }

  it("is signed for once the core passed its proof, and a sub-intent then goes to its activation", () => {
    const { chat, calls, core } = opened();
    const step = feed(chat, { type: "rekey", activationKey: SECOND, serverProof: PROOF_OF[SECOND] ?? "" });
    expect(typesOf(step)).toContain("session");
    feed(chat, { type: "intent_request", requestId: "req-1", state: "open", scope: "files", reason: "use" });
    expect([...core.calls, ...calls]).toEqual([`check ${SECOND}`, `sign ${SECOND}`, `sub files ${SECOND}`]);
    expect(chat.activationKey).toBe(SECOND);
  });

  for (const [what, frame, code] of [
    ["with no proof", { type: "rekey", activationKey: INJECTED }, "missing"],
    [
      "whose proof is the welcome's, replayed for another activation",
      { type: "rekey", activationKey: INJECTED, serverProof: PROOF_OF[FIRST] ?? "" },
      "wrong_audience",
    ],
    ["whose proof the core refuses", { type: "rekey", activationKey: SECOND, serverProof: PROOF_OF[FIRST] ?? "" }, "wrong_audience"],
  ] as const) {
    it(`${what} is ignored and said: nothing is signed, and a sub-intent still goes to the activation proven last`, () => {
      const { chat, calls } = opened();
      const step = feed(chat, frame as ServerFrame);
      expect(typesOf(step)).not.toContain("session");
      expect(step.events).toContainEqual({ kind: "server_unproven", frame: "rekey", code });
      feed(chat, { type: "intent_request", requestId: "req-1", state: "open", scope: "files", reason: "use" });
      expect(calls).toEqual([`sub files ${FIRST}`]);
      expect(chat.activationKey).toBe(FIRST);
      expect(chat.serverUnproven).toBeUndefined();
      expect(chat.isOpen).toBe(true);
    });
  }

  it("as a second welcome is checked as the first: with its proof the connection moves to it, and with none the connection ends for good", () => {
    const { chat, calls, core } = opened();
    feed(chat, welcome({ activationKey: SECOND, serverProof: PROOF_OF[SECOND] }));
    expect([...core.calls, ...calls]).toEqual([`check ${SECOND}`, `sign ${SECOND}`]);
    expect(chat.activationKey).toBe(SECOND);
    calls.length = 0;
    const step = feed(chat, welcome({ activationKey: INJECTED, serverProof: undefined }));
    expect(step.frames).toEqual([]);
    expect(calls).toEqual([]);
    expect(step.events).toContainEqual({ kind: "server_unproven", frame: "welcome", code: "missing" });
    expect(chat.serverUnproven).toBe("missing");
    expect(chat.activationKey).toBe(SECOND);
  });

  it("that names an activation the connection moved past is the core's superseded_activation, ignored likewise", () => {
    const calls: string[] = [];
    const core = fakeCore([NONCE], "superseded_activation");
    const chat = chatWith({ calls, proofs: core.proofs });
    chat.connected(PROVEN);
    feed(chat, welcome(), { type: "rekey", activationKey: SECOND, serverProof: PROOF_OF[SECOND] ?? "" });
    const step = feed(chat, { type: "rekey", activationKey: FIRST, serverProof: PROOF_OF[SECOND] ?? "" });
    expect(step.events).toContainEqual({ kind: "server_unproven", frame: "rekey", code: "superseded_activation" });
    expect(calls).toEqual([`sign ${FIRST}`, `sign ${SECOND}`]);
    expect(chat.activationKey).toBe(SECOND);
  });
});
