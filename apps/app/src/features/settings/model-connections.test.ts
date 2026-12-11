import {
  MODEL_STATE_LINES,
  type ModelChoice,
  type ModelProblemKind,
  type ModelSettingsFrame,
  type ModelState,
  modelProviders,
  modelSetFrameSchema,
  modelStateOf,
} from "@sylo/protocol/client/model";
import { describe, expect, test } from "vitest";

import {
  bannerOf,
  type Connection,
  canVerify,
  chooseModel,
  connectionLabel,
  connectionsOf,
  countWords,
  detailPrivacyLine,
  FALLBACK_TITLE,
  failureGoesOnEdit,
  failWords,
  fallbackChange,
  fallbackLine,
  filterModels,
  keyCheckOf,
  keyStepBusy,
  keyTitle,
  listingOf,
  logoRow,
  modelLabel,
  needsFix,
  offersPaste,
  ordered,
  ownModelPrivacyLine,
  removeChange,
  removeWords,
  rowAction,
  rowLine,
  STEP_LABELS,
  savedWords,
  searched,
  sentenceName,
  sourceWords,
  standingModel,
  startFix,
  startGuided,
  stepBack,
  stepNumber,
  switchChange,
  toModel,
  troubleWords,
  unofferedWords,
  verifyOf,
  wantsSearch,
} from "./model-connections";
import { answered, begin, flowOf, forgetChecked, PROVIDER_NAMES, READING_ORDER, settled, unsheeted } from "./model-settings";

const AT = Date.UTC(2026, 9, 26, 12, 0, 0);
const sylo: ModelSettingsFrame = {
  type: "model_settings",
  version: 0,
  use: "sylo",
  fallback: true,
  offered: ["anthropic", "openai", "google", "xai", "openrouter"],
};
const claude: ModelSettingsFrame = {
  ...sylo,
  version: 3,
  at: AT,
  use: "key",
  provider: "anthropic",
  tail: "a1b2",
  model: "claude-sonnet-4-5-20250929",
};
const MODELS: readonly ModelChoice[] = [
  { id: "m/one", name: "One" },
  { id: "m/two", name: "Two", recommended: true },
  { id: "m/three", name: "Three", costly: true },
];

/** What a Sylo of minor 104 sends: Sylo first, then a row for each saved connection, in reading order. */
type Row = { provider: "anthropic" | "openai" | "openrouter" | "google" | "xai"; model: string; state?: ModelState; answering?: boolean };
function withRows(base: ModelSettingsFrame, rows: readonly Row[], syloAnswers = false): ModelSettingsFrame {
  return {
    ...base,
    connections: [
      { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: syloAnswers },
      ...rows.map((row) => ({
        provider: row.provider,
        name: PROVIDER_NAMES[row.provider],
        model: row.model,
        tail: "a1b2",
        state: row.state ?? "ok",
        line: MODEL_STATE_LINES[row.state ?? "ok"],
        lastOk: AT,
        answering: row.answering === true,
      })),
    ],
  };
}
const several = withRows(
  sylo,
  [
    { provider: "anthropic", model: "claude-sonnet-5", answering: true },
    { provider: "openai", model: "gpt-6.1", state: "key_expired" },
    { provider: "openrouter", model: "anthropic/claude-sonnet-5" },
  ],
  false,
);

describe("the connections the page lists", () => {
  test("is Sylo alone, chosen and called Default, until a key is kept", () => {
    expect(connectionsOf(undefined)).toEqual([{ id: "sylo", name: "Sylo", model: "Default", selected: true, status: "ok", line: "Connected" }]);
    expect(connectionsOf(sylo)).toHaveLength(1);
    expect(connectionsOf({ type: "model_settings", version: 0, offered: [], unavailable: true })).toHaveLength(1);
  });

  test("takes the rows from the server's connections: Sylo first, then each saved provider as the server ordered them, the answering one chosen", () => {
    const rows = connectionsOf(several);
    expect(rows.map((r) => r.id)).toEqual(["sylo", "anthropic", "openai", "openrouter"]);
    expect(rows.filter((r) => r.selected).map((r) => r.id)).toEqual(["anthropic"]);
    expect(rows[0]).toMatchObject({ name: "Sylo", model: "Default", status: "ok", line: "Connected" });
    expect(rows[1]).toEqual({
      id: "anthropic",
      name: "Claude",
      model: "Claude Sonnet 5",
      modelId: "claude-sonnet-5",
      selected: true,
      status: "ok",
      line: "Connected",
      tail: "a1b2",
      lastOk: AT,
    });
    // the row that answers moves with the server, the others stay put
    const back = connectionsOf(withRows(sylo, [{ provider: "anthropic", model: "claude-sonnet-5" }], true));
    expect(back.map((r) => [r.id, r.selected])).toEqual([
      ["sylo", true],
      ["anthropic", false],
    ]);
  });

  test("says Default for Sylo whatever the server sent, and a model by the name a list gave", () => {
    expect(connectionsOf(several, { "gpt-6.1": "GPT-6.1 (new)" })[2]?.model).toBe("GPT-6.1 (new)");
  });

  test("carries how each stands, with the server's words", () => {
    const rows = connectionsOf(several);
    expect(rows[2]).toMatchObject({ status: "key_expired", line: "Key expired" });
    expect(rows[1]?.status).toBe("ok");
  });

  test("reads a Sylo below minor 104 (no connections) off the one key its choice frame names", () => {
    const [first, second] = connectionsOf(claude);
    expect(first).toMatchObject({ id: "sylo", selected: false });
    expect(second).toEqual({
      id: "anthropic",
      name: "Claude",
      model: "Claude Sonnet 4.5",
      modelId: "claude-sonnet-4-5-20250929",
      selected: true,
      status: "ok",
      line: "Connected",
      tail: "a1b2",
    });
    expect(connectionsOf({ ...claude, use: "sylo" }).map((r) => [r.id, r.selected])).toEqual([
      ["sylo", true],
      ["anthropic", false],
    ]);
    const trouble = connectionsOf({ ...claude, problem: { kind: "no_money", at: AT, fellBack: true } })[1];
    expect(trouble).toMatchObject({ status: "billing", line: "There's a billing issue" });
  });

  test("reads a model as the list named it, else from its id", () => {
    expect(connectionsOf(claude, { "claude-sonnet-4-5-20250929": "Claude Sonnet 4.5 (Sep)" })[1]?.model).toBe("Claude Sonnet 4.5 (Sep)");
    expect(modelLabel("anthropic/claude-sonnet-5")).toBe("Claude Sonnet 5");
    expect(modelLabel("claude-haiku-4-5")).toBe("Claude Haiku 4.5");
    expect(modelLabel("gpt-6.1")).toBe("GPT-6.1");
    expect(modelLabel("gpt-5-mini")).toBe("GPT-5 Mini");
    expect(modelLabel("gemini-3.5-flash")).toBe("Gemini 3.5 Flash");
    expect(modelLabel("grok-5")).toBe("Grok 5");
    expect(modelLabel("o5")).toBe("o5");
    expect(modelLabel("x", "")).toBe("X");
  });

  test("shows a logo for each provider the deployment offers, in reading order, and none for a provider it doesn't", () => {
    expect(logoRow(["openrouter", "anthropic"])).toEqual(["anthropic", "openrouter"]);
    expect(logoRow(READING_ORDER)).toEqual(["anthropic", "openai", "google", "xai", "openrouter"]);
    expect(logoRow([])).toEqual([]);
    // ChatGPT is signed in to through OpenAI's logo, which stays even where OpenAI keys are not offered
    expect(logoRow(["openrouter"], true)).toEqual(["openai", "openrouter"]);
    expect(logoRow(["openai", "openrouter"], true)).toEqual(["openai", "openrouter"]);
    expect(logoRow(["openrouter"], false)).toEqual(["openrouter"]);
  });
});

