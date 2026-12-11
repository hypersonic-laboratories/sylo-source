// The person's own model on the computer their Sylo lives on (client protocol, rules 1070 to 1073): the choice's frames with the app and the room and no key, the
// sealed record that holds them, what a connection below `MODEL_LOCAL_MINOR` is sent and may say, and the session's refusal to send it what it would not take.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, frameMinor, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import {
  LOCAL_APP_NAMES,
  LOCAL_CONTEXT,
  MAX_LOCAL_CONTEXT,
  MIN_LOCAL_CONTEXT,
  MODEL_LINK_MINOR,
  MODEL_LOCAL_MINOR,
  MODEL_OPENAI_MINOR,
  modelProviders,
  modelProvidersBeforeLocal,
  modelRecordSchema,
  takesNoKey,
} from "./model.ts";
import { ChatSession, SESSION_MINOR } from "./session.ts";

const AT = Date.UTC(2026, 10, 5, 12);
const local = { app: "ollama", context: LOCAL_CONTEXT } as const;

const set: ClientFrame = { type: "model_set", opId: "op-1", version: 1, use: "key", provider: "local", model: "qwen3:30b", local, fallback: true };

const settings: ServerFrame = {
  type: "model_settings",
  version: 2,
  at: AT,
  use: "key",
  provider: "local",
  model: "qwen3:30b",
  local,
  fallback: true,
  connections: [
    { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: false },
    { provider: "openai", name: "OpenAI", model: "gpt-x", tail: "cdef", state: "ok", line: "Connected", answering: false },
    { provider: "local", name: "Local model", model: "qwen3:30b", app: "ollama", state: "ok", line: "Connected", answering: true },
  ],
  offered: ["openai", "local"],
};

