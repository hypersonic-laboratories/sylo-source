import type { ModelSettingsFrame } from "@sylo/protocol/client/model";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { kv } from "../../state/storage";
import { keyCheckOf } from "./model-connections";
import { linkModel, type ModelChat } from "./model-link";
import { forgetModel, useModel } from "./model-store";

// Joined at run time: a made-up key, not one of any account.
const SECRET = ["sk", "or", "v1", "the", "secret", "key", "9z8y"].join("-");
const first: ModelSettingsFrame = { type: "model_settings", version: 0, use: "sylo", fallback: true, offered: ["openrouter"] };

/** A chat as the link reads it: what it was asked to send, and a way to say what your Sylo sent. */
function fakeChat() {
  const sent: unknown[] = [];
  const listeners = new Set<(event: never) => void>();
  const watchers = new Set<() => void>();
  const state = { frame: undefined as ModelSettingsFrame | undefined, takes: true, takesLink: true };
  const chat: ModelChat = {
    get modelSettings() {
      return state.frame;
    },
    get takesModel() {
      return state.takes;
    },
    get takesModelLink() {
      return state.takesLink;
    },
    checkModelKey: (provider, apiKey, opId) => sent.push(["check", provider, apiKey, opId]),
    setModel: (change, opId) => sent.push(["set", change, opId]),
    startModelLink: (provider, opId) => sent.push(["link", provider, opId]),
    giveModelLink: (_link, opId) => sent.push(["give", opId]),
    cancelModelLink: (opId) => sent.push(["unlink", opId]),
    onModel: (listener) => {
      listeners.add(listener as never);
      return () => listeners.delete(listener as never);
    },
    subscribe: (listener) => {
      watchers.add(listener);
      return () => watchers.delete(listener);
    },
  };
  return {
    chat,
    sent,
    state,
    hear: (event: unknown) => {
      for (const listener of listeners) listener(event as never);
    },
    changed: () => {
      for (const watcher of watchers) watcher();
    },
  };
}

/** The id of the operation the chat was last asked to send: the store names them, the test reads the name. */
const lastOpId = (sent: unknown[]): string => {
  const op = sent.at(-1) as unknown[];
  return String(op[0] === "check" ? op[3] : op[2]);
};

beforeEach(() => {
  kv.clearAll();
  useModel.getState().reset();
});
afterEach(() => {
  kv.clearAll();
  useModel.getState().reset();
});