describe("a connection in trouble", () => {
  const row = (state: ModelState) => ({ status: state, line: MODEL_STATE_LINES[state] });

  test("says why in the server's few friendly words, and says nothing when it is well", () => {
    expect(troubleWords(row("ok"))).toBeUndefined();
    expect(troubleWords(row("disconnected"))).toBe("Got disconnected");
    expect(troubleWords(row("key_expired"))).toBe("Key expired");
    expect(troubleWords(row("billing"))).toBe("There's a billing issue");
    expect(troubleWords(row("busy"))).toBe("Busy right now");
    expect(troubleWords(row("model_gone"))).toBe("That model is gone");
  });

  test("offers Fix for what a person can mend, not for a provider that is only busy", () => {
    expect(needsFix("ok")).toBe(false);
    expect(needsFix("busy")).toBe(false);
    for (const status of ["disconnected", "key_expired", "billing", "model_gone"] as const) expect(needsFix(status)).toBe(true);
  });

  test("reads to a screen reader as who, with what, how it is doing and whether it answers", () => {
    const rows = connectionsOf(several);
    expect(connectionLabel(rows[2] as Connection)).toBe("OpenAI, GPT-6.1. Key expired");
    expect(connectionLabel(rows[1] as Connection)).toBe("Claude, Claude Sonnet 5. Working. Answering");
    expect(connectionLabel(rows[0] as Connection)).toBe("Sylo, Default. Working");
  });

  test("a banner over the list names the trouble of the connection chosen, and whether Sylo answered in its place", () => {
    const frame = (kind: ModelProblemKind, fellBack = true): ModelSettingsFrame =>
      withRows(
        { ...claude, problem: { kind, at: AT, fellBack } },
        [{ provider: "anthropic", model: "claude-sonnet-5", state: modelStateOf(kind), answering: !fellBack }],
        fellBack,
      );
    const said = (kind: ModelProblemKind, fellBack = true) => {
      const f = frame(kind, fellBack);
      return bannerOf(f, connectionsOf(f));
    };
    expect(said("overloaded")).toEqual({ text: "Claude is overloaded right now, so Sylo answered for now. It usually clears on its own.", tone: "warn" });
    expect(said("bad_model")).toEqual({
      text: "Claude no longer has the model you chose, so Sylo answered for now. Fix it and choose another model.",
      tone: "bad",
    });
    // Fallback off: Sylo's model did not step in, and the line says that rather than leaving it to be guessed
    const off = { ...frame("refused", false), fallback: false };
    expect(bannerOf(off, connectionsOf(off))?.text).toBe(
      "Claude turned down your key, and Fallback is off, so Sylo’s model didn’t step in. Fix it to use it again.",
    );
    expect(said("refused", false)?.text).toBe("Claude turned down your key. Fix it to use it again.");
    expect(said("no_money")?.tone).toBe("bad");
    expect(said("rate_limited")?.tone).toBe("warn");
    expect(said("down")?.text).toContain("couldn’t reach Claude");
    for (const kind of ["refused", "no_money", "rate_limited", "overloaded", "down", "bad_model"] as const) {
      expect(said(kind)?.text).not.toMatch(/agent|assistant|\bbot\b/i);
    }
  });

  test("a provider this Sylo no longer offers reads plainly, with no Fix, and says what to do for each setting of Fallback", () => {
    const gone = (fallback: boolean, answering: boolean): ModelSettingsFrame => ({
      ...withRows(
        { ...claude, problem: { kind: "down", at: AT, fellBack: fallback } },
        [{ provider: "anthropic", model: "claude-sonnet-5", state: "disconnected", answering }],
        !answering,
      ),
      fallback,
      offered: ["openai", "google", "xai", "openrouter"],
    });
    const on = gone(true, false);
    const rowOn = connectionsOf(on)[1] as Connection;
    expect(rowOn.unoffered).toBe(true);
    expect(troubleWords(rowOn)).toBe("Not available right now");
    expect(needsFix(rowOn.status, rowOn.unoffered)).toBe(false);
    expect(bannerOf(on, connectionsOf(on))).toEqual({
      text: "Claude isn’t available right now, so Sylo’s model is answering. Your key is kept for when it is.",
      tone: "warn",
    });
    // Fallback off: the row that answers is the one that fails, and the words say what to do
    const off = gone(false, true);
    expect((connectionsOf(off)[1] as Connection).selected).toBe(true);
    expect(bannerOf(off, connectionsOf(off))).toEqual({
      text: "Claude isn’t available right now, and Fallback is off, so Sylo can’t reply. Turn Fallback on, or choose Sylo.",
      tone: "bad",
    });
    // a provider that is offered and merely down is not this
    const down = withRows({ ...claude, problem: { kind: "down", at: AT, fellBack: true } }, [
      { provider: "anthropic", model: "claude-sonnet-5", state: "disconnected" },
    ]);
    expect((connectionsOf(down)[1] as Connection).unoffered).toBeUndefined();
    for (const text of [unofferedWords("Claude", true, false), unofferedWords("Claude", false, true), unofferedWords("Claude", false, false)]) {
      expect(text).not.toMatch(/agent|assistant|\bbot\b|unreachable/i);
    }
  });

  test("says nothing once the connection is well again, or when nothing went wrong", () => {
    const f = withRows({ ...claude, problem: { kind: "refused", at: AT, fellBack: true } }, [{ provider: "anthropic", model: "claude-sonnet-5" }]);
    expect(bannerOf(f, connectionsOf(f))).toBeUndefined();
    expect(bannerOf(claude, connectionsOf(claude))).toBeUndefined();
    expect(bannerOf(undefined, connectionsOf(undefined))).toBeUndefined();
  });
});

