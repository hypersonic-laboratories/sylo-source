// The page's bridge to the desktop app's local-model commands: exactly the ones capabilities/local-model.json grants, nothing sent outside the desktop
// app's window or from a phone, the arguments only the app, the model and the room, and the answers read strictly.

import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path.ts";
import { windowLocalModel as phoneBridge } from "./local-model.ts";
import { windowLocalModel } from "./local-model.web.ts";
import {
  LOCAL_MODEL_COMMANDS,
  type LocalModelInvoke,
  localModelOver,
  readAddressProbe,
  readForget,
  readProbe,
  readProbeApp,
  readTest,
  readUse,
} from "./local-model-commands.ts";

function pathOf(relative: string): string {
  return filePathOf(new URL(relative, import.meta.url));
}

function read(path: string): string {
  const text = ts.sys.readFile(path);
  if (text === undefined) {
    throw new Error(`can't read ${path}`);
  }
  return text;
}

const DESKTOP = pathOf("../../../../desktop/src-tauri/");

afterEach(() => {
  vi.unstubAllGlobals();
});

const model = { id: "qwen3:30b", name: "Qwen3 30B", sizeBytes: 18_000_000_000, maxContext: 262_144, loaded: false };
const app = { app: "ollama", state: "ready", version: "0.12.1", models: [model], hidden: { noTools: 2, embedding: 1, tooBig: 0 } };
const probe = { ok: true, memoryBytes: 38_654_705_664, apps: [app] };

function host(answers: Partial<Record<string, unknown>>) {
  const sent: { command: string; args: Readonly<Record<string, unknown>> }[] = [];
  const invoke: LocalModelInvoke = async (command, args) => {
    sent.push({ command, args });
    return answers[command];
  };
  return { invoke, sent };
}

describe("the local model's commands", () => {
  it("are the ones capabilities/local-model.json grants, and the app's own list", () => {
    const capability: unknown = JSON.parse(read(`${DESKTOP}capabilities/local-model.json`));
    const permissions: unknown = typeof capability === "object" && capability !== null ? Reflect.get(capability, "permissions") : undefined;
    const granted = Array.isArray(permissions)
      ? permissions.map((name) =>
          String(name)
            .replace(/^allow-/, "")
            .replaceAll("-", "_"),
        )
      : [];
    expect(granted).toEqual([...LOCAL_MODEL_COMMANDS]);
    const native = read(`${DESKTOP}src/local_model/commands.rs`);
    const listed = native.split(/pub const COMMANDS: \[&str; \d+\] = \[/)[1]?.split("];")[0] ?? "";
    expect([...listed.matchAll(/"([a-z_]+)"/g)].map((match) => match[1])).toEqual([...LOCAL_MODEL_COMMANDS]);
  });

  it("send the app, the model and the room, and nothing with the probe or the forget", async () => {
    const { invoke, sent } = host({
      local_model_probe: probe,
      local_model_test: { ok: true, verdict: "passed" },
      local_model_use: { ok: true },
      local_model_forget: { ok: true },
    });
    const bridge = localModelOver(invoke);
    expect((await bridge.probe()).ok).toBe(true);
    await bridge.test({ app: "ollama", model: "qwen3:30b", context: 32768 });
    expect(await bridge.use({ app: "lmstudio", model: "m", context: 32768 })).toEqual({ ok: true });
    expect(await bridge.forget()).toBe(true);
    expect(sent).toEqual([
      { command: "local_model_probe", args: {} },
      { command: "local_model_test", args: { app: "ollama", model: "qwen3:30b", context: 32768 } },
      { command: "local_model_use", args: { app: "lmstudio", model: "m", context: 32768 } },
      { command: "local_model_forget", args: {} },
    ]);
  });

  it("send nothing from a phone, or from a browser tab, and there is no answer", async () => {
    let called = 0;
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke: () => called++ });
    for (const bridge of [phoneBridge(true), windowLocalModel(false)]) {
      expect(bridge.available).toBe(false);
      expect(await bridge.probe()).toEqual({ ok: false });
      expect(await bridge.probeAddress({ address: "192.168.1.20:8080", key: "k" })).toEqual({ ok: false, code: "unavailable" });
      expect(await bridge.test({ app: "ollama", model: "m", context: 32768 })).toEqual({ ok: false });
      expect(await bridge.use({ app: "ollama", model: "m", context: 32768 })).toEqual({ ok: false, code: "unavailable" });
      expect(await bridge.forget()).toBe(false);
    }
    expect(called).toBe(0);
  });

  it("go to a stand-in host in development when the window has none, and a host that throws is no answer", async () => {
    const { invoke, sent } = host({ local_model_probe: probe });
    const bridge = windowLocalModel(true, invoke);
    expect(bridge.available).toBe(true);
    expect((await bridge.probe()).ok).toBe(true);
    expect(sent.map((s) => s.command)).toEqual(["local_model_probe"]);
    const broken = localModelOver(() => Promise.reject(new Error("no")));
    expect(await broken.probe()).toEqual({ ok: false });
    expect(await broken.forget()).toBe(false);
  });
});

