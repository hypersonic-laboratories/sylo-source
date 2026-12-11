import { type ModelChoice, type ModelSettingsFrame, modelSetFrameSchema } from "@sylo/protocol/client/model";
import { describe, expect, test } from "vitest";

import {
  answered,
  begin,
  canBegin,
  canChange,
  fallbackOf,
  flowOf,
  forgetChecked,
  heard,
  keyChange,
  keyLooksRight,
  modelLine,
  offeredProviders,
  ownModelNotice,
  PROVIDER_NAMES,
  refusedWords,
  settled,
  startModel,
  statusWords,
  syloChange,
  wayOf,
} from "./model-settings";

const AT = Date.UTC(2026, 9, 26, 12, 0, 0);
const first: ModelSettingsFrame = { type: "model_settings", version: 0, use: "sylo", fallback: true, offered: ["openrouter"] };
const kept: ModelSettingsFrame = {
  type: "model_settings",
  version: 4,
  at: AT,
  use: "key",
  provider: "openrouter",
  tail: "a1b2",
  model: "anthropic/claude-sonnet-5",
  fallback: true,
  offered: ["openrouter"],
};
const MODELS: readonly ModelChoice[] = [
  { id: "a/one", name: "One" },
  { id: "a/two", name: "Two", recommended: true },
  { id: "a/three", costly: true },
];

// Joined at run time: a made-up key, not one of any account.
const PASTED = ["sk", "or", "v1", "abcdef"].join("-");

describe("the model choice", () => {
  test("reads as Sylo's own, fallback on, until your Sylo says otherwise", () => {
    expect(wayOf(undefined)).toBe("sylo");
    expect(wayOf(first)).toBe("sylo");
    expect(fallbackOf(undefined)).toBe(true);
  });

  test("lists only the providers the deployment offers, in reading order: Claude, OpenAI, Gemini, Grok, OpenRouter", () => {
    expect(offeredProviders({ ...first, offered: ["openrouter", "google", "openai"] })).toEqual(["openai", "google", "openrouter"]);
    expect(offeredProviders({ ...first, offered: ["xai", "openrouter", "anthropic", "google", "openai"] })).toEqual([
      "anthropic",
      "openai",
      "google",
      "xai",
      "openrouter",
    ]);
    expect(offeredProviders(first)).toEqual(["openrouter"]);
    expect(offeredProviders(undefined)).toEqual([]);
  });

  test("names providers as a person says them", () => {
    expect(["anthropic", "openai", "google", "xai", "openrouter"].map((p) => PROVIDER_NAMES[p as keyof typeof PROVIDER_NAMES])).toEqual([
      "Claude",
      "OpenAI",
      "Gemini",
      "Grok",
      "OpenRouter",
    ]);
  });

  test("takes a key only if it looks like one", () => {
    expect(keyLooksRight(PASTED)).toBe(true);
    expect(keyLooksRight(`  ${PASTED}  `)).toBe(true);
    expect(keyLooksRight("short")).toBe(false);
    expect(keyLooksRight("has a space inside")).toBe(false);
    expect(keyLooksRight("")).toBe(false);
  });

  test("starts on the recommended model, else the first", () => {
    expect(startModel(MODELS)).toBe("a/two");
    expect(startModel([{ id: "x/y" }])).toBe("x/y");
    expect(startModel([])).toBeUndefined();
  });

  test("tags the recommended model and the costly one, and no other", () => {
    expect(modelLine({ id: "a/b", recommended: true })).toBe("Recommended");
    expect(modelLine({ id: "a/b", costly: true })).toBe("Costly");
    expect(modelLine({ id: "a/b" })).toBeUndefined();
  });
});