describe("switching and removing", () => {
  test("a tap on a row sets that choice whole, with no key: Sylo, or the provider's model on the key kept for it", () => {
    const rows = connectionsOf(several);
    const flow = flowOf(several);
    const toOpenai = switchChange(flow, rows[2] as Connection);
    expect(toOpenai).toEqual({ version: 0, use: "key", provider: "openai", model: "gpt-6.1", fallback: true });
    expect("apiKey" in toOpenai).toBe(false);
    const toSylo = switchChange(flow, rows[0] as Connection);
    expect(toSylo).toEqual({ version: 0, use: "sylo", fallback: true });
    for (const change of [toOpenai, toSylo]) expect(modelSetFrameSchema.safeParse({ type: "model_set", opId: "m1", ...change }).success).toBe(true);
  });

  test("the fallback switch sends the choice as it stands with only the switch moved", () => {
    const rows = connectionsOf(several);
    expect(fallbackChange(flowOf(several), rows, false)).toEqual({ version: 0, use: "key", provider: "anthropic", model: "claude-sonnet-5", fallback: false });
    const syloRows = connectionsOf(withRows(sylo, [{ provider: "anthropic", model: "claude-sonnet-5" }], true));
    expect(fallbackChange(flowOf(sylo), syloRows, false)).toEqual({ version: 0, use: "sylo", fallback: false });
    // off stays off while another thing changes
    const off = flowOf({ ...several, fallback: false });
    expect(switchChange(off, rows[2] as Connection).fallback).toBe(false);
    expect(fallbackChange(off, rows, true).fallback).toBe(true);
    expect(FALLBACK_TITLE()).toBe("Use Sylo’s model if this one can’t answer");
    expect(modelSetFrameSchema.safeParse({ type: "model_set", opId: "m1", ...fallbackChange(flowOf(several), rows, false) }).success).toBe(true);
  });

  test("the fallback is one account-wide value: any connection's switch writes the same change, and its words say so, on or off", () => {
    const rows = connectionsOf(several);
    // the same change whichever connection's detail the switch is in: it names the one that answers, never the one whose detail is open
    expect(fallbackChange(flowOf(several), rows, false)).toEqual(fallbackChange(flowOf(several), [...rows].reverse(), false));
    for (const on of [true, false]) {
      expect(fallbackLine(on)).toContain("one setting for all your connections");
      expect(fallbackLine(on)).not.toMatch(/agent|assistant|\bbot\b/i);
    }
    expect(fallbackLine(true)).toContain("goes to Sylo’s providers");
    expect(fallbackLine(false)).toContain("nothing goes to Sylo’s providers");
  });

  test("removes a connection by naming it: with Sylo when Sylo or that one answers, and keeping the one that answers when it is another", () => {
    const flow = flowOf(several);
    const rows = connectionsOf(several);
    // Claude answers, OpenAI goes: Claude stays chosen
    const dropOpenai = removeChange(flow, rows, "openai");
    expect(dropOpenai).toEqual({ version: 0, use: "key", provider: "anthropic", model: "claude-sonnet-5", fallback: true, forget: "openai" });
    // Claude answers and goes: Sylo takes over
    expect(removeChange(flow, rows, "anthropic")).toEqual({ version: 0, use: "sylo", fallback: true, forget: "anthropic" });
    // Sylo answers: any goes with Sylo
    const syloRows = connectionsOf(withRows(sylo, [{ provider: "anthropic", model: "claude-sonnet-5" }], true));
    expect(removeChange(flow, syloRows, "anthropic")).toEqual({ version: 0, use: "sylo", fallback: true, forget: "anthropic" });
    for (const change of [dropOpenai, removeChange(flow, rows, "anthropic")]) {
      expect(modelSetFrameSchema.safeParse({ type: "model_set", opId: "m1", ...change }).success).toBe(true);
    }
  });

  test("asks before a removal, and says who answers instead when the one chosen is removed", () => {
    const [, row] = connectionsOf(claude) as [Connection, Connection];
    expect(removeWords(row).title).toBe("Remove Claude?");
    expect(removeWords(row).body).toContain("answers with its own model instead");
    expect(removeWords({ ...row, selected: false }).body).not.toContain("instead");
    expect(removeWords(row).confirm).toBe("Remove");
  });
});

