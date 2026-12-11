// The person's own model (client protocol, rules 900 to 909): its four frames, what a connection below minor 98 is sent and refuses, a companion's refusal,
// and the session's `checkModelKey` and `setModel`. Every key here is a made-up string.
import { describe, expect, it } from "vitest";
import { decodeClientFrame, decodeServerFrame, encodeClientFrame, encodeServerFrame, FrameError, receiveClientFrame } from "./codec.ts";
import { type ClientFrame, DEVICE_ONLY_TYPES, frameMinor, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";
import {
  CHATGPT_CODE_URL,
  CHATGPT_NOT_ELIGIBLE_TEXT,
  keyTail,
  MODEL_LINK_MINOR,
  MODEL_MINOR,
  MODEL_PROVIDERS_MINOR,
  MODEL_STATE_LINES,
  maskedAccount,
  modelCodes,
  modelProblemKinds,
  modelProviders,
  modelRecordSchema,
  modelStateOf,
  modelStates,
} from "./model.ts";
import { ChatSession, SESSION_MINOR, type Step } from "./session.ts";

const AT = Date.UTC(2026, 9, 26, 12);
// biome-ignore lint/security/noSecrets: a made-up key for the test, not a secret.
const KEY = "sk-or-v1-EXAMPLE-0123456789abcdef";

const settings: ServerFrame = {
  type: "model_settings",
  version: 3,
  at: AT,
  use: "key",
  provider: "openrouter",
  model: "vendor/model-one",
  tail: "cdef",
  fallback: true,
  problem: { kind: "no_money", at: AT, fellBack: true },
  offered: ["openrouter"],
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

function sent(step: Step): ClientFrame[] {
  return step.frames.map((wire) => {
    const decoded = decodeClientFrame(wire);
    if (!decoded.ok) {
      throw new Error("a frame the session sent does not decode");
    }
    return decoded.frame;
  });
}

describe("the frames", () => {
  it("are rules 900 to 909's, from minor 98, with the protocol and the app's session at it", () => {
    expect(MODEL_MINOR).toBe(98);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(MODEL_MINOR);
    expect(SESSION_MINOR).toBe(PROTOCOL_MINOR);
    const check: ClientFrame = { type: "model_key_check", opId: "op-1", provider: "openrouter", apiKey: KEY };
    expect(frameMinor(check)).toBe(MODEL_MINOR);
    expect(frameMinor(settings)).toBe(MODEL_MINOR);
    expect(decodeClientFrame(encodeClientFrame(check))).toEqual({ ok: true, frame: check });
    expect(decodeServerFrame(encodeServerFrame(settings))).toEqual({ ok: true, frame: settings });
  });

  it("read a set that names a provider and a model with key, and refuse every other pairing", () => {
    const base = { v: 1, type: "model_set", opId: "op-1", version: 0, fallback: true };
    const good = [
      { ...base, use: "key", provider: "openai", model: "gpt-x", apiKey: KEY },
      { ...base, use: "key", provider: "google", model: "gemini-y" },
      { ...base, use: "sylo" },
      { ...base, use: "sylo", forget: true },
    ];
    for (const frame of good) {
      expect(decodeClientFrame(JSON.stringify(frame)).ok, JSON.stringify(frame)).toBe(true);
    }
    const bad = [
      { ...base, use: "key" },
      { ...base, use: "key", provider: "openai" },
      { ...base, use: "sylo", provider: "openai", model: "gpt-x" },
      { ...base, use: "sylo", apiKey: KEY },
      { ...base, use: "key", provider: "openai", model: "gpt-x", forget: true },
      { ...base, use: "key", provider: "https://evil.example", model: "gpt-x" },
      { ...base, use: "key", provider: "openai", model: "has space" },
      { ...base, use: "key", provider: "openai", model: "gpt-x", apiKey: "short" },
      { ...base, use: "key", provider: "openai", model: "gpt-x", apiKey: "with space inside" },
      { ...base, use: "sylo", baseUrl: "https://evil.example" },
    ];
    for (const frame of bad) {
      expect(decodeClientFrame(JSON.stringify(frame)).ok, JSON.stringify(frame)).toBe(false);
    }
  });

  it("name only providers of the fixed list: no address is ever taken from a device", () => {
    expect(modelProviders).toEqual(["openrouter", "openai", "anthropic", "google", "xai", "chatgpt", "local"]);
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "model_key_check", opId: "op-1", provider: "evil", apiKey: KEY })).ok).toBe(false);
    expect(
      decodeClientFrame(JSON.stringify({ v: 1, type: "model_key_check", opId: "op-1", provider: "openai", apiKey: KEY, baseUrl: "https://x.example" })).ok,
    ).toBe(false);
  });

  it("tell the choice without the key: only the provider and the last four characters, and a tail exactly with a provider", () => {
    expect(keyTail(KEY)).toBe("cdef");
    expect(JSON.stringify(settings)).not.toContain(KEY);
    const noTail = { ...settings, tail: undefined };
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...noTail })).ok).toBe(false);
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...settings, apiKey: KEY })).ok).toBe(false);
    const longTail = { ...settings, tail: "abcdef" };
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...longTail })).ok).toBe(false);
  });

  it("have a default at version 0 with no time, and an unavailable choice with no use", () => {
    const fresh: ServerFrame = { type: "model_settings", version: 0, use: "sylo", fallback: true, offered: ["openrouter"] };
    expect(decodeServerFrame(encodeServerFrame(fresh))).toEqual({ ok: true, frame: fresh });
    const unavailable: ServerFrame = { type: "model_settings", version: 4, unavailable: true, offered: [] };
    expect(decodeServerFrame(encodeServerFrame(unavailable))).toEqual({ ok: true, frame: unavailable });
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "model_settings", version: 4, unavailable: true, use: "sylo", offered: [] })).ok).toBe(false);
    expect(decodeServerFrame(JSON.stringify({ v: 1, type: "model_settings", version: 0, use: "key", fallback: true, offered: [] })).ok).toBe(false);
  });

  it("answer done with the models a key can run, or refuse with a code of the list, a code exactly with refused", () => {
    const done: ServerFrame = {
      type: "model_result",
      opId: "op-1",
      outcome: "done",
      models: [
        { id: "vendor/model-one", name: "Model One", recommended: true },
        { id: "vendor/model-big", costly: true },
      ],
    };
    expect(decodeServerFrame(encodeServerFrame(done))).toEqual({ ok: true, frame: done });
    for (const code of modelCodes) {
      const frame: ServerFrame = { type: "model_result", opId: "op-1", outcome: "refused", code };
      expect(decodeServerFrame(encodeServerFrame(frame))).toEqual({ ok: true, frame });
    }
    for (const bad of [
      { type: "model_result", opId: "op-1", outcome: "refused" },
      { type: "model_result", opId: "op-1", outcome: "done", code: "busy" },
      { type: "model_result", opId: "op-1", outcome: "refused", code: "busy", models: [] },
      { type: "model_result", opId: "op-1", outcome: "done", models: [{ id: "bad id" }] },
    ]) {
      expect(decodeServerFrame(JSON.stringify({ v: 1, ...bad })).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it("go to no connection below 98, and a connection below 98 is told unknown_frame for them", () => {
    expect(() => encodeServerFrame(settings, MODEL_MINOR - 1)).toThrow(FrameError);
    const wire = encodeClientFrame({ type: "model_key_check", opId: "op-1", provider: "openrouter", apiKey: KEY });
    expect(receiveClientFrame("open", wire, { role: "client", minor: MODEL_MINOR })).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", wire, { role: "client", minor: MODEL_MINOR - 1 })).toEqual({ ok: false, code: "unknown_frame", close: false });
  });

  it("are refused to a companion, which holds no key to give: device_required", () => {
    for (const frame of [
      { type: "model_key_check", opId: "op-1", provider: "openrouter", apiKey: KEY },
      { type: "model_set", opId: "op-2", version: 0, use: "sylo", fallback: true },
    ] as const) {
      const wire = encodeClientFrame(frame);
      expect(receiveClientFrame("open", wire, { role: "companion", minor: MODEL_MINOR })).toEqual({ ok: false, code: "device_required", close: false });
    }
  });
});

describe("the session's checkModelKey and setModel", () => {
  it("send the frames, hold the choice the server tells, and answer each op once", () => {
    const chat = opened();
    expect(chat.takesModel).toBe(true);
    expect(chat.modelSettings).toBeUndefined();
    const told = chat.received(encodeServerFrame(settings));
    expect(told.events).toContainEqual({ kind: "model_settings" });
    expect(chat.modelSettings).toEqual(settings);

    expect(sent(chat.checkModelKey("openrouter", KEY, "op-1"))).toEqual([{ type: "model_key_check", opId: "op-1", provider: "openrouter", apiKey: KEY }]);
    const models = [{ id: "vendor/model-one", recommended: true as const }];
    const checked = chat.received(encodeServerFrame({ type: "model_result", opId: "op-1", outcome: "done", models }));
    expect(checked.events).toContainEqual({ kind: "model_op", op: "check", opId: "op-1", outcome: "done", models });
    expect(
      chat.received(encodeServerFrame({ type: "model_result", opId: "op-1", outcome: "done" })).events.filter((event) => event.kind === "model_op"),
    ).toEqual([]);

    const set = { version: 3, use: "key", provider: "openrouter", model: "vendor/model-one", apiKey: KEY, fallback: false } as const;
    expect(sent(chat.setModel(set, "op-2"))).toEqual([{ type: "model_set", opId: "op-2", ...set }]);
    const refused = chat.received(encodeServerFrame({ type: "model_result", opId: "op-2", outcome: "refused", code: "no_money" }));
    expect(refused.events).toContainEqual({ kind: "model_op", op: "set", opId: "op-2", outcome: "refused", code: "no_money" });
  });

  it("tell a client where a list came from: the key's own, or the public one that stood in for it (rule 904)", () => {
    const chat = opened();
    const models = [{ id: "claude-sonnet-5-5", recommended: true as const }];
    for (const source of ["live", "public"] as const) {
      chat.checkModelKey("anthropic", undefined, `op-${source}`);
      const told = chat.received(encodeServerFrame({ type: "model_result", opId: `op-${source}`, outcome: "done", models, source }));
      expect(told.events).toContainEqual({ kind: "model_op", op: "check", opId: `op-${source}`, outcome: "done", models, source });
    }
    // A model the provider does not run comes back refused with the list that key can run, and says where that list is from.
    chat.setModel({ version: 0, use: "key", provider: "anthropic", model: "claude-gone", apiKey: KEY }, "op-set");
    const refused = chat.received(encodeServerFrame({ type: "model_result", opId: "op-set", outcome: "refused", code: "bad_model", models, source: "live" }));
    expect(refused.events).toContainEqual({ kind: "model_op", op: "set", opId: "op-set", outcome: "refused", code: "bad_model", models, source: "live" });
    // No list, no source.
    chat.checkModelKey("anthropic", undefined, "op-none");
    const none = chat.received(encodeServerFrame({ type: "model_result", opId: "op-none", outcome: "refused", code: "provider_down" }));
    expect(none.events).toContainEqual({ kind: "model_op", op: "check", opId: "op-none", outcome: "refused", code: "provider_down" });
  });

  it("say offline at once below 98 and on a companion, and when the connection closes before the answer", () => {
    const old = opened(MODEL_MINOR - 1);
    expect(old.takesModel).toBe(false);
    const step = old.checkModelKey("openrouter", KEY, "op-1");
    expect(step.frames).toEqual([]);
    expect(step.events).toContainEqual({ kind: "model_op", op: "check", opId: "op-1", outcome: "offline" });
    const chat = opened();
    chat.setModel({ version: 0, use: "sylo", fallback: true }, "op-2");
    expect(chat.disconnected().events).toContainEqual({ kind: "model_op", op: "set", opId: "op-2", outcome: "offline" });
  });

  it("refuse an op id that is not an id, and never keep the key", () => {
    const chat = opened();
    expect(chat.checkModelKey("openrouter", KEY, "bad id").events).toContainEqual({ kind: "not_sent", problem: "malformed" });
    chat.checkModelKey("openrouter", KEY, "op-9");
    const held = JSON.stringify(Object.getOwnPropertyNames(chat)) + JSON.stringify(chat.modelSettings ?? {});
    expect(held).not.toContain(KEY);
  });

  it("takes xAI, a key check with no key and the new kinds only from minor 104, and tells an older connection the kinds it knows", () => {
    expect(MODEL_PROVIDERS_MINOR).toBe(104);
    const keyless = JSON.stringify({ v: 1, type: "model_key_check", opId: "op-1", provider: "openai" });
    const xai = JSON.stringify({ v: 1, type: "model_key_check", opId: "op-1", provider: "xai", apiKey: KEY });
    const device = { role: "client", minor: MODEL_MINOR } as const;
    expect(receiveClientFrame("open", xai, device).ok).toBe(false);
    expect(receiveClientFrame("open", xai, { ...device, minor: MODEL_PROVIDERS_MINOR }).ok).toBe(true);
    expect(receiveClientFrame("open", keyless, { ...device, minor: MODEL_PROVIDERS_MINOR }).ok).toBe(true);
    // An older connection is told a choice of xAI as Sylo's model, `overloaded` and `bad_model` as `down`, a code `overloaded` as `provider_down`, and no source.
    const text = (frame: ServerFrame, minor: number): unknown => JSON.parse(encodeServerFrame(frame, minor));
    const xaiChoice: ServerFrame = {
      type: "model_settings",
      version: 2,
      at: AT,
      use: "key",
      provider: "xai",
      model: "grok-4.3",
      tail: "cdef",
      fallback: true,
      offered: ["openai", "xai"],
    };
    expect(text(xaiChoice, MODEL_MINOR)).toEqual({ v: 1, type: "model_settings", version: 2, at: AT, use: "sylo", fallback: true, offered: ["openai"] });
    const busy: ServerFrame = { ...(settings as object), problem: { kind: "overloaded", at: AT, fellBack: true } } as ServerFrame;
    expect(text(busy, MODEL_MINOR)).toMatchObject({ problem: { kind: "down" } });
    expect(text(busy, MODEL_PROVIDERS_MINOR)).toMatchObject({ problem: { kind: "overloaded" } });
    const refused: ServerFrame = { type: "model_result", opId: "op-1", outcome: "refused", code: "overloaded" };
    expect(text(refused, MODEL_MINOR)).toMatchObject({ code: "provider_down" });
    const listed: ServerFrame = { type: "model_result", opId: "op-1", outcome: "done", models: [{ id: "grok-4.3" }], source: "public" };
    expect(text(listed, MODEL_MINOR)).not.toHaveProperty("source");
    expect(text(listed, MODEL_PROVIDERS_MINOR)).toHaveProperty("source", "public");
  });

  it("keep a connection for each provider: a set may remove one, with a provider or all with true, and never the one it chooses (rule 928)", () => {
    const device = { role: "client", minor: MODEL_PROVIDERS_MINOR } as const;
    const set = (members: object): boolean =>
      receiveClientFrame("open", JSON.stringify({ v: 1, type: "model_set", opId: "op-1", version: 3, ...members }), device).ok;
    expect(set({ use: "sylo", forget: true })).toBe(true);
    expect(set({ use: "sylo", forget: "anthropic" })).toBe(true);
    expect(set({ use: "key", provider: "openai", model: "gpt-x", forget: "anthropic" })).toBe(true);
    expect(set({ use: "key", provider: "openai", model: "gpt-x", forget: "openai" })).toBe(false);
    expect(set({ use: "key", provider: "openai", model: "gpt-x", forget: true })).toBe(false);
    expect(set({ use: "sylo", forget: "elsewhere" })).toBe(false);
    // A connection below 104 does not know a provider to forget; `true` is what it always sent.
    const old = { role: "client", minor: MODEL_MINOR } as const;
    const text = (members: object): string => JSON.stringify({ v: 1, type: "model_set", opId: "op-1", version: 3, ...members });
    expect(receiveClientFrame("open", text({ use: "sylo", forget: "anthropic" }), old).ok).toBe(false);
    expect(receiveClientFrame("open", text({ use: "sylo", forget: true }), old).ok).toBe(true);
  });

  it("list the connections with how each stands in the words a screen shows, and no connection below 104 is told them", () => {
    expect(modelStates).toEqual(["ok", "key_expired", "billing", "busy", "model_gone", "disconnected", "signed_out", "not_eligible", "plan_limit"]);
    expect(modelProblemKinds.map((kind) => modelStateOf(kind))).toEqual([
      "key_expired",
      "billing",
      "busy",
      "busy",
      "disconnected",
      "model_gone",
      "signed_out",
      "not_eligible",
      "plan_limit",
    ]);
    expect(MODEL_STATE_LINES.billing).toBe("There's a billing issue");
    // the plan's sentence uses the typographic apostrophe the screens around it use
    expect(CHATGPT_NOT_ELIGIBLE_TEXT).toBe("Your ChatGPT plan doesn’t include this. It needs Plus, Pro or a work plan.");
    const frame: ServerFrame = {
      ...(settings as object),
      connections: [
        { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: false },
        {
          provider: "openrouter",
          name: "OpenRouter",
          model: "vendor/model-one",
          tail: "cdef",
          state: "billing",
          line: "There's a billing issue",
          lastOk: AT,
          answering: true,
        },
      ],
    } as ServerFrame;
    expect(decodeServerFrame(encodeServerFrame(frame, MODEL_PROVIDERS_MINOR))).toEqual({ ok: true, frame });
    const earlier = JSON.parse(encodeServerFrame(frame, MODEL_MINOR)) as Record<string, unknown>;
    expect(earlier).not.toHaveProperty("connections");
    // A row with a tail and no key, or a key and no tail, is not a row.
    const row = { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", tail: "cdef", answering: true };
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...(settings as object), connections: [row] })).ok).toBe(false);
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...(settings as object), connections: [{ ...row, provider: "openai", tail: undefined }] })).ok).toBe(false);
  });

  it("send the list a key can run with a model that is not run, and no connection below 104 is sent it", () => {
    const frame: ServerFrame = {
      type: "model_result",
      opId: "op-1",
      outcome: "refused",
      code: "bad_model",
      models: [{ id: "claude-sonnet-5-5", recommended: true }],
      source: "live",
    };
    expect(decodeServerFrame(encodeServerFrame(frame, MODEL_PROVIDERS_MINOR)).ok).toBe(true);
    const other = { ...frame, code: "no_money" };
    expect(decodeServerFrame(JSON.stringify({ v: 1, ...other })).ok).toBe(false);
    expect(JSON.parse(encodeServerFrame(frame, MODEL_MINOR))).toEqual({ v: 1, type: "model_result", opId: "op-1", outcome: "refused", code: "bad_model" });
  });

  it("read a record kept as one key as a record with one connection, and refuse a record of two for one provider", () => {
    const old = { use: "key", provider: "openai", model: "gpt-x", apiKey: KEY, fallback: true };
    expect(modelRecordSchema.parse(old)).toEqual({
      use: "key",
      selected: "openai",
      connections: [{ provider: "openai", model: "gpt-x", apiKey: KEY }],
      fallback: true,
    });
    expect(modelRecordSchema.parse({ use: "sylo", fallback: true })).toEqual({ use: "sylo", connections: [], fallback: true });
    const twice = { use: "sylo", connections: [old, old].map(({ provider, model, apiKey }) => ({ provider, model, apiKey })), fallback: true };
    expect(modelRecordSchema.safeParse(twice).success).toBe(false);
    expect(modelRecordSchema.safeParse({ use: "key", connections: [], fallback: true }).success).toBe(false);
  });
});