function opened(minor = SESSION_MINOR): ChatSession {
  const chat = new ChatSession({ afterSeq: 0, now: () => AT, newId: () => "msg-1" });
  chat.connected();
  for (const frame of [
    { type: "welcome", minor, latestSeq: 0, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
  ] as const) {
    chat.received(encodeServerFrame(frame));
  }
  return chat;
}

describe("the local provider", () => {
  it("is the last of the providers, takes no key, and is the one a connection below its minor does not know", () => {
    expect(modelProviders.at(-1)).toBe("local");
    expect(takesNoKey("local")).toBe(true);
    expect(modelProvidersBeforeLocal).toEqual(modelProviders.filter((provider) => provider !== "local"));
    expect(MODEL_LOCAL_MINOR).toBe(241);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(MODEL_LOCAL_MINOR);
    expect(SESSION_MINOR).toBe(PROTOCOL_MINOR);
    expect(LOCAL_CONTEXT).toBeGreaterThanOrEqual(MIN_LOCAL_CONTEXT);
    expect(LOCAL_CONTEXT).toBeLessThanOrEqual(MAX_LOCAL_CONTEXT);
  });
});

describe("a choice of a local model", () => {
  it("is a model_set with the app and the room and no key, which round-trips", () => {
    expect(decodeClientFrame(encodeClientFrame(set))).toEqual({ ok: true, frame: set });
  });

  it("is refused without its app and room, with them on another provider, with a key, or with an address", () => {
    const base = { v: 1, type: "model_set", opId: "op-1", version: 1, use: "key", provider: "local", model: "qwen3:30b" };
    const wires: Record<string, unknown>[] = [
      { ...base },
      { ...base, provider: "openai", local },
      { ...base, local, apiKey: "sk-example-0123456789" },
      { ...base, local: { ...local, host: "192.0.2.7" } },
      { ...base, local: { ...local, port: 11434 } },
      { ...base, local: { ...local, url: "http://127.0.0.1:11434" } },
      { ...base, local: { app: "llamafile", context: LOCAL_CONTEXT } },
      { ...base, local: { ...local, context: MIN_LOCAL_CONTEXT - 1 } },
      { ...base, local: { ...local, context: MAX_LOCAL_CONTEXT + 1 } },
      { ...base, local: { ...local, context: 32_768.5 } },
    ];
    for (const wire of wires) {
      expect(decodeClientFrame(JSON.stringify(wire)).ok, JSON.stringify(wire)).toBe(false);
    }
    expect(decodeClientFrame(JSON.stringify({ ...base, local: { ...local, context: MIN_LOCAL_CONTEXT } })).ok).toBe(true);
    expect(decodeClientFrame(JSON.stringify({ ...base, local: { ...local, context: MAX_LOCAL_CONTEXT } })).ok).toBe(true);
    expect(decodeClientFrame(JSON.stringify({ ...base, local: { app: "lmstudio", context: LOCAL_CONTEXT } })).ok).toBe(true);
  });

  it("can be forgotten like a connection, and a check of it is no frame: the computer tests its own model", () => {
    const forget = { v: 1, type: "model_set", opId: "op-1", version: 2, use: "sylo", forget: "local" };
    expect(decodeClientFrame(JSON.stringify(forget)).ok).toBe(true);
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "model_key_check", opId: "op-1", provider: "local" })).ok).toBe(false);
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "model_key_check", opId: "op-1", provider: "local", apiKey: "sk-example-0123456789" })).ok).toBe(
      false,
    );
  });

  it("is told to every connection with its app and room, a row with the app and no tail, and no key", () => {
    expect(decodeServerFrame(encodeServerFrame(settings, MODEL_LOCAL_MINOR))).toEqual({ ok: true, frame: settings });
    expect(JSON.stringify(settings.connections?.[2])).not.toMatch(/tail|apiKey|127\.0\.0\.1|localhost/);
    expect(JSON.stringify(settings)).not.toMatch(/apiKey|127\.0\.0\.1|localhost/);
    const wrong = (change: (frame: Record<string, unknown>) => void): ServerFrame => {
      const copy = JSON.parse(JSON.stringify(settings)) as Record<string, unknown>;
      change(copy);
      return copy as unknown as ServerFrame;
    };
    const rows = (frame: Record<string, unknown>): Record<string, unknown>[] => frame.connections as Record<string, unknown>[];
    const rowAt = (frame: Record<string, unknown>, at: number): Record<string, unknown> => {
      const row = rows(frame)[at];
      if (row === undefined) {
        throw new Error("no such row");
      }
      return row;
    };
    for (const bad of [
      wrong((frame) => {
        frame.local = undefined;
      }),
      wrong((frame) => {
        frame.tail = "cdef";
      }),
      wrong((frame) => {
        const { app: _app, ...rest } = rowAt(frame, 2);
        rows(frame)[2] = rest;
      }),
      wrong((frame) => {
        rowAt(frame, 1).app = "ollama";
      }),
      wrong((frame) => {
        rowAt(frame, 2).tail = "cdef";
      }),
      wrong((frame) => {
        frame.provider = "openai";
      }),
    ]) {
      expect(() => encodeServerFrame(bad, MODEL_LOCAL_MINOR)).toThrow(FrameError);
    }
  });

  it("is kept in the sealed record with no key and its app and room, exactly with the local provider", () => {
    const record = { use: "key", selected: "local", connections: [{ provider: "local", model: "qwen3:30b", local }], fallback: true };
    expect(modelRecordSchema.safeParse(record).success).toBe(true);
    const bad = [
      { ...record, connections: [{ provider: "local", model: "qwen3:30b" }] },
      { ...record, connections: [{ provider: "local", model: "qwen3:30b", local, apiKey: "sk-example-0123456789" }] },
      { ...record, selected: "openai", connections: [{ provider: "openai", model: "gpt-x", apiKey: "sk-example-0123456789", local }] },
    ];
    for (const one of bad) {
      expect(modelRecordSchema.safeParse(one).success, JSON.stringify(one)).toBe(false);
    }
  });
});