describe("the guided flow", () => {
  test("a logo opens that provider's key first, nothing chosen yet; two steps in all, the key then the model", () => {
    const g = startGuided("anthropic");
    expect(g).toEqual({ provider: "anthropic", mode: "add", step: "key", query: "" });
    expect(STEP_LABELS()).toEqual(["Key", "Model"]);
    expect(stepNumber("key")).toBe(1);
    expect(stepNumber("model")).toBe(2);
  });

  test("a checked key goes on to the models; Back goes to the key, and from the first step there is nothing before it", () => {
    const g = startGuided("openai");
    const models = toModel(g);
    expect(models).toMatchObject({ step: "model", query: "" });
    // a search typed before is not carried over, and a model chosen stays
    expect(toModel(chooseModel(searched(g, "gp"), "gpt-6.1"))).toMatchObject({ step: "model", model: "gpt-6.1", query: "" });
    expect(toModel(models)).toBe(models);
    expect(stepBack(chooseModel(models, "gpt-6.1"))).toMatchObject({ step: "key", model: "gpt-6.1" });
    expect(stepBack(g)).toBeUndefined();
  });

  test("Fix opens at the key step with the model it had chosen, and with none when that model has gone", () => {
    const row = (state: ModelState) =>
      connectionsOf(withRows(sylo, [{ provider: "anthropic", model: "claude-sonnet-5", state, answering: true }]))[1] as Connection & { id: "anthropic" };
    expect(startFix(row("key_expired"))).toEqual({ provider: "anthropic", mode: "fix", step: "key", model: "claude-sonnet-5", query: "" });
    expect(startFix(row("disconnected")).step).toBe("key");
    expect(startFix(row("model_gone"))).toEqual({ provider: "anthropic", mode: "fix", step: "key", query: "" });
  });

  test("words the key step for adding and for fixing", () => {
    expect(keyTitle("anthropic", "add")).toBe("Paste your Claude key");
    expect(keyTitle("google", "fix")).toBe("Paste a new Gemini key");
    expect(savedWords("anthropic", "claude-sonnet-5", "Claude Sonnet 5")).toBe("Sylo now answers with Claude Sonnet 5 from Claude.");
  });

  test("the success line names the model the person picked, not its maker", () => {
    // OpenRouter lists "Maker: Model"; the line says where it runs, so the maker's prefix goes and the model stays (this said "Anthropic" before)
    expect(savedWords("openrouter", "anthropic/claude-haiku-5.5", "Anthropic: Claude Haiku 5.5")).toBe(
      "Sylo now answers with Claude Haiku 5.5 from OpenRouter.",
    );
    expect(savedWords("openrouter", "deepseek/deepseek-v4-flash-vision-exp", "DeepSeek: DeepSeek V4 Flash Vision Exp")).toBe(
      "Sylo now answers with DeepSeek V4 Flash Vision Exp from OpenRouter.",
    );
    // no name heard: the id made readable, still the model
    expect(savedWords("openrouter", "anthropic/claude-haiku-5.5")).toBe("Sylo now answers with Claude Haiku 5.5 from OpenRouter.");
    // a maker's own list gives plain names, left as they are
    expect(savedWords("openai", "gpt-6.1", "GPT-6.1: mini")).toBe("Sylo now answers with GPT-6.1: mini from OpenAI.");
    expect(sentenceName("Claude Haiku 5.5")).toBe("Claude Haiku 5.5");
    expect(sentenceName("Anthropic:")).toBe("Anthropic:");
    // copy rules: no em dash, and none of the words the being is never called
    for (const line of [savedWords("openrouter", "a/b", "Maker: Some Long Model Name 4.1 Flash Vision Exp")])
      expect(line).not.toMatch(/—|\b(agent|assistant|bot)\b/i);
  });

  test("Paste is there for an empty key field, and for a key the last check turned down (it replaces it)", () => {
    const failed = verifyOf(
      answered(begin(flowOf(sylo), "set", "m1", "anthropic"), { op: "set", opId: "m1", outcome: "refused", code: "key_refused" }),
      "anthropic",
    );
    expect(failed.phase).toBe("failed");
    expect(offersPaste("", { phase: "idle" })).toBe(true);
    expect(offersPaste("sk-typed-by-hand", { phase: "idle" })).toBe(false);
    expect(offersPaste("sk-wrong-key-1234", failed)).toBe(true);
    expect(offersPaste("sk-checking-1234", { phase: "checking" })).toBe(false);
  });
});