describe("the model store linked to the chat", () => {
  test("reads the choice the chat holds, then follows its changes", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    const unlink = linkModel(fake.chat);
    expect(useModel.getState().flow.held).toBe(first);
    expect(useModel.getState().takes).toBe(true);
    const next: ModelSettingsFrame = { ...first, version: 1, at: 1_790_000_000_000 };
    fake.state.frame = next;
    fake.hear({ kind: "model_settings" });
    expect(useModel.getState().flow.held).toBe(next);
    unlink();
    expect(useModel.getState().driver).toBeNull();
  });

  test("sends the key once to the chat, keeps none of it, and lists the models the answer brings", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    expect(useModel.getState().check("openrouter", SECRET)).toBe(true);
    expect(fake.sent).toEqual([["check", "openrouter", SECRET, lastOpId(fake.sent)]]);
    const opId = lastOpId(fake.sent);
    // a second one while the first is on its way is not sent
    expect(useModel.getState().check("openrouter", SECRET)).toBe(false);
    expect(fake.sent).toHaveLength(1);
    fake.hear({ kind: "model_op", op: "check", opId, outcome: "done", models: [{ id: "a/one", recommended: true }] });
    const flow = useModel.getState().flow;
    expect(flow.checked?.models).toEqual([{ id: "a/one", recommended: true }]);
    expect(JSON.stringify(useModel.getState().flow)).not.toContain(SECRET);
    expect(JSON.stringify(Object.keys(useModel.getState()))).not.toContain(SECRET);
  });

  test("sets the choice at the version read, and reads a kept one back with its tail only", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    const sent = useModel.getState().change({ version: 0, use: "key", provider: "openrouter", model: "a/one", apiKey: SECRET, fallback: true });
    expect(sent).toBe(true);
    expect(fake.sent).toEqual([
      ["set", { version: 0, use: "key", provider: "openrouter", model: "a/one", apiKey: SECRET, fallback: true }, lastOpId(fake.sent)],
    ]);
    expect(JSON.stringify(useModel.getState().flow)).not.toContain(SECRET);
    fake.state.frame = {
      type: "model_settings",
      version: 1,
      at: 1_790_000_000_000,
      use: "key",
      provider: "openrouter",
      tail: "9z8y",
      model: "a/one",
      fallback: true,
      offered: ["openrouter"],
    };
    fake.hear({ kind: "model_settings" });
    fake.hear({ kind: "model_op", op: "set", opId: lastOpId(fake.sent), outcome: "done" });
    const flow = useModel.getState().flow;
    expect(flow.saved).toBe(true);
    expect(flow.held?.tail).toBe("9z8y");
    expect(JSON.stringify(flow)).not.toContain(SECRET);
  });

  test("shows a refusal as one line and lets the next try through", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    useModel.getState().check("openrouter", SECRET);
    fake.hear({ kind: "model_op", op: "check", opId: lastOpId(fake.sent), outcome: "refused", code: "key_refused" });
    expect(useModel.getState().flow.problem).toBe("OpenRouter didn’t accept that key. Check it and paste it again.");
    expect(useModel.getState().flow.failed).toEqual({ op: "check", outcome: "refused", code: "key_refused" });
    expect(useModel.getState().check("openrouter", SECRET)).toBe(true);
  });

  test("follows whether the connection takes the choice, and drops everything on unlink", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    const unlink = linkModel(fake.chat);
    fake.state.takes = false;
    fake.changed();
    expect(useModel.getState().takes).toBe(false);
    fake.state.takes = true;
    fake.changed();
    expect(useModel.getState().takes).toBe(true);
    unlink();
    expect(useModel.getState().flow).toEqual({});
  });

  test("sends nothing when no chat drives it", () => {
    expect(useModel.getState().check("openrouter", SECRET)).toBe(false);
    expect(useModel.getState().change({ version: 0, use: "sylo", fallback: true })).toBe(false);
    expect(useModel.getState().remove("openrouter")).toBe(false);
  });

  test("lists a provider's models before any key is given, and reads the names it hears", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    expect(useModel.getState().check("anthropic")).toBe(true);
    expect(fake.sent).toEqual([["check", "anthropic", undefined, lastOpId(fake.sent)]]);
    fake.hear({
      kind: "model_op",
      op: "check",
      opId: lastOpId(fake.sent),
      outcome: "done",
      models: [{ id: "claude-sonnet-5", name: "Claude Sonnet 5", recommended: true }, { id: "x/y" }],
    });
    expect(useModel.getState().flow.checked?.provider).toBe("anthropic");
    // asked with no key and none kept: the provider's general list
    expect(useModel.getState().flow.checked?.source).toBe("public");
    expect(useModel.getState().names).toEqual({ "claude-sonnet-5": "Claude Sonnet 5" });
  });

  test("the names heard are kept on this device: a kept model reads the same after a reload as in the picker that chose it", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    useModel.getState().check("openrouter");
    fake.hear({
      kind: "model_op",
      op: "check",
      opId: lastOpId(fake.sent),
      outcome: "done",
      models: [{ id: "deepseek/deepseek-v4-flash-vision-exp", name: "DeepSeek: DeepSeek V4 Flash Vision Exp" }],
    });
    // a fresh launch: the store starts over, the names are read back from the device
    useModel.getState().reset();
    expect(useModel.getState().names).toEqual({ "deepseek/deepseek-v4-flash-vision-exp": "DeepSeek: DeepSeek V4 Flash Vision Exp" });
    // and the same Sylo linking again does not lose them
    linkModel(fakeChat().chat);
    expect(useModel.getState().names["deepseek/deepseek-v4-flash-vision-exp"]).toBe("DeepSeek: DeepSeek V4 Flash Vision Exp");
    // what is kept is exactly the id and the name, nothing more
    expect(JSON.parse(kv.getString("sylo.model.names") ?? "null")).toEqual({
      "deepseek/deepseek-v4-flash-vision-exp": "DeepSeek: DeepSeek V4 Flash Vision Exp",
    });
  });

  test("past the most kept, the oldest names go first: a name heard again moves to the end, and a connected model's name stays", () => {
    const fake = fakeChat();
    fake.state.frame = {
      ...first,
      version: 3,
      use: "key",
      provider: "openrouter",
      model: "m/connected",
      tail: "a1b2",
      connections: [
        { provider: "sylo", answering: false, state: "ok", line: "Working" },
        { provider: "openrouter", model: "m/connected", answering: true, state: "ok", line: "Working", tail: "a1b2" },
      ],
    } as ModelSettingsFrame;
    linkModel(fake.chat);
    const hear = (models: { id: string; name: string }[]) => fake.hear({ kind: "model_op", op: "check", opId: "x", outcome: "done", models });
    // the connected model's name is heard first, then more than the most kept
    hear([{ id: "m/connected", name: "Connected One" }]);
    for (let page = 0; page < 6; page++) hear(Array.from({ length: 60 }, (_, i) => ({ id: `m/${page}-${i}`, name: `Name ${page}-${i}` })));
    const kept = JSON.parse(kv.getString("sylo.model.names") ?? "{}") as Record<string, string>;
    expect(Object.keys(kept)).toHaveLength(300);
    expect(kept["m/connected"]).toBe("Connected One");
    // the oldest unconnected went, the newest stayed
    expect(kept["m/0-0"]).toBeUndefined();
    expect(kept["m/5-59"]).toBe("Name 5-59");
    // heard again, a name moves to the end of what is kept
    hear([{ id: "m/4-0", name: "Name 4-0 again" }]);
    const ids = Object.keys(JSON.parse(kv.getString("sylo.model.names") ?? "{}"));
    expect(ids[ids.length - 1]).toBe("m/connected");
    expect(ids[ids.length - 2]).toBe("m/4-0");
  });

  test("a stored name longer than the protocol allows is not read back", () => {
    kv.set("sylo.model.names", JSON.stringify({ a: "A", long: "x".repeat(81), edge: "y".repeat(80) }));
    useModel.getState().reset();
    expect(Object.keys(useModel.getState().names).sort()).toEqual(["a", "edge"]);
  });

  test("signing out lets go of the names, on the device and in memory", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    useModel.getState().check("anthropic");
    fake.hear({ kind: "model_op", op: "check", opId: lastOpId(fake.sent), outcome: "done", models: [{ id: "claude-sonnet-5", name: "Claude Sonnet 5" }] });
    expect(kv.getString("sylo.model.names")).toBeDefined();
    forgetModel();
    expect(kv.getString("sylo.model.names")).toBeUndefined();
    expect(useModel.getState().names).toEqual({});
  });

  test("storage with nothing sensible in it reads as no names", () => {
    kv.set("sylo.model.names", "[1,2");
    useModel.getState().reset();
    expect(useModel.getState().names).toEqual({});
    kv.set("sylo.model.names", JSON.stringify({ a: "A", b: 4, c: " " }));
    useModel.getState().reset();
    expect(useModel.getState().names).toEqual({ a: "A" });
  });

  test("a list asked for with a key, or for a provider whose key is kept, is the one that key can run", () => {
    const fake = fakeChat();
    fake.state.frame = {
      ...first,
      version: 2,
      use: "key",
      provider: "anthropic",
      tail: "9z8y",
      model: "claude-sonnet-5",
      connections: [
        { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: false },
        { provider: "anthropic", name: "Claude", model: "claude-sonnet-5", tail: "9z8y", state: "ok", line: "Connected", answering: true },
      ],
    };
    linkModel(fake.chat);
    expect(useModel.getState().check("anthropic")).toBe(true);
    fake.hear({ kind: "model_op", op: "check", opId: lastOpId(fake.sent), outcome: "done", models: [{ id: "a" }] });
    expect(useModel.getState().flow.checked?.source).toBe("live");
    useModel.getState().forgetChecked();
    expect(useModel.getState().check("openai", SECRET)).toBe(true);
    fake.hear({ kind: "model_op", op: "check", opId: lastOpId(fake.sent), outcome: "done", models: [{ id: "b" }] });
    expect(useModel.getState().flow.checked).toMatchObject({ provider: "openai", source: "live" });
  });

  test("the source a Sylo names on a list is the one kept, whatever the app would have inferred", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    // no key and none kept would be inferred as the general list; the event says what the key could run
    expect(useModel.getState().check("anthropic")).toBe(true);
    fake.hear({ kind: "model_op", op: "check", opId: lastOpId(fake.sent), outcome: "done", models: [{ id: "a" }], source: "live" });
    expect(useModel.getState().flow.checked?.source).toBe("live");
    useModel.getState().forgetChecked();
    expect(useModel.getState().check("anthropic", SECRET)).toBe(true);
    fake.hear({ kind: "model_op", op: "check", opId: lastOpId(fake.sent), outcome: "done", models: [{ id: "a" }], source: "public" });
    expect(useModel.getState().flow.checked?.source).toBe("public");
  });

  test("a sheet closed while its change is on its way leaves the answer to the page", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    useModel.getState().change({ version: 0, use: "key", provider: "anthropic", model: "m", apiKey: SECRET, fallback: true });
    expect(useModel.getState().flow.pending?.sheet).toBe(true);
    useModel.getState().leaveSheet();
    expect(useModel.getState().flow.pending?.sheet).toBeUndefined();
    fake.hear({ kind: "model_op", op: "set", opId: lastOpId(fake.sent), outcome: "refused", code: "key_refused" });
    const { problem, failed } = useModel.getState().flow;
    expect(problem).toBeTruthy();
    expect(failed?.sheet).toBeUndefined();
  });

  test("a check left running in a closed sheet is let go: the next sheet can check at once, and the old answer shows nothing in it", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    expect(useModel.getState().check("anthropic", SECRET)).toBe(true);
    const old = lastOpId(fake.sent);
    // the sheet is swiped closed mid-check, and the next one opens on the same provider
    useModel.getState().leaveSheet();
    useModel.getState().settle();
    useModel.getState().forgetChecked();
    expect(useModel.getState().flow.pending).toBeUndefined();
    expect(keyCheckOf(useModel.getState().flow, "anthropic")).toEqual({ phase: "idle" });
    // Continue works: this check starts, and it is the one waited for
    expect(useModel.getState().check("anthropic", SECRET)).toBe(true);
    const fresh = lastOpId(fake.sent);
    expect(fresh).not.toBe(old);
    // the old one's answer (a refusal) comes in: dropped, the new check is still on its way and nothing failed
    fake.hear({ kind: "model_op", op: "check", opId: old, outcome: "refused", code: "key_refused" });
    expect(useModel.getState().flow.failed).toBeUndefined();
    expect(keyCheckOf(useModel.getState().flow, "anthropic")).toEqual({ phase: "checking" });
    // and a list it brings is not this sheet's either
    fake.hear({ kind: "model_op", op: "check", opId: old, outcome: "done", models: [{ id: "stale" }] });
    expect(useModel.getState().flow.checked).toBeUndefined();
    fake.hear({ kind: "model_op", op: "check", opId: fresh, outcome: "done", models: [{ id: "a" }] });
    expect(useModel.getState().flow.checked?.models).toEqual([{ id: "a" }]);
  });

  test("a check answered after its sheet closed leaves the next, empty sheet with nothing to show", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    useModel.getState().check("anthropic", SECRET);
    const old = lastOpId(fake.sent);
    useModel.getState().leaveSheet();
    // the answer comes in before anyone checks again
    fake.hear({ kind: "model_op", op: "check", opId: old, outcome: "refused", code: "key_refused" });
    expect(keyCheckOf(useModel.getState().flow, "anthropic")).toEqual({ phase: "idle" });
    expect(useModel.getState().flow.problem).toBeUndefined();
  });

  test("a model the key can't run comes back with the list it can, which the flow keeps", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    useModel.getState().change({ version: 0, use: "key", provider: "anthropic", model: "gone", apiKey: SECRET, fallback: true });
    fake.hear({ kind: "model_op", op: "set", opId: lastOpId(fake.sent), outcome: "refused", code: "bad_model", models: [{ id: "ok-1" }, { id: "ok-2" }] });
    expect(useModel.getState().flow.checked).toEqual({ provider: "anthropic", models: [{ id: "ok-1" }, { id: "ok-2" }], source: "live" });
  });

  test("a refused try with a key keeps the list, and a sheet opening lets the last word go", () => {
    const fake = fakeChat();
    fake.state.frame = first;
    linkModel(fake.chat);
    useModel.getState().check("anthropic");
    fake.hear({ kind: "model_op", op: "check", opId: lastOpId(fake.sent), outcome: "done", models: [{ id: "a" }] });
    useModel.getState().change({ version: 0, use: "key", provider: "anthropic", model: "a", apiKey: SECRET, fallback: true });
    fake.hear({ kind: "model_op", op: "set", opId: lastOpId(fake.sent), outcome: "refused", code: "bad_model", sheet: true });
    expect(useModel.getState().flow.checked?.models).toEqual([{ id: "a" }]);
    expect(useModel.getState().flow.failed).toEqual({ op: "set", outcome: "refused", code: "bad_model", sheet: true });
    useModel.getState().settle();
    expect(useModel.getState().flow.failed).toBeUndefined();
    expect(useModel.getState().flow.checked).toBeDefined();
  });

  test("removing a connection names it in the change that says who answers next", () => {
    const fake = fakeChat();
    fake.state.frame = {
      type: "model_settings",
      version: 2,
      at: 1_790_000_000_000,
      use: "key",
      provider: "anthropic",
      tail: "9z8y",
      model: "claude-sonnet-5",
      fallback: true,
      offered: ["anthropic", "openai"],
    };
    linkModel(fake.chat);
    expect(useModel.getState().remove("anthropic")).toBe(true);
    expect(fake.sent).toEqual([["set", { version: 2, use: "sylo", fallback: true, forget: "anthropic" }, lastOpId(fake.sent)]]);
    fake.hear({ kind: "model_op", op: "set", opId: lastOpId(fake.sent), outcome: "done" });
    // another provider is removed by name too, keeping the one that answers
    fake.state.frame = {
      ...(fake.state.frame as ModelSettingsFrame),
      connections: [
        { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: false },
        { provider: "anthropic", name: "Claude", model: "claude-sonnet-5", tail: "9z8y", state: "ok", line: "Connected", answering: true },
        { provider: "openai", name: "OpenAI", model: "gpt-6.1", tail: "1x2y", state: "ok", line: "Connected", answering: false },
      ],
    };
    linkModel(fake.chat);
    expect(useModel.getState().remove("openai")).toBe(true);
    expect(fake.sent[1]).toEqual([
      "set",
      { version: 2, use: "key", provider: "anthropic", model: "claude-sonnet-5", fallback: true, forget: "openai" },
      lastOpId(fake.sent),
    ]);
  });
});

