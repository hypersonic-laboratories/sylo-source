// The Local model on the Model page: its connection rows and words in each state, the change it sends, the sheet's steps, the entry each surface gets, and
// the copy rules (no agent, assistant, bot, self-hosted, server or host; no em dash; no "tokens" or "memory" for the room for a long chat).

import { LOCAL_CONTEXT, type ModelSettingsFrame, modelSetFrameSchema } from "@sylo/protocol/client/model";
import ts from "typescript";
import { describe, expect, test } from "vitest";

import type { Probe, ProbeApp, TestAnswer } from "@/core/desktop/local-model-commands";
import { filePathOf } from "../../../test-support/file-path";
import {
  bannerOf,
  type Connection,
  connectionLabel,
  connectionsOf,
  fallbackChange,
  removeChange,
  removeWords,
  rowAction,
  rowLine,
  switchChange,
  troubleWords,
} from "./model-connections";
import * as words from "./model-local";
import {
  addressTitle,
  addressWords,
  type CheckedApp,
  canCheck,
  checkedLine,
  checkedOf,
  chooseApp,
  chooseLocalModel,
  findFooter,
  findState,
  foundApps,
  keyHint,
  leftOutWords,
  localBack,
  localEntry,
  localModelLabel,
  localNext,
  localRowModel,
  localSeat,
  localStepNumber,
  missingApps,
  modelItems,
  probeOfChecked,
  readyApp,
  sizeWords,
  standingApp,
  standingLocalModel,
  standingRoute,
  startAnotherApp,
  startLocal,
  testView,
} from "./model-local";
import { SAMPLE_MODEL_STATES } from "./model-sample";
import { flowOf, localChange, offeredProviders, ownModelNotice, PROVIDER_NAMES } from "./model-settings";