describe("a refused check or change", () => {
  test("gets one calm sentence for every code, none of them naming a key", () => {
    const codes = ["unavailable", "no_keys", "busy", "changed", "key_refused", "no_money", "rate_limited", "provider_down", "bad_model", "refused"] as const;
    const words = codes.map((code) => refusedWords("refused", code, "openrouter"));
    expect(new Set(words).size).toBe(codes.length);
    for (const line of words) expect(line).not.toMatch(/\bkeys\b|sealed|agent|assistant|bot\b/i);
    expect(refusedWords("refused", "key_refused", "openai")).toBe("OpenAI didn’t accept that key. Check it and paste it again.");
    expect(refusedWords("refused", "no_keys", "anthropic")).toBe("Sylo is locked. Open the app on your phone to unlock it, then try again.");
    expect(refusedWords("offline", undefined, undefined)).toBe("Not connected, so nothing changed.");
  });
});

describe("the key check and the change", () => {
  test("a check that works lists the models, and a change that is kept clears them", () => {
    let flow = flowOf(first);
    expect(canBegin(flow)).toBe(true);
    flow = begin(flow, "check", "m1", "openrouter");
    expect(canBegin(flow)).toBe(false);
    flow = answered(flow, { op: "check", opId: "m1", outcome: "done", models: MODELS });
    expect(flow.pending).toBeUndefined();
    expect(flow.checked).toEqual({ provider: "openrouter", models: MODELS, source: "live" });
    flow = begin(flow, "set", "m2", "openrouter");
    flow = answered(flow, { op: "set", opId: "m2", outcome: "done" });
    expect(flow.checked).toBeUndefined();
    expect(flow.saved).toBe(true);
    expect(flow.problem).toBeUndefined();
  });

  test("a refused check says why and lists nothing", () => {
    let flow = begin(flowOf(first), "check", "m1", "openai");
    flow = answered(flow, { op: "check", opId: "m1", outcome: "refused", code: "key_refused" });
    expect(flow.checked).toBeUndefined();
    expect(flow.problem).toBe("OpenAI didn’t accept that key. Check it and paste it again.");
    expect(canBegin(flow)).toBe(true);
  });

  test("a refused change keeps the listed models, so the person can change the model or try the key again, and says how it was refused", () => {
    let flow = answered(begin(flowOf(first), "check", "m1", "openrouter"), { op: "check", opId: "m1", outcome: "done", models: MODELS });
    flow = answered(begin(flow, "set", "m2", "openrouter"), { op: "set", opId: "m2", outcome: "refused", code: "no_money" });
    expect(flow.checked?.models).toEqual(MODELS);
    expect(flow.problem).toContain("out of credit");
    expect(flow.failed).toEqual({ op: "set", outcome: "refused", code: "no_money" });
    // one that carried a key is the sheet's to say, not the page's behind it
    const carried = answered(begin(flowOf(first), "set", "m9", "openrouter", true), { op: "set", opId: "m9", outcome: "refused", code: "key_refused" });
    expect(carried.failed).toEqual({ op: "set", outcome: "refused", code: "key_refused", sheet: true });
    flow = answered(begin(flowOf(kept), "set", "m3", "openrouter"), { op: "set", opId: "m3", outcome: "offline" });
    expect(flow.problem).toBe("Not connected, so nothing changed.");
    expect(flow.failed).toEqual({ op: "set", outcome: "offline" });
  });

  test("the next operation, and a sheet opening or closing, let the last word go", () => {
    const failed = answered(begin(flowOf(first), "set", "m1", "openai"), { op: "set", opId: "m1", outcome: "refused", code: "key_refused" });
    expect(begin(failed, "check", "m2", "openai").failed).toBeUndefined();
    const saved = answered(begin(flowOf(first), "set", "m1", "openai"), { op: "set", opId: "m1", outcome: "done" });
    expect(saved.saved).toBe(true);
    expect(settled(saved).saved).toBeUndefined();
    expect(settled(failed).failed).toBeUndefined();
    expect(settled(failed).problem).toBeUndefined();
  });

  test("an answer to another operation is dropped, and the next one clears the last line", () => {
    const flow = begin(flowOf(first), "check", "m1", "openrouter");
    expect(answered(flow, { op: "check", opId: "other", outcome: "done", models: MODELS })).toBe(flow);
    expect(answered(flowOf(first), { op: "check", opId: "m1", outcome: "done" })).toEqual(flowOf(first));
    const failed = answered(flow, { op: "check", opId: "m1", outcome: "offline" });
    expect(begin(failed, "check", "m2", "openrouter").problem).toBeUndefined();
  });

  test("a changed key or provider forgets the models, and a new frame keeps what was asked", () => {
    const flow = answered(begin(flowOf(first), "check", "m1", "openrouter"), { op: "check", opId: "m1", outcome: "done", models: MODELS });
    expect(forgetChecked(flow).checked).toBeUndefined();
    const sending = begin(flowOf(first), "set", "m1", "openrouter");
    expect(heard(sending, kept).pending).toEqual(sending.pending);
    expect(heard(sending, kept).held).toBe(kept);
  });

  test("a change names the version read, carries the key only when it is new, carries the fallback switch as the person left it (on by default), and is a frame your Sylo would take", () => {
    const flow = flowOf(kept);
    const fresh = keyChange(flow, { provider: "openrouter", model: "a/two", apiKey: `  ${PASTED}  ` });
    expect(fresh).toEqual({ version: 4, use: "key", provider: "openrouter", model: "a/two", apiKey: PASTED, fallback: true });
    const same = keyChange(flow, { provider: "openrouter", model: "a/two" });
    expect("apiKey" in same).toBe(false);
    for (const change of [fresh, same, syloChange(flow), syloChange(flow, { forget: true })]) {
      expect(modelSetFrameSchema.safeParse({ type: "model_set", opId: "m1", ...change }).success).toBe(true);
    }
    expect(syloChange(flow)).toEqual({ version: 4, use: "sylo", fallback: true });
    expect(syloChange(flow, { forget: true })).toEqual({ version: 4, use: "sylo", fallback: true, forget: true });
    expect(keyChange(flowOf(undefined), { provider: "openrouter", model: "a/two", apiKey: PASTED }).version).toBe(0);
    // the switch off stays off through a change of anything else, and moves when asked
    const off = flowOf({ ...kept, fallback: false });
    expect(keyChange(off, { provider: "openrouter", model: "a/two" }).fallback).toBe(false);
    expect(syloChange(off).fallback).toBe(false);
    expect(syloChange(off, { fallback: true }).fallback).toBe(true);
    expect(keyChange(flowOf(undefined), { provider: "openrouter", model: "a/two" }).fallback).toBe(true);
  });
});