describe("the models step", () => {
  const many: readonly ModelChoice[] = Array.from({ length: 8 }, (_, i) => ({ id: `gpt-${i}`, name: `GPT ${i}` }));

  test("puts the recommended model first, and starts on it", () => {
    expect(ordered(MODELS).map((m) => m.id)).toEqual(["m/two", "m/one", "m/three"]);
    expect(standingModel(MODELS, undefined)).toBe("m/two");
    expect(standingModel(MODELS, "m/three")).toBe("m/three");
    // a model the list no longer has is not kept
    expect(standingModel(MODELS, "gone")).toBe("m/two");
    expect(standingModel([], undefined)).toBeUndefined();
  });

  test("searches names and ids, every word typed, and counts what is left", () => {
    expect(filterModels(MODELS, "").length).toBe(3);
    expect(filterModels(MODELS, "TWO").map((m) => m.id)).toEqual(["m/two"]);
    expect(filterModels(MODELS, "m/ th").map((m) => m.id)).toEqual(["m/three"]);
    expect(filterModels(MODELS, "nothing")).toEqual([]);
    expect(countWords(3, 38, "")).toBe("38 models");
    expect(countWords(2, 38, "gpt")).toBe("2 of 38 models");
    expect(countWords(1, 1, "")).toBe("1 model");
  });

  test("wants a search only when the list is long", () => {
    expect(wantsSearch(MODELS)).toBe(false);
    expect(wantsSearch(many)).toBe(true);
    expect(searched(startGuided("openai"), "gp").query).toBe("gp");
  });

  test("reads the list off the flow: loading, ready for this provider, or why it could not load", () => {
    const start = flowOf(sylo);
    expect(listingOf(start, "anthropic")).toEqual({ phase: "idle" });
    const loading = begin(start, "check", "m1", "anthropic");
    expect(listingOf(loading, "anthropic")).toEqual({ phase: "loading" });
    const ready = answered(loading, { op: "check", opId: "m1", outcome: "done", models: MODELS });
    expect(listingOf(ready, "anthropic")).toEqual({ phase: "ready", models: ordered(MODELS), source: "live" });
    // asked before any key, it is the general list; a source the server names wins
    const publicList = answered(begin(start, "check", "m3", "anthropic", false, "public"), { op: "check", opId: "m3", outcome: "done", models: MODELS });
    expect(listingOf(publicList, "anthropic")).toMatchObject({ phase: "ready", source: "public" });
    const named = answered(begin(start, "check", "m4", "anthropic", false, "public"), {
      op: "check",
      opId: "m4",
      outcome: "done",
      models: MODELS,
      source: "live",
    });
    expect(listingOf(named, "anthropic")).toMatchObject({ source: "live" });
    expect(sourceWords("public", "anthropic")).toBe("A general list of Claude models. Your key confirms which ones run.");
    expect(sourceWords("live", "openai")).toBe("The OpenAI models your key can run.");
    // another provider's list is not this one's
    expect(listingOf(ready, "openai")).toEqual({ phase: "idle" });
    const failed = answered(begin(start, "check", "m2", "anthropic"), { op: "check", opId: "m2", outcome: "offline" });
    expect(listingOf(failed, "anthropic")).toEqual({ phase: "failed", words: "Not connected, so nothing changed." });
  });
});