const base: ModelSettingsFrame = {
  type: "model_settings",
  version: 6,
  use: "sylo",
  fallback: true,
  offered: ["anthropic", "openai", "google", "xai", "openrouter", "local"],
};
const answering: ModelSettingsFrame = {
  ...base,
  use: "key",
  provider: "local",
  model: "qwen3:30b",
  local: { app: "ollama", context: LOCAL_CONTEXT },
  connections: [
    { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Working", answering: false },
    { provider: "local", name: "Local model", model: "qwen3:30b", app: "ollama", state: "ok", line: "Working", answering: true },
  ],
};
const downFrame = (state: "disconnected" | "model_gone", fellBack = true): ModelSettingsFrame => ({
  ...answering,
  connections: [
    { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Working", answering: fellBack },
    { provider: "local", name: "Local model", model: "qwen3:30b", app: "ollama", state, line: "Not reachable", answering: !fellBack },
  ],
  problem: { kind: state === "disconnected" ? "down" : "bad_model", at: 1, fellBack },
});

const local = (frame: ModelSettingsFrame) => connectionsOf(frame).find((c) => c.id === "local");

describe("the Local model's row", () => {
  test("is named Local model, with the app and the model as a person reads them", () => {
    const row = local(answering);
    expect(row).toMatchObject({
      id: "local",
      name: "Local model",
      model: "Qwen3 30B",
      modelId: "qwen3:30b",
      app: "ollama",
      context: LOCAL_CONTEXT,
      selected: true,
      status: "ok",
    });
    expect(row?.tail).toBeUndefined();
    expect(localRowModel(row?.model ?? "", row?.app)).toBe("Qwen3 30B · Ollama");
    expect(localRowModel("Qwen3 30B", "lmstudio")).toBe("Qwen3 30B · LM Studio");
    // on another computer's behalf the row says where it runs; the app doesn't always know the computer's name
    expect(localRowModel("Qwen3 30B", "ollama", "Studio")).toBe("Qwen3 30B · Ollama · on Studio");
    expect(localRowModel("Qwen3 30B", "ollama", "your computer")).toBe("Qwen3 30B · Ollama · on your computer");
    expect(rowLine(answering)).toBe("Local model · Qwen3 30B");
  });

  test("reads a model id into a name when no list gave one", () => {
    expect(localModelLabel("qwen3:30b")).toBe("Qwen3 30B");
    expect(localModelLabel("gemma3:12b")).toBe("Gemma3 12B");
    expect(localModelLabel("llama3.3:70b-instruct-q4_K_M")).toBe("Llama3.3 70B");
    expect(localModelLabel("qwen/qwen3-30b-a3b")).toBe("Qwen3 30B");
    expect(localModelLabel("qwen3:30b", "Qwen3 30B (Q4)")).toBe("Qwen3 30B (Q4)");
  });

  test("falls back to the choice frame when no rows are sent", () => {
    const { connections: _rows, ...bare } = answering;
    expect(local(bare)).toMatchObject({ id: "local", model: "Qwen3 30B", app: "ollama", selected: true });
  });

  test("says in the app's own words when it is not running, on the computer it runs on and anywhere else, by that computer's name", () => {
    const row = local(downFrame("disconnected"));
    expect(row).toMatchObject({ status: "disconnected", selected: false, keepsChoice: true });
    expect(troubleWords(row as never, true)).toBe("Ollama isn’t running");
    expect(troubleWords(row as never, false)).toBe("Open Sylo on your computer");
    expect(troubleWords(row as never, false, "Studio")).toBe("Open Sylo on Studio");
    expect(connectionLabel(row as never, true)).toContain("Ollama isn’t running");
    expect(connectionLabel(row as never, false, "Studio")).toContain("Open Sylo on Studio");
    expect(troubleWords({ ...(row as Connection), app: "lmstudio" }, true)).toBe("LM Studio isn’t running");
    // Fix is the computer's own, where the model runs
    expect(rowAction(row as never, { signIn: true, key: true, here: true })).toEqual({ kind: "fix", label: "Fix" });
    expect(rowAction(row as never, { signIn: true, key: true, here: false })).toBeUndefined();
  });

  test("says the model is gone, with Fix on the computer it runs on", () => {
    const row = local(downFrame("model_gone"));
    expect(troubleWords(row as never, true)).toBe("That model is gone");
    expect(rowAction(row as never, { signIn: true, key: true, here: true })).toEqual({ kind: "fix", label: "Fix" });
  });

  test("has nothing to fix while it works, and keeps the person's choice while Sylo stands in", () => {
    expect(troubleWords(local(answering) as never)).toBeUndefined();
    expect(rowAction(local(answering) as never)).toBeUndefined();
    expect(local(downFrame("disconnected", true))?.keepsChoice).toBe(true);
    expect(local(downFrame("disconnected", false))?.keepsChoice).toBeUndefined();
  });

  test("a Sylo that no longer offers it reads as not available, with no Fix", () => {
    const row = local({ ...downFrame("disconnected"), offered: ["anthropic"] });
    expect(row?.unoffered).toBe(true);
    expect(troubleWords(row as never)).toBe("Not available right now");
    expect(rowAction(row as never)).toBeUndefined();
  });

  test("has a banner in the app's words, and none that names a key", () => {
    const rows = connectionsOf(downFrame("disconnected"));
    const down = bannerOf(downFrame("disconnected"), rows);
    expect(down?.text).toBe("Ollama isn’t answering, so Sylo answered for now. Open it, then try again.");
    const gone = bannerOf(downFrame("model_gone"), connectionsOf(downFrame("model_gone")));
    expect(gone?.text).toContain("no longer has the model you chose");
    expect(down?.text).not.toMatch(/key/i);
    // a window that is not on that computer can't open the app there: it says where to go, by the computer's name
    expect(bannerOf(downFrame("disconnected"), rows, true, false, "Studio")?.text).toBe(
      "Ollama isn’t answering, so Sylo answered for now. Open Sylo on Studio to fix it.",
    );
    expect(bannerOf(downFrame("disconnected"), rows, true, false)?.text).toContain("Open Sylo on your computer to fix it.");
  });

  test("asks before it is removed, in its own words", () => {
    const row = local(answering) as never;
    expect(removeWords(row)).toEqual({
      title: "Remove Local model?",
      body: "Sylo stops using this model and answers with its own instead. To use it again, you set it up again.",
      confirm: "Remove",
    });
  });
});

describe("the changes the Local model sends", () => {
  test("localChange has no key, the local member, and the model; the protocol takes it", () => {
    const change = localChange(flowOf(base), { app: "lmstudio", model: "qwen/qwen3-30b", context: LOCAL_CONTEXT });
    expect(change).toEqual({
      version: 6,
      use: "key",
      provider: "local",
      model: "qwen/qwen3-30b",
      local: { app: "lmstudio", context: LOCAL_CONTEXT },
      fallback: true,
    });
    expect("apiKey" in change).toBe(false);
    expect(modelSetFrameSchema.safeParse({ type: "model_set", opId: "m1", ...change }).success).toBe(true);
  });

  test("keeps the Fallback switch as the person left it, and can forget another connection", () => {
    const off = { ...base, fallback: false };
    expect(localChange(flowOf(off), { app: "ollama", model: "m", context: LOCAL_CONTEXT }).fallback).toBe(false);
    expect(localChange(flowOf(base), { app: "ollama", model: "m", context: LOCAL_CONTEXT, forget: "anthropic" }).forget).toBe("anthropic");
  });

  test("a tap on its row chooses it again with its app and room, never a key", () => {
    const { connections: _rows, ...chosen } = answering;
    const away: ModelSettingsFrame = {
      ...chosen,
      use: "sylo",
      connections: answering.connections?.map((r) => ({ ...r, answering: r.provider === "sylo" })) ?? [],
    };
    const row = local(away);
    const change = switchChange(flowOf(away), row as never);
    expect(change).toMatchObject({ use: "key", provider: "local", model: "qwen3:30b", local: { app: "ollama", context: LOCAL_CONTEXT } });
    expect("apiKey" in change).toBe(false);
  });

  test("removing another connection keeps the local model chosen, and removing it goes to Sylo", () => {
    const withKey: ModelSettingsFrame = {
      ...answering,
      connections: [
        ...(answering.connections ?? []),
        { provider: "anthropic", name: "Claude", model: "claude-sonnet-5", tail: "a1b2", state: "ok", line: "Working", answering: false },
      ],
    };
    const rows = connectionsOf(withKey);
    expect(removeChange(flowOf(withKey), rows, "anthropic")).toMatchObject({ use: "key", provider: "local", local: { app: "ollama" }, forget: "anthropic" });
    expect(removeChange(flowOf(withKey), rows, "local")).toMatchObject({ use: "sylo", forget: "local" });
    expect(fallbackChange(flowOf(withKey), rows, false)).toMatchObject({ provider: "local", local: { app: "ollama" }, fallback: false });
  });

  test("the logo row never offers it as a key to paste", () => {
    expect(offeredProviders(base)).not.toContain("local");
    expect(PROVIDER_NAMES.local).toBe("Local model");
  });

  test("AI & your data says the thinking is on the computer, and that Sylo's services stay", () => {
    const notice = ownModelNotice(answering);
    expect(notice?.body).toContain("Thinking happens on your computer or at the private-network address you chose there");
    expect(notice?.body).toContain("Search, voice typing and memory search still use Sylo’s services");
  });
});

describe("the entry on each surface", () => {
  // the Sylo reports `offered` itself; the desktop app says whether the Sylo lives on this computer; no system is read
  const standing = { desktop: true, hereHome: true, viewHome: true } as const;

  test("where a Sylo can use a local model, the window of the computer it lives on is `here`, and any other window is `elsewhere`", () => {
    expect(localSeat({ offered: true, ...standing })).toBe("here");
    expect(localSeat({ offered: true, desktop: false, hereHome: false, viewHome: true })).toBe("elsewhere");
    // another computer's desktop window: its own app does not say the Sylo lives there
    expect(localSeat({ offered: true, desktop: true, hereHome: false, viewHome: true })).toBe("elsewhere");
    // a desktop window cannot be `here` on the word of the relay alone
    expect(localSeat({ offered: true, desktop: false, hereHome: true, viewHome: true })).toBe("elsewhere");
  });

  test("a Sylo in the cloud is `cloud`, and one on a computer that offers no local model is `none`", () => {
    expect(localSeat({ offered: false, desktop: true, hereHome: false, viewHome: false })).toBe("cloud");
    expect(localSeat({ offered: false, desktop: false, hereHome: false, viewHome: false })).toBe("cloud");
    expect(localSeat({ offered: false, desktop: true, hereHome: true, viewHome: true })).toBe("none");
    expect(localSeat({ offered: false, desktop: false, hereHome: false, viewHome: true })).toBe("none");
  });

  test("a Sylo held by any kind of computer or pod that reports the one flag gets the whole setup: the entry and the sheet's way in take no system", () => {
    // the same inputs whether the computer is a Mac, a PC or a pod on Linux: there is nowhere to say which
    const seat = localSeat({ offered: true, ...standing });
    expect(localEntry({ seat, connected: false })).toMatchObject({
      kind: "here",
      group: "On this computer",
      line: "Ollama, LM Studio or another app. Nothing to pay.",
    });
    expect(Object.keys(standing)).not.toContain("platform");
  });

  test("the computer whose Sylo lives on it gets the guided sheet", () => {
    expect(localEntry({ seat: "here", connected: false, name: "Studio" })).toEqual({
      kind: "here",
      group: "On this computer",
      line: "Ollama, LM Studio or another app. Nothing to pay.",
      note: "Thinking happens on your computer or at the private-network address you chose there. Search and voice typing still use Sylo’s services.",
    });
  });

  test("any other window says where to set it up, by the computer's name, and has nothing to press", () => {
    const entry = localEntry({ seat: "elsewhere", connected: false, name: "Studio" });
    expect(entry).toEqual({
      kind: "elsewhere",
      group: "On Studio",
      line: "Set it up on Studio, where your Sylo lives",
      note: "A model on Studio answers here while Studio is on.",
    });
    expect(entry).not.toHaveProperty("action");
    expect(localEntry({ seat: "elsewhere", connected: false })).toMatchObject({
      group: "On your computer",
      line: "Set it up on your computer, where your Sylo lives",
    });
  });

  test("a Sylo in the cloud gets one line, with Move only where a move exists", () => {
    expect(localEntry({ seat: "cloud", connected: false, canMove: true })).toEqual({
      kind: "cloud",
      group: "On your computer",
      line: "A model on your own computer. Your Sylo has to live there too.",
      action: "Move",
    });
    const quiet = localEntry({ seat: "cloud", connected: false, canMove: false });
    expect(quiet).toEqual({ kind: "cloud", group: "On your computer", line: "A model on your own computer. Your Sylo has to live there too." });
    expect(quiet).not.toHaveProperty("action");
  });

  test("none once a local model is connected, and none on a computer that offers none: nothing is promised", () => {
    for (const seat of ["here", "elsewhere", "cloud", "none"] as const) {
      expect(localEntry({ seat, connected: true })).toBeUndefined();
    }
    expect(localEntry({ seat: "none", connected: false })).toBeUndefined();
  });
});

describe("Find's footer", () => {
  test("says it is looking only before the first answer, and that it checks again once an answer with nothing ready is in", () => {
    expect(findFooter("looking")).toEqual({ state: "wait", text: "Looking on this computer…" });
    expect(findFooter("nothing")).toEqual({ state: "wait", text: "Checking again every few seconds" });
    expect(findFooter("attention")).toEqual({ state: "wait", text: "Checking again every few seconds" });
    expect(findFooter("ready")).toBeUndefined();
  });
});

const app = (over: Partial<ProbeApp> = {}): ProbeApp => ({
  app: "ollama",
  state: "ready",
  models: [
    { id: "qwen3:8b", name: "Qwen3 8B", sizeBytes: 5_200_000_000, maxContext: 40_960, loaded: false },
    { id: "qwen3:30b", name: "Qwen3 30B", sizeBytes: 18_600_000_000, maxContext: 262_144, loaded: true },
    { id: "tiny:1b", name: "Tiny 1B", sizeBytes: 800_000_000, maxContext: 8_192, loaded: false },
  ],
  hidden: { noTools: 2, embedding: 1, tooBig: 1 },
  ...over,
});
const off: ProbeApp = { app: "lmstudio", state: "server_off", models: [], hidden: { noTools: 0, embedding: 0, tooBig: 0 } };
const probeOf = (...apps: ProbeApp[]): Probe => ({ ok: true, memoryBytes: 38_000_000_000, apps });

describe("the sheet's steps", () => {
  test("go Find, Model, Test, and back the same way; there is none before Find", () => {
    const probe = probeOf(app(), off);
    expect(["find", "model", "test"].map((s) => localStepNumber(s as never))).toEqual([1, 2, 3]);
    let g = chooseApp(startLocal(), "ollama");
    g = localNext(g, probe);
    expect(g.step).toBe("model");
    // Model needs a model first
    expect(localNext(g, probe).step).toBe("model");
    g = localNext(chooseLocalModel(g, "qwen3:30b"), probe);
    expect(g).toMatchObject({ step: "test", app: "ollama", model: "qwen3:30b" });
    expect(localNext(g, probe)).toBe(g);
    const before = localBack(g);
    expect(before?.step).toBe("model");
    expect(before && localBack(before)?.step).toBe("find");
    expect(localBack(startLocal())).toBeUndefined();
  });

  test("Find goes on only with an app that is ready", () => {
    expect(localNext(chooseApp(startLocal(), "lmstudio"), probeOf(app(), off)).step).toBe("find");
    expect(localNext(startLocal(), probeOf(app())).step).toBe("find");
    expect(localNext(chooseApp(startLocal(), "ollama"), undefined).step).toBe("find");
  });

  test("another app clears the model; the same app keeps it", () => {
    const g = chooseLocalModel(chooseApp(startLocal(), "ollama"), "qwen3:8b");
    expect(chooseApp(g, "ollama").model).toBe("qwen3:8b");
    expect(chooseApp(g, "lmstudio").model).toBeUndefined();
  });

  test("stands on the first ready app, and on the model already loaded", () => {
    const probe = probeOf(off, app());
    expect(standingApp(probe, undefined)).toBe("ollama");
    expect(standingApp(probe, "lmstudio")).toBe("ollama");
    expect(standingApp(undefined, "ollama")).toBeUndefined();
    expect(standingLocalModel(readyApp(probe, "ollama"), undefined)).toBe("qwen3:30b");
    expect(standingLocalModel(readyApp(probe, "ollama"), "qwen3:8b")).toBe("qwen3:8b");
    expect(standingLocalModel(readyApp(probe, "ollama"), "gone")).toBe("qwen3:30b");
  });
});

describe("Find", () => {
  test("is looking, ready, attention or nothing", () => {
    expect(findState(undefined)).toBe("looking");
    expect(findState({ ok: false })).toBe("nothing");
    expect(findState(probeOf(app(), off))).toBe("ready");
    expect(findState(probeOf(off))).toBe("attention");
    expect(findState(probeOf(app({ state: "no_models", models: [] })))).toBe("attention");
    expect(findState(probeOf({ ...off, state: "not_installed" }, { ...app(), state: "not_installed", models: [] }))).toBe("nothing");
  });

  test("lists the apps found, Ollama first, with one plain line each", () => {
    const apps = foundApps(probeOf(off, app()));
    expect(apps.map((a) => a.app)).toEqual(["ollama", "lmstudio"]);
    expect(words.appLine(apps[0] as never)).toBe("3 models Sylo can use");
    expect(words.appLine(apps[1] as never)).toBe("Open LM Studio, go to Developer and switch Status on");
    expect(words.appLine(app({ state: "no_models", models: [] }))).toBe("No models yet");
    expect(words.appLine(app({ models: [app().models[0] as never] }))).toBe("1 model Sylo can use");
  });

  test("offers the download of each app not found", () => {
    expect(missingApps(probeOf({ ...off, state: "not_installed" }, { ...app(), state: "not_installed", models: [] }))).toEqual(["ollama", "lmstudio"]);
    expect(missingApps(probeOf(app()))).toEqual(["lmstudio"]);
    expect(words.APP_DOWNLOADS.ollama.url).toMatch(/^https:\/\/ollama\.com/);
    expect(words.APP_DOWNLOADS.lmstudio.url).toMatch(/^https:\/\/lmstudio\.ai/);
  });
});

describe("Model", () => {
  test("shows sizes in plain words, the loaded one first, and short chats said", () => {
    expect(sizeWords(18_600_000_000)).toBe("19 GB");
    expect(sizeWords(5_200_000_000)).toBe("5.2 GB");
    expect(sizeWords(8_000_000_000)).toBe("8 GB");
    expect(sizeWords(800_000_000)).toBe("800 MB");
    const items = modelItems(app());
    expect(items.map((m) => m.id)).toEqual(["qwen3:30b", "qwen3:8b", "tiny:1b"]);
    expect(items[0]).toMatchObject({ title: "Qwen3 30B", line: "19 GB", tag: "In use now" });
    expect(items[2]?.line).toBe("800 MB · Short chats only");
  });

  test("counts how many were left out, and why", () => {
    expect(leftOutWords(app())).toBe("4 more aren’t shown: 3 can’t use tools and 1 is too big for this computer.");
    expect(leftOutWords(app({ hidden: { noTools: 1, embedding: 0, tooBig: 0 } }))).toBe("1 more can’t use tools, so it isn’t shown.");
    expect(leftOutWords(app({ hidden: { noTools: 0, embedding: 0, tooBig: 2 } }))).toBe("2 more are too big for this computer, so they aren’t shown.");
    expect(leftOutWords(app({ hidden: { noTools: 0, embedding: 0, tooBig: 0 } }))).toBeUndefined();
  });
});

describe("Test", () => {
  const view = (answer: TestAnswer | undefined) =>
    testView({ app: "ollama", model: "qwen3:30b", answer, names: { "qwen3:30b": "Qwen3 30B", "gemma3:12b": "Gemma 3 12B" } });

  test("is running until the call answers", () => {
    expect(view(undefined)).toMatchObject({ running: true, canUse: false });
  });

  test("passed: used a tool, read its answer, first words and speed in plain words", () => {
    const v = view({ ok: true, verdict: "passed", firstWordsMs: 2400, tokensPerSecond: 60, usedTool: true, context: LOCAL_CONTEXT });
    expect(v.canUse).toBe(true);
    expect(v.notice).toBeUndefined();
    expect(v.lines.map((l) => l.text)).toEqual(["Reached Ollama", "Qwen3 30B answered", "Used a tool and read its answer", "Room for a long chat"]);
    expect(v.lines[1]?.sub).toBe("First words in 2.4 s, then about 45 words a second");
    expect(v.lines[3]?.sub).toBe("Sylo asks Ollama for 32K, and it has it");
  });

  test("too slow: a notice with the better pick, and the person may still go on", () => {
    const v = view({ ok: true, verdict: "too_slow", firstWordsMs: 41_000, tokensPerSecond: 4, usedTool: true, betterPick: "gemma3:12b" });
    expect(v.canUse).toBe(true);
    expect(v.lines[1]).toMatchObject({ state: "warn", text: "Qwen3 30B answered slowly", sub: "First words in 41 s, then about 3 words a second" });
    expect(v.notice).toMatchObject({ title: "Too slow on this computer", pick: "gemma3:12b" });
    expect(v.notice?.body).toBe("A reply would take a minute or more. Gemma 3 12B may be quicker here.");
    expect(view({ ok: true, verdict: "too_slow" }).notice?.pick).toBeUndefined();
  });

  test("context too short, no tool, model gone: cannot be used, with the way back to the models", () => {
    for (const verdict of ["context_short", "no_tool", "model_missing"] as const) {
      const v = view({ ok: true, verdict });
      expect(v.canUse).toBe(false);
      expect(v.notice?.after).toBe("models");
    }
    expect(view({ ok: true, verdict: "context_short" }).notice?.title).toBe("Not enough room for a long chat");
    expect(view({ ok: true, verdict: "model_missing" }).notice?.title).toBe("That model is gone");
  });

  test("not running, failed, or no answer: cannot be used, with a way to test again", () => {
    const stopped = view({ ok: true, verdict: "not_running" });
    expect(stopped).toMatchObject({ canUse: false, notice: { title: "Ollama isn’t running", after: "again" } });
    for (const answer of [{ ok: true, verdict: "failed" } as const, { ok: false } as const]) {
      const v = view(answer);
      expect(v.canUse).toBe(false);
      expect(v.notice?.after).toBe("again");
    }
  });

  test("says speed in words a second", () => {
    expect(words.speedWords(0.5)).toBe("less than a word a second");
    expect(words.speedWords(1.4)).toBe("about 1 word a second");
    expect(words.firstWordsWords(400)).toBe("under a second");
    expect(words.firstWordsWords(12_000)).toBe("12 s");
    expect(words.paceLine({})).toBeUndefined();
  });
});

// ---- Use another app: an address and a key typed on this computer ----

const other = (over: Partial<ProbeApp> = {}): ProbeApp => ({
  app: "openai",
  state: "ready",
  models: [
    { id: "llama-3.3-70b", name: "llama-3.3-70b", sizeBytes: 0, maxContext: 131_072, loaded: false },
    { id: "mistral-small-24b", name: "mistral-small-24b", sizeBytes: 0, maxContext: null, loaded: false },
  ],
  hidden: { noTools: 0, embedding: 0, tooBig: 0 },
  ...over,
});

const TYPED = { address: " 192.168.1.20:11434 ", key: "" };

describe("Use another app", () => {
  test("is a part of Find: the same step number, on to Model once an app answered at the address, and back to where the address is typed", () => {
    expect(localStepNumber("app")).toBe(1);
    const checked: CheckedApp = { state: "ok", app: other() };
    const seen = probeOfChecked(checked);
    expect(seen).toEqual({ ok: true, memoryBytes: 0, apps: [other()] });
    let g = startAnotherApp();
    expect(g).toEqual({ step: "app", app: "openai", typed: true });
    // nothing answered yet: it stays
    expect(localNext(g, probeOfChecked({ state: "idle" })).step).toBe("app");
    expect(localNext(g, probeOfChecked({ state: "ok", app: other({ models: [] }) })).step).toBe("app");
    g = localNext(g, seen);
    expect(g).toMatchObject({ step: "model", app: "openai" });
    g = localNext(chooseLocalModel(g, "llama-3.3-70b"), seen);
    expect(g.step).toBe("test");
    const back = localBack(g);
    expect(back?.step).toBe("model");
    // from the models of this app, to its address; from there, to Find with no app chosen
    expect(back && localBack(back)).toEqual({ step: "app", app: "openai", typed: true, model: "llama-3.3-70b" });
    expect(localBack({ step: "app", app: "openai" })).toEqual({ step: "find" });
    // an app at its usual place goes back to Find as before
    expect(localBack({ step: "model", app: "ollama" })).toEqual({ step: "find" });
  });

  test("the key's help is true: kept on this computer, sent only to that app without encryption, and only its last four characters are shown after Check", () => {
    expect(words.KEY_HELP()).toContain("sent only to that app, without encryption");
    expect(words.KEY_HELP()).toContain("last four characters");
    expect(words.KEY_HELP()).not.toMatch(/never shown again/);
    expect(checkedLine({ state: "ok", app: other() }, "192.168.1.20:8080", "sk-local-0123456789")?.sub ?? "").toContain("6789");
  });

  test("keeps the typed address through Model, Test and Use for whatever kind of app the check found there, an Ollama or an LM Studio included", () => {
    for (const kind of ["ollama", "lmstudio", "openai"] as const) {
      const remote = other({ app: kind, models: [{ id: "llama3.3:70b", name: "Llama 3.3 70B", sizeBytes: 40e9, maxContext: 131072, loaded: false }] });
      const checked: CheckedApp = { state: "ok", app: remote };
      // this computer also runs an Ollama, with other models: the sheet must not swap to it
      const here: Probe = {
        ok: true,
        memoryBytes: 32e9,
        apps: [other({ app: "ollama", models: [{ id: "qwen3:8b", name: "Qwen3 8B", sizeBytes: 5e9, maxContext: 40960, loaded: true }] })],
      };
      let g = startAnotherApp();
      let route = standingRoute(g, here, checked, TYPED);
      expect(route.app, kind).toBe(kind);
      expect(route.model, kind).toBe("llama3.3:70b");
      expect(route.typedApp, kind).toEqual({ address: "192.168.1.20:11434", key: "" });
      g = localNext({ ...g, ...(route.app === undefined ? {} : { app: route.app }), ...(route.model === undefined ? {} : { model: route.model }) }, route.seen);
      expect(g.step, kind).toBe("model");
      route = standingRoute(g, here, checked, TYPED);
      // on Model, and then on Test, the checked app and its models and its address are still the ones standing
      expect({ app: route.app, model: route.model, typedApp: route.typedApp }, kind).toEqual({
        app: kind,
        model: "llama3.3:70b",
        typedApp: { address: "192.168.1.20:11434", key: "" },
      });
      g = localNext(chooseLocalModel(g, "llama3.3:70b"), route.seen);
      expect(g.step, kind).toBe("test");
      route = standingRoute(g, here, checked, TYPED);
      expect(route.typedApp, kind).toEqual({ address: "192.168.1.20:11434", key: "" });
    }
    // with no Ollama on this computer, the flow does not get stuck either
    const remote = other({ app: "ollama", models: [{ id: "llama3.3:70b", name: "Llama 3.3 70B", sizeBytes: 40e9, maxContext: 131072, loaded: false }] });
    const route = standingRoute(startAnotherApp(), undefined, { state: "ok", app: remote }, TYPED);
    expect(route).toMatchObject({ app: "ollama", model: "llama3.3:70b" });
  });

  test("an app chosen at Find has no typed address, and choosing one there clears the route of Use another app", () => {
    const here: Probe = { ok: true, memoryBytes: 32e9, apps: [other({ app: "ollama" })] };
    const checked: CheckedApp = { state: "ok", app: other({ app: "ollama" }) };
    const found = standingRoute({ step: "find", app: "ollama" }, here, checked, TYPED);
    expect(found.typedApp).toBeUndefined();
    expect(found.seen).toBe(here);
    expect(chooseApp(startAnotherApp(), "ollama")).toEqual({ step: "app", app: "ollama" });
  });

  test("asks about an address as soon as there is one, and leaves what it may point at to this computer", () => {
    expect(canCheck("")).toBe(false);
    expect(canCheck("   ")).toBe(false);
    expect(canCheck("192.168.1.20:8080")).toBe(true);
    // the page does not judge an address: a name, https and a public address are as askable as any, and the desktop app's refusal is what says no
    expect(canCheck("https://example.com")).toBe(true);
  });

  test("says what the desktop app refused in plain words, one for each code, each with a way on", () => {
    const codes = ["name", "https", "public", "port", "port_needed", "invalid", "not_running", "not_model_app", "unavailable"] as const;
    const said = new Set(codes.map((code) => addressWords(code)));
    expect(said.size).toBe(codes.length);
    expect(addressWords("name")).toMatch(/number address/);
    expect(addressWords("https")).toMatch(/http, not https/);
    expect(addressWords("public")).toMatch(/this computer or your home network/);
    expect(addressWords("not_tested")).toMatch(/Test that model/);
    for (const code of codes) {
      expect(addressTitle(code)).not.toBe(addressWords(code));
    }
    expect(addressTitle("not_running")).toBe("Nothing answered there");
  });

  test("reads an answer into a result line: reached with the count of models, or why not", () => {
    expect(checkedLine({ state: "idle" }, "x", "")).toBeUndefined();
    expect(checkedLine({ state: "checking" }, "x", "")?.state).toBe("wait");
    expect(checkedLine({ state: "ok", app: other() }, " 192.168.1.20:8080 ", "")).toEqual({
      state: "ok",
      text: "Reached 192.168.1.20:8080",
      sub: "2 models listed",
    });
    expect(checkedLine({ state: "ok", app: other({ models: [other().models[0] as never] }) }, "localhost:8080", "")?.sub).toBe("1 model listed");
    expect(checkedLine({ state: "ok", app: other() }, "localhost:8080", "sk-local-0123456789")?.sub).toBe("2 models listed, key ••••6789");
    // an app that lists nothing is reached but cannot go on, and says how to
    const empty = checkedLine({ state: "ok", app: other({ state: "no_models", models: [] }) }, "localhost:8080", "");
    expect(empty).toMatchObject({ state: "warn", sub: expect.stringContaining("Load one in the app") });
    expect(checkedLine(checkedOf({ ok: false, code: "https" }), "https://x", "")).toEqual({
      state: "bad",
      text: "Sylo can’t use that address",
      sub: addressWords("https"),
    });
    expect(checkedOf({ ok: true, app: other() })).toEqual({ state: "ok", app: other() });
  });

  test("a key is read back only as how it ends, never in full, and a short one only that it is set", () => {
    expect(keyHint("")).toBeUndefined();
    expect(keyHint("   ")).toBeUndefined();
    expect(keyHint("sk-local-0123456789")).toBe("••••6789");
    expect(keyHint("abc")).toBe("••••");
    expect(keyHint("sk-local-0123456789")).not.toContain("sk-local");
    // no line of the result carries more than the ending
    const line = checkedLine({ state: "ok", app: other() }, "localhost:8080", "sk-local-0123456789");
    expect(JSON.stringify(line)).not.toContain("sk-local-0123456789");
  });

  test("lists models by name with no size, and says what it knows of their room", () => {
    const items = modelItems(other());
    expect(items.map((m) => m.title)).toEqual(["llama-3.3-70b", "mistral-small-24b"]);
    expect(items.map((m) => m.line)).toEqual(["Room for a long chat (128K)", "Size not reported"]);
    // an app that says its room is short is told so
    expect(modelItems(other({ models: [{ id: "tiny", name: "tiny", sizeBytes: 0, maxContext: 4096, loaded: false }] }))[0]?.line).toBe("Short chats only");
    expect(leftOutWords(other())).toBeUndefined();
  });

  test("the test names the app as the person's own, and says what to turn on when it won't use a tool", () => {
    const passed = testView({ app: "openai", model: "llama-3.3-70b", answer: { ok: true, verdict: "passed", context: LOCAL_CONTEXT } });
    expect(passed.lines[0]?.text).toBe("Reached your app");
    expect(passed.lines.at(-1)?.sub).toContain("Sylo asks your app for 32K");
    const down = testView({ app: "openai", model: "m", answer: { ok: true, verdict: "not_running" } });
    expect(down.notice?.title).toBe("Your app isn’t running");
    expect(down.notice?.body).toBe("Open your app, then test again.");
    const no = testView({ app: "openai", model: "m", answer: { ok: true, verdict: "no_tool" } });
    expect(no.notice?.body).toContain("Some apps need tool use turned on when they start.");
    // the apps with a name of their own don't get that line
    expect(testView({ app: "ollama", model: "m", answer: { ok: true, verdict: "no_tool" } }).notice?.body).not.toContain("turned on");
  });

  test("the sentences about a choice of another app that it is not in a frame: the detail says it is the one typed on that computer, and never an address", () => {
    expect(words.localPrivacyLine()).toBe(words.PRIVACY_COMPUTER());
    expect(words.PRIVACY_COMPUTER()).toContain("or at the private-network address you chose there");
    expect(words.PRIVACY_COMPUTER()).not.toMatch(/leave it|never leaves/);
    // the window holds no target for a kept choice, and an Ollama may have been kept at a typed address: the wider line, for every app and window
    expect(words.localPrivacyLine()).toBe(words.PRIVACY_COMPUTER());
    expect(words.privacyAt(" 192.168.1.20:8080 ")).toBe(
      "Thinking happens at 192.168.1.20:8080, on a private network, and your questions go only there. Search and voice typing still use Sylo’s services.",
    );
    // an app at this computer's own address is not known to keep the thinking there (Jan and LiteLLM forward to remote models): it says where the questions go, not that they stay
    for (const here of ["localhost:1234", "127.0.0.1:11434", "http://[::1]:8080/v1"]) {
      const line = words.privacyAt(here);
      expect(line).toContain("on this computer, and Sylo sends your questions only there");
      expect(line).not.toMatch(/leave it|never leaves|doesn’t leave/);
      expect(line).not.toBe(words.PRIVACY_HERE());
    }
    expect(words.privacyAt("localhost:1337")).toBe(
      "Thinking happens in the app at localhost:1337 on this computer, and Sylo sends your questions only there. Search and voice typing still use Sylo’s services.",
    );
    expect(words.privacyAt(`10.0.0.${"1".repeat(80)}`).length).toBeLessThan(200);
    expect(words.localRowModel("Llama 3.3 70B", "openai")).toBe("Llama 3.3 70B · Another app");
    expect(words.localTrouble("disconnected", "openai", true)).toBe("Your app isn’t running");
    expect(words.refusedUseWords("public", "openai")).toBe(addressWords("public"));
    expect(words.refusedUseWords("not_tested", "openai")).toBe(addressWords("not_tested"));
  });

  test("the choice goes as the protocol's own frame: app openai, the room, and neither an address nor a key", () => {
    const frame = localChange(flowOf(base), { app: "openai", model: "llama-3.3-70b", context: LOCAL_CONTEXT });
    expect(JSON.stringify(frame)).not.toMatch(/address|prefix|http|secret|token/i);
    expect(frame.local).toEqual({ app: "openai", context: LOCAL_CONTEXT });
    expect(modelSetFrameSchema.safeParse({ type: "model_set", opId: "m1", ...frame }).success).toBe(true);
    expect(frame).toMatchObject({ provider: "local", local: { app: "openai", context: LOCAL_CONTEXT } });
  });

  test("the page writes nothing to a log: no console in the sheet or its words", () => {
    for (const file of ["ModelLocalSheet.tsx", "model-local.ts", "local-parts.tsx"]) {
      const text = ts.sys.readFile(filePathOf(new URL(`./${file}`, import.meta.url)));
      expect(text, file).toBeDefined();
      expect(text, file).not.toMatch(/console\./);
    }
  });
});

describe("the copy", () => {
  const spoken = (): string[] => {
    const every: TestAnswer[] = [
      { ok: true, verdict: "passed", firstWordsMs: 2400, tokensPerSecond: 60, context: LOCAL_CONTEXT },
      { ok: true, verdict: "too_slow", betterPick: "gemma3:12b" },
      ...(["context_short", "no_tool", "not_running", "model_missing", "failed"] as const).map((verdict) => ({ ok: true as const, verdict })),
      { ok: false },
    ];
    const lines: string[] = [];
    for (const answer of every) {
      const v = testView({ app: "lmstudio", model: "qwen/qwen3-30b", answer });
      for (const l of v.lines) {
        lines.push(l.text, l.sub ?? "");
      }
      if (v.notice) {
        lines.push(v.notice.title, v.notice.body);
      }
    }
    for (const seat of ["here", "elsewhere", "cloud"] as const) {
      for (const name of [undefined, "Studio"]) {
        const e = localEntry({ seat, connected: false, name, canMove: true });
        if (e) {
          lines.push(e.group, e.line, "note" in e ? e.note : "", "action" in e ? (e.action ?? "") : "");
        }
      }
    }
    for (const state of ["looking", "ready", "attention", "nothing"] as const) {
      lines.push(findFooter(state)?.text ?? "");
    }
    const down = local(downFrame("disconnected"));
    for (const here of [true, false]) {
      lines.push(troubleWords(down as never, here, "Studio") ?? "");
    }
    lines.push(bannerOf(downFrame("disconnected"), connectionsOf(downFrame("disconnected")), true, false, "Studio")?.text ?? "");
    lines.push(
      words.PRIVACY_COMPUTER(),
      words.LOCAL_CLOUD_LINE(),
      words.LOCAL_TITLE(),
      words.localPrivacyLine(),
      words.roomLine(LOCAL_CONTEXT),
      words.LOCAL_REMOVE().body(true),
      words.LOCAL_REMOVE().body(false),
      words.refusedUseWords("not_running", "ollama"),
      words.refusedUseWords("unavailable", "lmstudio"),
      ...(["name", "https", "public", "port", "port_needed", "invalid", "not_running", "not_model_app", "unavailable", "not_tested"] as const).flatMap(
        (code) => [addressWords(code), ...(code === "not_tested" ? [] : [addressTitle(code)])],
      ),
      words.ANOTHER_APP().title,
      words.ANOTHER_APP().line,
      words.ADDRESS_HELP(),
      words.KEY_HELP(),
      words.OTHER_APP_MODELS_NOTE(),
      words.privacyAt("192.168.1.20:8080"),
      words.privacyAt("localhost:1337"),
      words.localBanner("down", "openai", true, false) ?? "",
      words.localBanner("bad_model", "openai", false, true, false, "Studio") ?? "",
      checkedLine({ state: "ok", app: other() }, "192.168.1.20:8080", "sk-local-0123456789")?.sub ?? "",
      ...["passed", "too_slow", "context_short", "no_tool", "not_running", "model_missing", "failed"].flatMap((verdict) => {
        const v = testView({ app: "openai", model: "llama-3.3-70b", answer: { ok: true, verdict, context: LOCAL_CONTEXT } as TestAnswer });
        return [...v.lines.flatMap((l) => [l.text, l.sub ?? ""]), v.notice?.title ?? "", v.notice?.body ?? ""];
      }),
      ...Object.values(words.SERVER_OFF_HINT()),
      leftOutWords(app()) ?? "",
      "Your chats go to the model on your computer or at the private-network address you chose, not through Sylo’s services, while it is on.",
    );
    return lines.filter(Boolean);
  };

  test("never says agent, assistant, bot, self-hosted, server or host, never an em dash, never tokens or memory", () => {
    for (const line of spoken()) {
      expect(line, line).not.toMatch(/—|\b(agent|assistant|bot|self-hosted|server|host)\b/i);
      expect(line, line).not.toMatch(/\bMacs?\b/);
      expect(line, line).not.toMatch(/\btokens?\b|\bmemory\b/i);
    }
  });

  test("every sample state still reads: the Local model ones are among them", () => {
    for (const state of ["local", "local-connected", "local-down", "local-gone", "local-cloud"]) {
      expect(SAMPLE_MODEL_STATES).toContain(state);
    }
  });
});