describe("the ChatGPT sign-in through the store", () => {
  const frame: ModelSettingsFrame = { ...first, offered: ["openai", "chatgpt"], linkRoute: "code" };

  test("starts a sign-in, takes its code, and ends at done", () => {
    const fake = fakeChat();
    fake.state.frame = frame;
    const unlink = linkModel(fake.chat);
    expect(useModel.getState().takesLink).toBe(true);
    expect(useModel.getState().startLink()).toBe(true);
    // a second press while one is on its way is dropped
    expect(useModel.getState().startLink()).toBe(false);
    const opId = String((fake.sent.at(-1) as unknown[])[2]);
    expect(fake.sent.at(-1)).toEqual(["link", "chatgpt", opId]);
    fake.hear({
      kind: "model_link",
      opId,
      outcome: "progress",
      link: { type: "model_link", opId, provider: "chatgpt", step: "code", code: "B4KQ-7PXM2", url: "https://auth.openai.com/codex/device", expiresAt: 1_000 },
    });
    expect(useModel.getState().link).toEqual({ phase: "code", opId, code: "B4KQ-7PXM2", expiresAt: 1_000 });
    fake.hear({ kind: "model_link", opId, outcome: "progress", link: { type: "model_link", opId, provider: "chatgpt", step: "done" } });
    expect(useModel.getState().link).toEqual({ phase: "done", opId });
    unlink();
  });

  test("cancelling tells your Sylo, and a sign-in that isn't the one on its way is dropped", () => {
    const fake = fakeChat();
    fake.state.frame = frame;
    const unlink = linkModel(fake.chat);
    useModel.getState().startLink();
    const opId = String((fake.sent.at(-1) as unknown[])[2]);
    fake.hear({
      kind: "model_link",
      opId: "other",
      outcome: "progress",
      link: { type: "model_link", opId: "other", provider: "chatgpt", step: "failed", reason: "denied" },
    });
    expect(useModel.getState().link.phase).toBe("starting");
    useModel.getState().cancelLink();
    expect(fake.sent.at(-1)).toEqual(["unlink", opId]);
    expect(useModel.getState().link.phase).toBe("idle");
    unlink();
  });

  test("a sign-in the connection dropped reads as done once the settings hold it (the person approved before it dropped)", () => {
    const fake = fakeChat();
    fake.state.frame = frame;
    const unlink = linkModel(fake.chat);
    useModel.getState().startLink();
    const opId = String((fake.sent.at(-1) as unknown[])[2]);
    fake.hear({ kind: "model_link", opId, outcome: "offline" });
    expect(useModel.getState().link).toEqual({ phase: "failed", opId, reason: "offline" });
    // settings that still hold no sign-in leave it as it is
    useModel.getState().heardSettings({ ...frame, version: 3 });
    expect(useModel.getState().link.phase).toBe("failed");
    // settings with a working ChatGPT sign-in: it was approved
    useModel.getState().heardSettings({
      ...frame,
      version: 4,
      use: "key",
      provider: "chatgpt",
      model: "gpt-6.1-sol",
      connections: [{ provider: "chatgpt", name: "ChatGPT", model: "gpt-6.1-sol", state: "ok", line: "Connected", answering: true }],
    });
    expect(useModel.getState().link).toEqual({ phase: "done", opId });
    unlink();
  });

  test("an older Sylo takes no sign-in", () => {
    const fake = fakeChat();
    fake.state.frame = frame;
    fake.state.takesLink = false;
    const unlink = linkModel(fake.chat);
    expect(useModel.getState().startLink()).toBe(false);
    fake.state.takesLink = true;
    fake.changed();
    expect(useModel.getState().takesLink).toBe(true);
    unlink();
  });
});