describe("when nothing can be changed", () => {
  const live = { driven: true, takes: true, held: first };
  test("says why in one line, and takes a change otherwise", () => {
    expect(statusWords(live)).toBeUndefined();
    expect(canChange(live)).toBe(true);
    expect(statusWords({ ...live, driven: false })).toBe("Not connected. Your choice shows once you are.");
    expect(statusWords({ ...live, held: undefined })).toBe("Waiting for your Sylo…");
    expect(statusWords({ ...live, held: { type: "model_settings", version: 0, offered: [], unavailable: true } })).toContain("asleep");
    expect(statusWords({ ...live, takes: false })).toBe("Your Sylo can’t take this yet.");
    expect(canChange({ ...live, takes: false })).toBe(false);
  });
});

describe("AI & your data with the person's own key", () => {
  test("says nothing while Sylo's own model answers", () => {
    expect(ownModelNotice(undefined)).toBeUndefined();
    expect(ownModelNotice(first)).toBeUndefined();
    expect(ownModelNotice({ ...kept, use: "sylo" })).toBeUndefined();
  });

  test("says what goes to the provider, what still uses Sylo's services, and what the fallback sends", () => {
    const on = ownModelNotice(kept);
    expect(on?.body).toContain("goes to OpenRouter under your own account and their terms, not Sylo’s zero-retention routing");
    expect(on?.body).toContain("Search, voice typing and memory search still use Sylo’s services.");
    expect(on?.body).toContain("that reply goes to Sylo’s providers");
  });
});