describe("a connection below the local minor", () => {
  it("is refused the choice, a forget of it and a check of it as invalid, and the same from a connection of the minor is taken", () => {
    const old = { role: "client", minor: MODEL_LOCAL_MINOR - 1 } as const;
    const now = { role: "client", minor: MODEL_LOCAL_MINOR } as const;
    const wire = JSON.stringify({ v: 1, ...set });
    const forget = JSON.stringify({ v: 1, type: "model_set", opId: "op-1", version: 2, use: "sylo", forget: "local" });
    expect(receiveClientFrame("open", wire, old)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", forget, old)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire, now).ok).toBe(true);
    expect(receiveClientFrame("open", forget, now).ok).toBe(true);
    // A key provider and ChatGPT are still taken below it.
    const chatgpt = JSON.stringify({ v: 1, type: "model_set", opId: "op-1", version: 1, use: "key", provider: "chatgpt", model: "gpt-6.1-sol" });
    expect(receiveClientFrame("open", chatgpt, { role: "client", minor: MODEL_LINK_MINOR }).ok).toBe(true);
    expect(receiveClientFrame("open", chatgpt, old).ok).toBe(true);
    // A companion never sets the model.
    expect(receiveClientFrame("open", wire, { role: "companion", minor: MODEL_LOCAL_MINOR })).toMatchObject({ ok: false, code: "device_required" });
  });

  it("reads a local choice as Sylo's model, with no local row, no local offer and no members of its own", () => {
    const read = JSON.parse(encodeServerFrame(settings, MODEL_LOCAL_MINOR - 1)) as Record<string, unknown>;
    expect(read.use).toBe("sylo");
    expect(read.provider).toBeUndefined();
    expect(read.model).toBeUndefined();
    expect(read.local).toBeUndefined();
    expect(read.offered).toEqual(["openai"]);
    const rows = read.connections as { provider: string; answering: boolean; app?: string }[];
    expect(rows.map((row) => row.provider)).toEqual(["sylo", "openai"]);
    expect(rows.find((row) => row.answering)?.provider).toBe("sylo");
    expect(rows.some((row) => row.app !== undefined)).toBe(false);
  });

  it("keeps a connection it knows answering, and drops the local members of a choice that is not local", () => {
    const keyed: ServerFrame = {
      ...(settings as object),
      provider: "openai",
      model: "gpt-x",
      tail: "cdef",
      local: undefined,
      connections: [
        { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: false },
        { provider: "openai", name: "OpenAI", model: "gpt-x", tail: "cdef", state: "ok", line: "Connected", answering: true },
        { provider: "local", name: "Local model", model: "qwen3:30b", app: "ollama", state: "ok", line: "Connected", answering: false },
      ],
    } as unknown as ServerFrame;
    const read = JSON.parse(encodeServerFrame(JSON.parse(JSON.stringify(keyed)) as ServerFrame, MODEL_LOCAL_MINOR - 1)) as Record<string, unknown>;
    expect(read.use).toBe("key");
    expect(read.provider).toBe("openai");
    const rows = read.connections as { provider: string; answering: boolean }[];
    expect(rows.map((row) => row.provider)).toEqual(["sylo", "openai"]);
    expect(rows.find((row) => row.answering)?.provider).toBe("openai");
  });

  it("drops the problem of a local choice, since it has no kind a connection below knows it by", () => {
    const troubled: ServerFrame = { ...(settings as object), problem: { kind: "down", at: AT, fellBack: true } } as ServerFrame;
    const read = JSON.parse(encodeServerFrame(troubled, MODEL_LOCAL_MINOR - 1)) as Record<string, unknown>;
    expect(read.problem).toBeUndefined();
    expect(JSON.parse(encodeServerFrame(troubled, MODEL_LOCAL_MINOR)).problem).toEqual({ kind: "down", at: AT, fellBack: true });
  });

  it("is sent the frame whole at the local minor and above", () => {
    expect(JSON.parse(encodeServerFrame(settings, MODEL_LOCAL_MINOR))).toMatchObject({ provider: "local", local, offered: ["openai", "local"] });
    expect(frameMinor(settings)).toBeLessThanOrEqual(MODEL_LOCAL_MINOR);
  });
});

describe("the session", () => {
  it("sends the choice of a local model only on a connection of the minor, and says offline on another", () => {
    const chat = opened();
    expect(chat.takesLocalModel).toBe(true);
    const step = chat.setModel({ version: 1, use: "key", provider: "local", model: "qwen3:30b", local }, "op-1");
    expect(step.frames.map((text) => JSON.parse(text).type)).toEqual(["model_set"]);
    expect(JSON.parse(step.frames[0] ?? "{}")).toMatchObject({ provider: "local", local });

    const older = opened(MODEL_LOCAL_MINOR - 1);
    expect(older.takesModel).toBe(true);
    expect(older.takesLocalModel).toBe(false);
    const refused = older.setModel({ version: 1, use: "key", provider: "local", model: "qwen3:30b", local }, "op-1");
    expect(refused.frames).toEqual([]);
    expect(refused.events).toContainEqual({ kind: "model_op", op: "set", opId: "op-1", outcome: "offline" });
    const forgotten = older.setModel({ version: 1, use: "sylo", forget: "local" }, "op-2");
    expect(forgotten.frames).toEqual([]);
    // A key provider is still sent to it.
    expect(older.setModel({ version: 1, use: "sylo", forget: "openai" }, "op-3").frames).toHaveLength(1);
  });

  it("hands on the model_settings it is sent, with the local members", () => {
    const chat = opened();
    const step = chat.received(encodeServerFrame(settings));
    expect(step.events).toContainEqual({ kind: "model_settings" });
    expect(chat.modelSettings).toEqual(settings);
  });
});

describe("an app of any kind (the OpenAI format)", () => {
  const other = { app: "openai", context: LOCAL_CONTEXT } as const;
  const otherSet: ClientFrame = { ...set, local: other } as ClientFrame;
  const otherSettings: ServerFrame = {
    ...(settings as object),
    local: other,
    connections: [
      { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: false },
      { provider: "openai", name: "OpenAI", model: "gpt-x", tail: "cdef", state: "ok", line: "Connected", answering: false },
      { provider: "local", name: "Local model", model: "qwen3:30b", app: "openai", state: "ok", line: "Connected", answering: true },
    ],
  } as unknown as ServerFrame;

  it("is the minor 253, a name a person hears, and an app the desktop app does not look for by name", () => {
    expect(MODEL_OPENAI_MINOR).toBe(253);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(MODEL_OPENAI_MINOR);
    expect(SESSION_MINOR).toBe(PROTOCOL_MINOR);
    expect(LOCAL_APP_NAMES.openai).toBe("Another app");
  });

  it("is chosen and told like the others, and still carries no address, port, path or key", () => {
    expect(decodeClientFrame(encodeClientFrame(otherSet))).toEqual({ ok: true, frame: otherSet });
    expect(decodeServerFrame(encodeServerFrame(otherSettings, MODEL_OPENAI_MINOR))).toEqual({ ok: true, frame: otherSettings });
    const base = { v: 1, type: "model_set", opId: "op-1", version: 1, use: "key", provider: "local", model: "qwen3:30b" };
    for (const extra of [
      { address: "http://192.168.1.20:8000/v1" },
      { target: "192.168.1.20" },
      { prefix: "/v1" },
      { key: "sk-example-0123456789" },
      { port: 8000 },
    ]) {
      expect(decodeClientFrame(JSON.stringify({ ...base, local: { ...other, ...extra } })).ok, JSON.stringify(extra)).toBe(false);
    }
  });

  it("is refused from a connection below 253 and taken from one at it, while the two apps it knows are taken below", () => {
    const wire = JSON.stringify({ v: 1, ...otherSet });
    expect(receiveClientFrame("open", wire, { role: "client", minor: MODEL_OPENAI_MINOR - 1 })).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", wire, { role: "client", minor: MODEL_OPENAI_MINOR }).ok).toBe(true);
    expect(receiveClientFrame("open", JSON.stringify({ v: 1, ...set }), { role: "client", minor: MODEL_LOCAL_MINOR }).ok).toBe(true);
  });

  it("is read by a connection below 253 as Sylo's model, with no local row or member, the local offer kept", () => {
    const read = JSON.parse(encodeServerFrame(otherSettings, MODEL_OPENAI_MINOR - 1)) as Record<string, unknown>;
    expect(read.use).toBe("sylo");
    expect([read.provider, read.model, read.local, read.problem]).toEqual([undefined, undefined, undefined, undefined]);
    expect(read.offered).toEqual(["openai", "local"]);
    const rows = read.connections as { provider: string; answering: boolean }[];
    expect(rows.map((row) => row.provider)).toEqual(["sylo", "openai"]);
    expect(rows.find((row) => row.answering)?.provider).toBe("sylo");
    // The two apps it knows are told whole to the same connection.
    expect(JSON.parse(encodeServerFrame(settings, MODEL_OPENAI_MINOR - 1))).toMatchObject({ provider: "local", local });
  });

  it("is sent by the session only on a connection of 253, and says offline on another", () => {
    const chat = opened();
    expect(chat.takesOpenaiApp).toBe(true);
    expect(chat.setModel({ version: 1, use: "key", provider: "local", model: "qwen3:30b", local: other }, "op-1").frames).toHaveLength(1);
    const older = opened(MODEL_OPENAI_MINOR - 1);
    expect(older.takesLocalModel).toBe(true);
    expect(older.takesOpenaiApp).toBe(false);
    const refused = older.setModel({ version: 1, use: "key", provider: "local", model: "qwen3:30b", local: other }, "op-1");
    expect(refused.frames).toEqual([]);
    expect(refused.events).toContainEqual({ kind: "model_op", op: "set", opId: "op-1", outcome: "offline" });
    expect(older.setModel({ version: 1, use: "key", provider: "local", model: "qwen3:30b", local }, "op-2").frames).toHaveLength(1);
  });
});