describe("an app at a typed address", () => {
  const other = {
    app: "openai",
    state: "ready",
    models: [{ id: "llama-3.3-70b", name: "llama-3.3-70b", sizeBytes: 0, maxContext: null, loaded: false }],
    hidden: { noTools: 0, embedding: 0, tooBig: 0 },
  };

  it("sends the address and the key, only as typed and only to the one command, and the same ones with the test and the choice", async () => {
    const { invoke, sent } = host({
      local_model_probe_address: { ok: true, memoryBytes: 0, apps: [other] },
      local_model_test: { ok: true, verdict: "passed" },
      local_model_use: { ok: true },
    });
    const bridge = localModelOver(invoke);
    const at = { address: "192.168.1.20:8080", key: "sk-local-0123456789" };
    expect(await bridge.probeAddress(at)).toEqual({ ok: true, app: other });
    await bridge.test({ app: "openai", model: "llama-3.3-70b", context: 32768, at });
    await bridge.use({ app: "openai", model: "llama-3.3-70b", context: 32768, at });
    expect(sent).toEqual([
      { command: "local_model_probe_address", args: at },
      { command: "local_model_test", args: { app: "openai", model: "llama-3.3-70b", context: 32768, ...at } },
      { command: "local_model_use", args: { app: "openai", model: "llama-3.3-70b", context: 32768, ...at } },
    ]);
  });

  it("sends no key where there is none, and no address for an app at its own place", async () => {
    const { invoke, sent } = host({ local_model_probe_address: { ok: false, code: "not_running" }, local_model_test: { ok: true, verdict: "passed" } });
    const bridge = localModelOver(invoke);
    expect(await bridge.probeAddress({ address: "localhost:8080", key: "" })).toEqual({ ok: false, code: "not_running" });
    await bridge.probeAddress({ address: "localhost:8080" });
    await bridge.test({ app: "openai", model: "m", context: 32768, at: { address: "localhost:8080", key: "" } });
    await bridge.test({ app: "ollama", model: "m", context: 32768 });
    expect(sent.map((one) => one.args)).toEqual([
      { address: "localhost:8080" },
      { address: "localhost:8080" },
      { app: "openai", model: "m", context: 32768, address: "localhost:8080" },
      { app: "ollama", model: "m", context: 32768 },
    ]);
  });

  it("reads the desktop app's refusals by their codes, and anything else as no answer", () => {
    for (const code of ["name", "https", "public", "port", "port_needed", "invalid", "not_running", "not_model_app", "unavailable"]) {
      expect(readAddressProbe({ ok: false, code })).toEqual({ ok: false, code });
    }
    for (const bad of [
      undefined,
      null,
      "ok",
      { ok: false },
      { ok: false, code: "elsewhere" },
      { ok: true },
      { ok: true, apps: [] },
      { ok: true, apps: [other, other] },
    ]) {
      expect(readAddressProbe(bad), JSON.stringify(bad)).toEqual({ ok: false, code: "unavailable" });
    }
    // a look at the usual places never names an app at an address; one at a typed address may
    expect(readProbe({ ok: true, memoryBytes: 0, apps: [other] })).toEqual({ ok: false });
    expect(readUse({ ok: false, code: "not_tested" })).toEqual({ ok: false, code: "not_tested" });
    expect(readUse({ ok: false, code: "public" })).toEqual({ ok: false, code: "public" });
    expect(readUse({ ok: false, code: "wat" })).toEqual({ ok: false, code: "unavailable" });
  });

  it("writes nothing to a log, so no key or address can end up in one", () => {
    const own = read(pathOf("./local-model-commands.ts"));
    expect(own).not.toMatch(/console\./);
  });
});