describe("the key step: verifying", () => {
  const pending = begin(flowOf(sylo), "set", "m1", "anthropic");

  test("is checking while the change is on its way, saved when it holds, and failed with the cause when it doesn't", () => {
    expect(verifyOf(flowOf(sylo), "anthropic")).toEqual({ phase: "idle" });
    expect(verifyOf(pending, "anthropic")).toEqual({ phase: "checking" });
    expect(verifyOf(answered(pending, { op: "set", opId: "m1", outcome: "done" }), "anthropic")).toEqual({ phase: "saved" });
    const bad = verifyOf(answered(pending, { op: "set", opId: "m1", outcome: "refused", code: "key_refused" }), "anthropic");
    expect(bad).toMatchObject({ phase: "failed", title: "That key didn’t work", tone: "bad" });
  });

  test("the failed notice goes when the key changes (typed, pasted or cleared), and only that notice", () => {
    const refused = answered(pending, { op: "set", opId: "m1", outcome: "refused", code: "key_refused" });
    const bad = verifyOf(refused, "anthropic");
    expect(failureGoesOnEdit(bad)).toBe(true);
    // what the sheet does on a change: let the last answer go
    expect(verifyOf(settled(refused), "anthropic")).toEqual({ phase: "idle" });
    // a check on its way or a saved key is not an old failure
    expect(failureGoesOnEdit(verifyOf(pending, "anthropic"))).toBe(false);
    expect(failureGoesOnEdit(verifyOf(answered(pending, { op: "set", opId: "m1", outcome: "done" }), "anthropic"))).toBe(false);
    expect(failureGoesOnEdit({ phase: "idle" })).toBe(false);
  });

  test("a failed list is not a failed key", () => {
    const failedList = answered(begin(flowOf(sylo), "check", "m1", "anthropic"), { op: "check", opId: "m1", outcome: "refused", code: "unavailable" });
    expect(verifyOf(failedList, "anthropic")).toEqual({ phase: "idle" });
  });

  test("says each of the six endings in a few words: the cause first, what to do second, never a raw code", () => {
    const codes = ["key_refused", "no_money", "rate_limited", "overloaded", "provider_down", "bad_model"] as const;
    const said = codes.map((code) => failWords(code, "refused", "anthropic"));
    expect(said.map((s) => s.title)).toEqual([
      "That key didn’t work",
      "There’s a billing issue",
      "Claude is busy",
      "Claude is busy",
      "Can’t reach Claude",
      "That model doesn’t run on this key",
    ]);
    for (const s of said) {
      expect(`${s.title} ${s.body}`).not.toMatch(/\b\d{3}\b|invalid_api_key|insufficient_quota|agent|assistant|\bbot\b/i);
      expect(s.body.length).toBeGreaterThan(10);
    }
    expect(said[1]?.body).toContain("billing issue");
    expect(said.map((s) => s.tone)).toEqual(["bad", "bad", "warn", "warn", "warn", "bad"]);
  });

  test("keeps the list a refused model comes back with, for the sheet to offer", () => {
    const set = begin(flowOf(sylo), "set", "m1", "anthropic", true);
    const refused = answered(set, { op: "set", opId: "m1", outcome: "refused", code: "bad_model", models: MODELS });
    expect(verifyOf(refused, "anthropic")).toMatchObject({ phase: "failed", title: "That model doesn’t run on this key" });
    expect(listingOf(refused, "anthropic")).toEqual({ phase: "ready", models: ordered(MODELS), source: "live" });
    // any other refusal brings no list
    const wrong = answered(set, { op: "set", opId: "m1", outcome: "refused", code: "key_refused" });
    expect(listingOf(wrong, "anthropic")).toEqual({ phase: "idle" });
  });

  test("says the rest in words too: offline, and a change another device made", () => {
    expect(failWords(undefined, "offline", "openai")).toMatchObject({ title: "Not connected", tone: "warn" });
    expect(failWords("changed", "refused", "openai").body).toContain("Changed on another device");
  });

  test("the key step reads its own check off the flow: on its way, why the key wasn't taken, or nothing", () => {
    const start = flowOf(sylo);
    expect(keyCheckOf(start, "anthropic")).toEqual({ phase: "idle" });
    const asking = begin(start, "check", "m1", "anthropic", false, "live");
    expect(keyCheckOf(asking, "anthropic")).toEqual({ phase: "checking" });
    // another provider's check is not this one's
    expect(keyCheckOf(asking, "openai")).toEqual({ phase: "idle" });
    const refused = answered(asking, { op: "check", opId: "m1", outcome: "refused", code: "key_refused" });
    expect(keyCheckOf(refused, "anthropic")).toMatchObject({ phase: "failed", title: "That key didn’t work", tone: "bad" });
    expect(failureGoesOnEdit(keyCheckOf(refused, "anthropic"))).toBe(true);
    expect(keyCheckOf(settled(refused), "anthropic")).toEqual({ phase: "idle" });
    // a key that is out of credit, and one the provider could not be asked about, say so
    expect(keyCheckOf(answered(asking, { op: "check", opId: "m1", outcome: "refused", code: "no_money" }), "anthropic")).toMatchObject({
      title: "There’s a billing issue",
    });
    expect(keyCheckOf(answered(asking, { op: "check", opId: "m1", outcome: "offline" }), "anthropic")).toMatchObject({ title: "Not connected", tone: "warn" });
    // nothing is saved at this step, so the catch-all never says it didn't save; a key with no models is not "that model"
    const odd = keyCheckOf(answered(asking, { op: "check", opId: "m1", outcome: "refused", code: "unavailable" }), "anthropic");
    expect(odd).toMatchObject({ phase: "failed", title: "That didn’t check" });
    const none = keyCheckOf(answered(asking, { op: "check", opId: "m1", outcome: "refused", code: "bad_model" }), "openai");
    expect(none).toMatchObject({ phase: "failed", title: "No models on this key", tone: "bad" });
    for (const k of [odd, none]) expect(k.phase === "failed" && `${k.title} ${k.body}`).not.toMatch(/—|\b(agent|assistant|bot)\b/i);
  });

  test("the key step is busy while a change a closed sheet left is on its way, so Continue never looks live and does nothing", () => {
    const start = flowOf(sylo);
    expect(keyStepBusy(start, "anthropic")).toBe(false);
    const connecting = begin(start, "set", "m1", "anthropic", true);
    expect(keyCheckOf(connecting, "anthropic")).toEqual({ phase: "idle" });
    expect(keyStepBusy(connecting, "anthropic")).toBe(true);
    // its own check is "checking", which says so itself
    const asking = begin(start, "check", "m2", "anthropic", false, "live");
    expect(keyStepBusy(asking, "anthropic")).toBe(false);
    // a check left running in a closed sheet is let go, so nothing is waited on in the next
    expect(keyStepBusy(unsheeted(asking), "anthropic")).toBe(false);
    expect(keyStepBusy(unsheeted(asking), "openai")).toBe(false);
  });

  test("a key Connect turned down says so, and offers the way back to the key; a model or a connection problem does not", () => {
    const set = begin(flowOf(sylo), "set", "m1", "openai", true);
    const outcome = (code: Parameters<typeof answered>[1]["code"], outcome: "refused" | "offline" = "refused") =>
      verifyOf(answered(set, { op: "set", opId: "m1", outcome, ...(code === undefined ? {} : { code }) }), "openai");
    expect(outcome("no_money")).toMatchObject({ phase: "failed", title: "There’s a billing issue", atKey: "no_money" });
    expect(outcome("key_refused")).toMatchObject({ phase: "failed", atKey: "key_refused" });
    expect(outcome("bad_model")).not.toHaveProperty("atKey");
    expect(outcome("provider_down")).not.toHaveProperty("atKey");
    expect(outcome(undefined, "offline")).not.toHaveProperty("atKey");
  });

  test("a key that checked out lists what it can run, and the models step reads that list", () => {
    const asking = begin(flowOf(sylo), "check", "m1", "anthropic", false, "live");
    const listed = answered(asking, { op: "check", opId: "m1", outcome: "done", models: MODELS, source: "live" });
    expect(keyCheckOf(listed, "anthropic")).toEqual({ phase: "idle" });
    expect(listingOf(listed, "anthropic")).toEqual({ phase: "ready", models: ordered(MODELS), source: "live" });
    // the key typed changes: the list it gave is let go, so Continue asks again
    expect(listingOf(forgetChecked(listed), "anthropic")).toEqual({ phase: "idle" });
  });

  test("lets Continue through only with a key that looks right, nothing on its way, and a Sylo that takes it", () => {
    const idle = { phase: "idle" } as const;
    expect(canVerify({ typedOk: true, verify: idle, editable: true })).toBe(true);
    expect(canVerify({ typedOk: false, verify: idle, editable: true })).toBe(false);
    expect(canVerify({ typedOk: true, verify: { phase: "checking" }, editable: true })).toBe(false);
    expect(canVerify({ typedOk: true, verify: { phase: "saved" }, editable: true })).toBe(false);
    expect(canVerify({ typedOk: true, verify: idle, editable: false })).toBe(false);
    // after a failure the person tries again
    expect(canVerify({ typedOk: true, verify: { phase: "failed", ...failWords("key_refused", "refused", "openai") }, editable: true })).toBe(true);
  });
});