// ChatGPT, signed in to rather than keyed (rules 940 to 945): its frames, what a connection below 110 reads, and the session's sign-in.
describe("the ChatGPT sign-in", () => {
  // A made-up token in a JWT's three parts, built here so no string in the file looks like a real one.
  const Token = [btoa('{"alg":"none"}'), btoa('{"exp":1}'), "made-up"].join(".").replace(/=+/g, "");
  const give = {
    type: "model_link_give",
    opId: "op-9",
    provider: "chatgpt",
    clientId: "oaiapp_made_up_01",
    accessToken: Token,
    refreshToken: `${Token}-refresh`,
    scope: "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct",
  } as const;
  const linked: ServerFrame = {
    type: "model_settings",
    version: 4,
    at: AT,
    use: "key",
    provider: "chatgpt",
    model: "gpt-6.1-sol",
    fallback: true,
    problem: { kind: "plan_limit", at: AT, fellBack: true, resetAt: AT + 3_600_000 },
    connections: [
      { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: false },
      { provider: "openai", name: "OpenAI", model: "gpt-x", tail: "cdef", state: "ok", line: "Connected", answering: false },
      {
        provider: "chatgpt",
        name: "ChatGPT",
        model: "gpt-6.1-sol",
        state: "plan_limit",
        line: "Plan limit reached",
        answering: true,
        account: "j•••@example.com",
        plan: "Plus",
        resetAt: AT + 3_600_000,
      },
    ],
    offered: ["openai", "chatgpt"],
    linkRoute: "local",
  } as ServerFrame;

  it("take a sign-in with no key, only from a connection of minor 110", () => {
    expect(decodeClientFrame(JSON.stringify({ v: 1, ...give })).ok).toBe(true);
    expect(decodeClientFrame(JSON.stringify({ v: 1, ...give, provider: "openai" })).ok).toBe(false);
    expect(decodeClientFrame(JSON.stringify({ v: 1, ...give, scope: "" })).ok).toBe(false);
    expect(decodeClientFrame(JSON.stringify({ v: 1, ...give, accessToken: "has space in it, not a token" })).ok).toBe(false);
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "model_key_check", opId: "op-1", provider: "chatgpt" })).ok).toBe(true);
    expect(decodeClientFrame(JSON.stringify({ v: 1, type: "model_key_check", opId: "op-1", provider: "chatgpt", apiKey: KEY })).ok).toBe(false);
    expect(
      decodeClientFrame(JSON.stringify({ v: 1, type: "model_set", opId: "op-1", version: 1, use: "key", provider: "chatgpt", model: "gpt-6.1-sol" })).ok,
    ).toBe(true);
    expect(
      decodeClientFrame(JSON.stringify({ v: 1, type: "model_set", opId: "op-1", version: 1, use: "key", provider: "chatgpt", model: "m", apiKey: KEY })).ok,
    ).toBe(false);
    const old = { role: "client", minor: MODEL_LINK_MINOR - 1 } as const;
    expect(receiveClientFrame("open", JSON.stringify({ v: 1, ...give }), old).ok).toBe(false);
    expect(receiveClientFrame("open", JSON.stringify({ v: 1, type: "model_key_check", opId: "op-1", provider: "chatgpt" }), old).ok).toBe(false);
    expect(frameMinor({ type: "model_link_start", opId: "op-1", provider: "chatgpt" } as ClientFrame)).toBe(MODEL_LINK_MINOR);
    expect(PROTOCOL_MINOR).toBeGreaterThanOrEqual(MODEL_LINK_MINOR);
  });

  it("refuse a companion's connection every frame that signs in or gives a key, and the older minors the new rules", () => {
    const companion = { role: "companion", minor: MODEL_LINK_MINOR } as const;
    const wires = [
      { ...give },
      { v: 1, type: "model_link_start", opId: "op-1", provider: "chatgpt" },
      { v: 1, type: "model_link_cancel", opId: "op-1" },
      { v: 1, type: "model_key_check", opId: "op-1", provider: "chatgpt" },
      { v: 1, type: "model_set", opId: "op-1", version: 1, use: "sylo", forget: "chatgpt" },
    ].map((frame) => JSON.stringify({ v: 1, ...frame }));
    for (const wire of wires) {
      expect(receiveClientFrame("open", wire, companion)).toMatchObject({ ok: false, code: "device_required" });
      // The same frame from a full device is taken.
      expect(receiveClientFrame("open", wire, { role: "client", minor: MODEL_LINK_MINOR }).ok).toBe(true);
    }
    expect(DEVICE_ONLY_TYPES.has("model_link_give") && DEVICE_ONLY_TYPES.has("model_link_start") && DEVICE_ONLY_TYPES.has("model_link_cancel")).toBe(true);
    // Below 1.110 a connection may not forget chatgpt, though it may still forget a key's provider (rule 930).
    const old = { role: "client", minor: MODEL_LINK_MINOR - 1 } as const;
    const forget = (provider: string): string => JSON.stringify({ v: 1, type: "model_set", opId: "op-1", version: 1, use: "sylo", forget: provider });
    expect(receiveClientFrame("open", forget("chatgpt"), old)).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", forget("anthropic"), old).ok).toBe(true);
  });

  it("tell a code only with its fixed page and end, and a reason exactly when it failed", () => {
    const code: ServerFrame = { type: "model_link", opId: "op-1", provider: "chatgpt", step: "code", code: "B4KQ-7PXM2", url: CHATGPT_CODE_URL, expiresAt: AT };
    expect(decodeServerFrame(encodeServerFrame(code, MODEL_LINK_MINOR))).toEqual({ ok: true, frame: code });
    for (const wrong of [
      { ...code, url: "https://evil.example/codex/device" },
      { ...code, code: undefined },
      { type: "model_link", opId: "op-1", provider: "chatgpt", step: "failed" },
      { type: "model_link", opId: "op-1", provider: "chatgpt", step: "done", reason: "expired" },
    ]) {
      expect(() => encodeServerFrame(JSON.parse(JSON.stringify(wrong)) as ServerFrame, MODEL_LINK_MINOR)).toThrow(FrameError);
    }
  });

  it("show a ChatGPT row with its account and plan and no tail, and its reset time only with plan_limit", () => {
    expect(decodeServerFrame(encodeServerFrame(linked, MODEL_LINK_MINOR))).toEqual({ ok: true, frame: linked });
    const withTail = JSON.parse(JSON.stringify(linked)) as { connections: { tail?: string }[] };
    (withTail.connections[2] as { tail?: string }).tail = "abcd";
    expect(() => encodeServerFrame(withTail as unknown as ServerFrame, MODEL_LINK_MINOR)).toThrow(FrameError);
    const noRoute = { ...(linked as object), linkRoute: undefined } as unknown as ServerFrame;
    expect(() => encodeServerFrame(JSON.parse(JSON.stringify(noRoute)) as ServerFrame, MODEL_LINK_MINOR)).toThrow(FrameError);
    expect(maskedAccount("jack@example.com")).toBe("j•••@example.com");
    expect(maskedAccount("not-an-email")).toBeUndefined();
  });

  it("read to a connection below 110 as Sylo's model, with no ChatGPT row, route or reset time, and the new kinds as older ones", () => {
    const earlier = JSON.parse(encodeServerFrame(linked, MODEL_PROVIDERS_MINOR)) as Record<string, unknown>;
    expect(earlier.use).toBe("sylo");
    expect(earlier.provider).toBeUndefined();
    expect(earlier.linkRoute).toBeUndefined();
    expect(earlier.problem).toBeUndefined();
    expect(earlier.offered).toEqual(["openai"]);
    const rows = earlier.connections as { provider: string; answering: boolean }[];
    expect(rows.map((row) => row.provider)).toEqual(["sylo", "openai"]);
    expect(rows.find((row) => row.answering)?.provider).toBe("sylo");
    const keyed = {
      ...(linked as object),
      provider: "openai",
      tail: "cdef",
      model: "gpt-x",
      problem: { kind: "signed_out", at: AT, fellBack: false },
    } as ServerFrame;
    const read = JSON.parse(encodeServerFrame(keyed, MODEL_PROVIDERS_MINOR)) as { problem: { kind: string } };
    expect(read.problem.kind).toBe("refused");
    const refused = JSON.parse(encodeServerFrame({ type: "model_result", opId: "op-1", outcome: "refused", code: "plan_limit" }, MODEL_PROVIDERS_MINOR)) as {
      code: string;
    };
    expect(refused.code).toBe("rate_limited");
  });

  it("start a sign-in from the session and tell each step to the device that started it, and offline when the connection closes", () => {
    const chat = opened();
    expect(chat.takesModelLink).toBe(true);
    const step = chat.startModelLink("chatgpt", "op-1");
    expect(step.frames.map((text) => JSON.parse(text).type)).toEqual(["model_link_start"]);
    const code = { v: 1, type: "model_link", opId: "op-1", provider: "chatgpt", step: "code", code: "B4KQ-7PXM2", url: CHATGPT_CODE_URL, expiresAt: AT };
    const told = chat.received(JSON.stringify(code));
    expect(told.events).toContainEqual(expect.objectContaining({ kind: "model_link", opId: "op-1", outcome: "progress" }));
    const cancel = chat.cancelModelLink("op-1");
    expect(cancel.frames.map((text) => JSON.parse(text).type)).toEqual(["model_link_cancel"]);
    const gave = chat.giveModelLink({ provider: "chatgpt", clientId: give.clientId, accessToken: Token, refreshToken: Token, scope: give.scope }, "op-2");
    expect(gave.frames.map((text) => JSON.parse(text).type)).toEqual(["model_link_give"]);
    const closed = chat.disconnected();
    expect(closed.events.filter((event) => event.kind === "model_link").map((event) => event.opId)).toEqual(["op-1", "op-2"]);
  });
});
