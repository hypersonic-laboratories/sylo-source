// The models a computer's Claude Code offers (client protocol, rule 1044): the two frames, their limits, who may ask and from which minor, and the session's request.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, receiveClientFrame } from "./codec.ts";
import { CODEC_MINOR, DEVICE_ONLY_TYPES, frameMinor, PROTOCOL_MINOR, REMOTE_ANY_CLIENT_TYPES, type ServerFrame, typeMinors } from "./frames.ts";
import { REMOTE_MODELS_MINOR } from "./remote-models.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 5, 12);
const ask = { type: "remote_models", requestId: "rq-1", hostId: "host-1" } as const;
const list = (models: readonly unknown[]): ServerFrame => ({ type: "remote_model_list", requestId: "rq-1", hostId: "host-1", models }) as ServerFrame;
const serverAccepts = (frame: unknown) => decodeServerFrame(JSON.stringify({ v: 1, ...(frame as object) })).ok;

function opened(minor = REMOTE_MODELS_MINOR): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as const) {
    chat.received(encodeServerFrame(frame, REMOTE_MODELS_MINOR));
  }
  return chat;
}

describe("the models a computer offers", () => {
  it("is minor 227, which the codec, the protocol and the session speak, for both frames", () => {
    expect(REMOTE_MODELS_MINOR).toBe(227);
    expect(CODEC_MINOR).toBeGreaterThanOrEqual(REMOTE_MODELS_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(REMOTE_MODELS_MINOR);
    expect(SESSION_MINOR).toBeGreaterThanOrEqual(REMOTE_MODELS_MINOR);
    expect(frameMinor({ type: "remote_models" })).toBe(REMOTE_MODELS_MINOR);
    expect(typeMinors.get("remote_model_list")).toBe(REMOTE_MODELS_MINOR);
    // a full device asks, and a companion whose connection said remote_any_client: it starts the person's program on the computer (rules 1044 and 253)
    expect(DEVICE_ONLY_TYPES.has("remote_models")).toBe(false);
    expect(REMOTE_ANY_CLIENT_TYPES.has("remote_models")).toBe(true);
  });

  it("asks with a request and a host, and nothing more", () => {
    expect(decodeClientFrame(encodeClientFrame(ask))).toEqual({ ok: true, frame: ask });
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "remote_models", requestId: "rq-1" })).ok).toBe(false);
    expect(decodeClientFrame(JSON.stringify({ v: 1, ...ask, extra: 1 })).ok).toBe(false);
  });

  it("lists up to 20 models, each with a name of its form, a one-line name and an optional one-line description", () => {
    const model = { value: "opus[1m]", name: "Opus (1M context)", description: "For long work" };
    expect(serverAccepts(list([model, { value: "default", name: "Default" }]))).toBe(true);
    expect(serverAccepts(list([]))).toBe(true);
    expect(serverAccepts(list(Array.from({ length: 20 }, (_, index) => ({ value: `m${index}`, name: "M" }))))).toBe(true);
    expect(serverAccepts(list(Array.from({ length: 21 }, (_, index) => ({ value: `m${index}`, name: "M" }))))).toBe(false);
    // a value twice, a value outside the form, an empty or long or multi-line name, a long description, another member
    expect(serverAccepts(list([model, model]))).toBe(false);
    expect(serverAccepts(list([{ ...model, value: "bad value" }]))).toBe(false);
    expect(serverAccepts(list([{ ...model, value: "-x" }]))).toBe(false);
    expect(serverAccepts(list([{ ...model, value: "a".repeat(65) }]))).toBe(false);
    expect(serverAccepts(list([{ ...model, name: "" }]))).toBe(false);
    expect(serverAccepts(list([{ ...model, name: "n".repeat(61) }]))).toBe(false);
    expect(serverAccepts(list([{ ...model, name: "n".repeat(60) }]))).toBe(true);
    expect(serverAccepts(list([{ ...model, name: "two\nlines" }]))).toBe(false);
    expect(serverAccepts(list([{ ...model, description: "d".repeat(201) }]))).toBe(false);
    expect(serverAccepts(list([{ ...model, description: "d".repeat(200) }]))).toBe(true);
    expect(serverAccepts(list([{ ...model, description: "" }]))).toBe(false);
    expect(serverAccepts(list([{ ...model, extra: 1 }]))).toBe(false);
  });

  it("is told to a connection of 227 or more, and refused below as an unknown frame", () => {
    const frame = list([{ value: "opus", name: "Opus" }]);
    expect(encodeServerFrame(frame, REMOTE_MODELS_MINOR)).toContain("remote_model_list");
    expect(() => encodeServerFrame(frame, REMOTE_MODELS_MINOR - 1)).toThrow();
    const wire = encodeClientFrame(ask);
    expect(receiveClientFrame("open", wire, { role: "client", minor: REMOTE_MODELS_MINOR })).toMatchObject({ ok: true, frame: { type: "remote_models" } });
    expect(receiveClientFrame("open", wire, { role: "companion", minor: REMOTE_MODELS_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
    expect(receiveClientFrame("open", wire, { role: "client", minor: REMOTE_MODELS_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });

  it("takes a start naming a model outside opus, sonnet and haiku only from a connection of 227 or more", () => {
    const start = (model: string) =>
      encodeClientFrame({ type: "remote_start", requestId: "rq-1", hostId: "host-1", folder: "~/a", text: "Go.", model } as never);
    expect(receiveClientFrame("open", start("opus[1m]"), { role: "client", minor: REMOTE_MODELS_MINOR }).ok).toBe(true);
    expect(receiveClientFrame("open", start("opus[1m]"), { role: "client", minor: REMOTE_MODELS_MINOR - 1 })).toEqual({
      ok: false,
      code: "invalid_frame",
      close: false,
    });
    expect(receiveClientFrame("open", start("sonnet"), { role: "client", minor: REMOTE_MODELS_MINOR - 1 }).ok).toBe(true);
  });

  it("goes out from the session once, and is not sent below 227, as any request of Remote that can't travel", () => {
    const chat = opened();
    const step = chat.remote(ask);
    expect(step.frames.map((wire) => decodeClientFrame(wire))).toEqual([{ ok: true, frame: ask }]);
    const told = chat.received(encodeServerFrame(list([{ value: "opus", name: "Opus" }]), REMOTE_MODELS_MINOR));
    expect(told.events).toContainEqual({ kind: "remote", frame: list([{ value: "opus", name: "Opus" }]) });
    const old = opened(REMOTE_MODELS_MINOR - 1);
    const refused = old.remote(ask);
    expect(refused.frames).toEqual([]);
    expect(refused.events).toEqual([{ kind: "remote_not_sent", requestId: "rq-1" }]);
  });
});