describe("the Model row in Settings", () => {
  test("says who answers: Sylo by default, else the provider and its model, and what is wrong with it", () => {
    expect(rowLine(undefined)).toBe("Sylo · Default");
    expect(rowLine(sylo)).toBe("Sylo · Default");
    expect(rowLine({ ...claude, use: "sylo" })).toBe("Sylo · Default");
    expect(rowLine(claude)).toBe("Claude · Claude Sonnet 4.5");
    expect(rowLine({ ...claude, problem: { kind: "refused", at: AT, fellBack: true } })).toBe("Claude · Claude Sonnet 4.5 · Key expired");
    expect(rowLine(several)).toBe("Claude · Claude Sonnet 5");
    expect(rowLine(withRows(sylo, [{ provider: "openai", model: "gpt-6.1", state: "busy", answering: true }]))).toBe("OpenAI · GPT-6.1 · Busy right now");
  });
});

describe("a ChatGPT connection", () => {
  // today at 4:20 pm, so the time reads without a day whatever day the test runs
  const AT_RESET = new Date(new Date().setHours(16, 20, 0, 0)).getTime();
  const chatgptFrame = (state: ModelState, over: { resetAt?: number; fellBack?: boolean; answering?: boolean } = {}): ModelSettingsFrame => ({
    ...sylo,
    offered: ["anthropic", "openai", "chatgpt"],
    linkRoute: "local",
    version: 4,
    at: AT,
    use: "key",
    provider: "chatgpt",
    model: "gpt-6.1-sol",
    problem:
      state === "ok"
        ? undefined
        : {
            kind: state === "signed_out" ? "signed_out" : state === "plan_limit" ? "plan_limit" : "not_eligible",
            at: AT,
            fellBack: over.fellBack ?? true,
            ...(over.resetAt === undefined ? {} : { resetAt: over.resetAt }),
          },
    connections: [
      { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: over.answering === false },
      {
        provider: "chatgpt",
        name: "ChatGPT",
        model: "gpt-6.1-sol",
        account: "j•••@example.com",
        plan: "Plus",
        state,
        line: MODEL_STATE_LINES[state],
        answering: over.answering !== false,
        ...(over.resetAt === undefined ? {} : { resetAt: over.resetAt }),
      },
    ],
  });

  test("reads the account, the plan and the model, and has no key", () => {
    const [, row] = connectionsOf(chatgptFrame("ok")) as [Connection, Connection];
    expect(row).toMatchObject({
      id: "chatgpt",
      name: "ChatGPT",
      model: "GPT-6.1 Sol",
      account: "j•••@example.com",
      plan: "Plus",
      selected: true,
      status: "ok",
    });
    expect(row.tail).toBeUndefined();
    expect(troubleWords(row)).toBeUndefined();
    expect(rowAction(row)).toBeUndefined();
  });

  test("signed out: its short line, the Sign in again action, and the row stays the chosen one while Sylo's model answers", () => {
    const rows = connectionsOf(chatgptFrame("signed_out", { answering: false }));
    const row = rows[1] as Connection;
    expect(troubleWords(row)).toBe("Signed out");
    expect(rowAction(row)).toEqual({ kind: "signin", label: "Sign in again" });
    expect(row).toMatchObject({ selected: false, keepsChoice: true });
    expect(rows[0]?.selected).toBe(true);
    expect(connectionLabel(row)).toContain("ChatGPT Plus · j•••@example.com");
    expect(connectionLabel(row)).toContain("Your choice");
    expect(bannerOf(chatgptFrame("signed_out", { answering: false }), rows)).toMatchObject({
      text: "You’re signed out of ChatGPT. Sylo’s model is answering until you sign in again.",
      tone: "warn",
    });
    // a store build can't sign in again: the banner says what happens instead of promising it
    expect(bannerOf(chatgptFrame("signed_out", { answering: false }), rows, false)?.text).toBe(
      "You’re signed out of ChatGPT, and this app can’t sign you in again. Sylo’s model is answering. Remove ChatGPT to clear it.",
    );
  });

  test("a limit: the reset time when ChatGPT said it, and the plain title and Manage usage when it did not", () => {
    const withReset = chatgptFrame("plan_limit", { resetAt: AT_RESET, answering: false });
    const banner = bannerOf(withReset, connectionsOf(withReset));
    expect(banner?.text).toBe("You’ve used your ChatGPT plan’s limit for now. It resets at 4:20\u00a0pm. Sylo’s model is answering until then.");
    expect(rowAction(connectionsOf(withReset)[1] as Connection)).toEqual({ kind: "usage", label: "Manage usage" });
    const without = chatgptFrame("plan_limit", { answering: false });
    const plain = bannerOf(without, connectionsOf(without));
    expect(plain).toMatchObject({ title: "Usage limit reached", text: expect.stringContaining("Check your usage in ChatGPT settings.") });
    expect(plain?.text).not.toMatch(/resets/);
    expect(troubleWords(connectionsOf(without)[1] as Connection)).toBe("Usage limit reached");
  });

  test("the fallback switch keeps ChatGPT chosen while Sylo's model answers in its place", () => {
    for (const state of ["plan_limit", "signed_out", "not_eligible"] as const) {
      const frame = chatgptFrame(state, { answering: false });
      const rows = connectionsOf(frame);
      for (const on of [true, false]) {
        expect(fallbackChange(flowOf(frame), rows, on)).toEqual({ version: 4, use: "key", provider: "chatgpt", model: "gpt-6.1-sol", fallback: on });
      }
    }
  });

  test("a plan that doesn't include this: the protocol's sentence and the way to a key", () => {
    const frame = chatgptFrame("not_eligible", { answering: false });
    const rows = connectionsOf(frame);
    expect(bannerOf(frame, rows)?.text).toContain("Your ChatGPT plan doesn’t include this. It needs Plus, Pro or a work plan.");
    expect(rowAction(rows[1] as Connection)).toEqual({ kind: "apikey", label: "Use an API key instead" });
  });

  test("a button for what this deployment can't do is not shown: no sign-in on the local route, no key where OpenAI keys aren't offered", () => {
    const signedOut = connectionsOf(chatgptFrame("signed_out", { answering: false }))[1] as Connection;
    expect(rowAction(signedOut, { signIn: false, key: true })).toBeUndefined();
    expect(rowAction(signedOut, { signIn: true, key: false })).toEqual({ kind: "signin", label: "Sign in again" });
    const noPlan = connectionsOf(chatgptFrame("not_eligible", { answering: false }))[1] as Connection;
    expect(rowAction(noPlan, { signIn: true, key: false })).toBeUndefined();
    expect(rowAction(noPlan, { signIn: false, key: true })).toEqual({ kind: "apikey", label: "Use an API key instead" });
    // the usage page needs neither
    const limit = connectionsOf(chatgptFrame("plan_limit", { answering: false }))[1] as Connection;
    expect(rowAction(limit, { signIn: false, key: false })).toEqual({ kind: "usage", label: "Manage usage" });
  });

  test("a key's trouble keeps Fix, and removing says sign-in rather than key", () => {
    const [, row] = connectionsOf(several) as [Connection, Connection, Connection];
    expect(rowAction({ ...row, status: "key_expired" })).toEqual({ kind: "fix", label: "Fix" });
    const [, chat] = connectionsOf(chatgptFrame("ok")) as [Connection, Connection];
    expect(removeWords(chat).body).toBe("Sylo forgets this sign-in and answers with its own model instead. To use ChatGPT again, you sign in again.");
  });
});