describe("reading a probe", () => {
  it("keeps what is whole", () => {
    expect(readProbe(probe)).toEqual({ ok: true, memoryBytes: 38_654_705_664, apps: [app] });
    expect(readProbeApp({ ...app, version: undefined })?.version).toBeUndefined();
    expect(readProbeApp({ ...app, models: [{ ...model, maxContext: null }] })?.models[0]?.maxContext).toBeNull();
  });

  it("takes anything it doesn't recognise as no answer", () => {
    for (const bad of [
      undefined,
      null,
      "ok",
      { ok: false },
      { ok: true },
      { ...probe, memoryBytes: -1 },
      { ...probe, memoryBytes: "big" },
      { ...probe, apps: "none" },
      { ...probe, apps: [{ ...app, app: "llamafile" }] },
      { ...probe, apps: [{ ...app, state: "asleep" }] },
      { ...probe, apps: [{ ...app, hidden: { noTools: 1, embedding: 0 } }] },
      { ...probe, apps: [{ ...app, hidden: { noTools: -1, embedding: 0, tooBig: 0 } }] },
      { ...probe, apps: [{ ...app, models: [{ ...model, sizeBytes: "18 GB" }] }] },
      { ...probe, apps: [{ ...app, models: [{ ...model, loaded: "yes" }] }] },
      { ...probe, apps: [{ ...app, models: [{ ...model, id: "" }] }] },
      { ...probe, apps: [{ ...app, version: 12 }] },
      { ...probe, apps: [app, app] },
    ]) {
      expect(readProbe(bad)).toEqual({ ok: false });
    }
  });
});

describe("reading a test call and a choice", () => {
  it("keeps the measures a call made", () => {
    expect(readTest({ ok: true, verdict: "passed", firstWordsMs: 2400, tokensPerSecond: 45.5, usedTool: true, context: 32768 })).toEqual({
      ok: true,
      verdict: "passed",
      firstWordsMs: 2400,
      tokensPerSecond: 45.5,
      usedTool: true,
      context: 32768,
    });
    expect(readTest({ ok: true, verdict: "too_slow", betterPick: "gemma3:12b" })).toEqual({ ok: true, verdict: "too_slow", betterPick: "gemma3:12b" });
  });

  it("takes an unknown verdict, or a measure that is not a number, as no answer", () => {
    for (const bad of [
      undefined,
      { ok: false, code: "failed" },
      { ok: true },
      { ok: true, verdict: "great" },
      { ok: true, verdict: "passed", firstWordsMs: "2s" },
      { ok: true, verdict: "passed", usedTool: "yes" },
      { ok: true, verdict: "passed", tokensPerSecond: Number.NaN },
      { ok: true, verdict: "too_slow", betterPick: 3 },
    ]) {
      expect(readTest(bad)).toEqual({ ok: false });
    }
  });

  it("reads a choice and what turned it down, and a refusal it doesn't know as unavailable", () => {
    expect(readUse({ ok: true })).toEqual({ ok: true });
    expect(readUse({ ok: false, code: "not_running" })).toEqual({ ok: false, code: "not_running" });
    expect(readUse({ ok: false, code: "invalid" })).toEqual({ ok: false, code: "invalid" });
    expect(readUse({ ok: false, code: "wat" })).toEqual({ ok: false, code: "unavailable" });
    expect(readUse(undefined)).toEqual({ ok: false, code: "unavailable" });
    expect(readForget({ ok: true })).toBe(true);
    expect(readForget({ ok: false })).toBe(false);
    expect(readForget("ok")).toBe(false);
  });
});