describe("where a person's chats go while their own model is on", () => {
  test("OpenRouter says the model's maker too; a maker's own key says the maker", () => {
    expect(ownModelPrivacyLine("openrouter")).toBe("Your chats go to OpenRouter and the model’s maker, under their terms, while this model is on.");
    expect(ownModelPrivacyLine("anthropic")).toBe("Your chats go to Claude, under its terms, while this model is on.");
  });

  test("a local model's line says where the chats go, to the model on the computer or at the address chosen, and never that they stay on the computer", () => {
    const line = ownModelPrivacyLine("local");
    expect(line).toBe("Your chats go to the model on your computer or at the private-network address you chose, not through Sylo’s services, while it is on.");
    expect(line).not.toMatch(/stay on your computer|never leave|doesn’t leave|doesn't leave/i);
  });

  test("is one plain sentence in Sylo's voice, for every provider", () => {
    for (const id of modelProviders) {
      const line = ownModelPrivacyLine(id);
      expect(line).not.toMatch(/agent|assistant|bot|—/i);
      expect(line.split(". ").length).toBe(1);
      expect(line.length).toBeLessThan(150); // the local one says where the chats go and that Sylo's services are not on the way
    }
  });
});

describe("a ChatGPT connection while its sign-in is closed", () => {
  const frame = (linkRoute: "code" | "local"): ModelSettingsFrame => ({
    type: "model_settings",
    version: 3,
    use: "key",
    fallback: true,
    offered: ["openai", "chatgpt"],
    linkRoute,
    provider: "chatgpt",
    model: "gpt-6.1-sol",
    connections: [
      { provider: "sylo", name: "Sylo", model: "Default", state: "ok", line: "Connected", answering: true },
      { provider: "chatgpt", name: "ChatGPT", model: "gpt-6.1-sol", state: "ok", line: "Connected", answering: false },
    ],
  });

  test("on the cloud's route it stands as not available yet, with plain words, no sign-in button, and Sylo's model answering", () => {
    const rows = connectionsOf(frame("code"));
    const row = rows[1] as Connection;
    expect(row).toMatchObject({ id: "chatgpt", unoffered: true, status: "disconnected" });
    expect(troubleWords(row)).toBe("Not available yet");
    expect(rowAction(row)).toBeUndefined();
    expect(unofferedWords("ChatGPT", true, false, "chatgpt")).toBe(
      "Connecting a ChatGPT plan isn’t available yet, so Sylo’s model is answering. You can remove it.",
    );
    expect(unofferedWords("ChatGPT", false, false, "chatgpt")).not.toMatch(/agent|assistant|\bbot\b/i);
  });

  test("its detail sheet drops the line saying chats go to ChatGPT while held, and keeps it where the plan works", () => {
    const held = connectionsOf(frame("code"))[1] as Connection;
    expect(detailPrivacyLine(held)).toBeUndefined();
    const working = connectionsOf(frame("local"))[1] as Connection;
    expect(detailPrivacyLine(working)).toBe("Your chats go to ChatGPT, under its terms, while this model is on.");
  });

  test("on a route that runs on the person's own computer it is left as it was", () => {
    expect(connectionsOf(frame("local"))[1]).toMatchObject({ status: "ok" });
    expect((connectionsOf(frame("local"))[1] as Connection).unoffered).toBeUndefined();
  });
});
