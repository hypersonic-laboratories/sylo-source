/**
 * The model choice a dev build shows (there is no Sylo to keep one on a device alone): the protocol's own shapes (`model_settings`, and the answers to a
 * list and a change), so the Model page and its sheets run on exactly what your Sylo sends them. Dev routes alone start it; a release build never does
 * (`__DEV__`), and a signed-in session's own choice always wins.
 *
 *   /settings/model?model=<SAMPLE_MODEL_STATES>
 *   /settings/model-add?provider=anthropic&model=default&fill=<SAMPLE_KEYS>&go=1   (go=1 presses Continue on the key, go=2 presses Connect on the models as well)
 *   /settings/model?model=local | local-connected | local-down | local-gone | local-cloud     the Local model (below)
 *   /settings/model-local?model=local&local=<SAMPLE_LOCAL_HOSTS>&at=find|model|test            its sheet, with the Mac's model apps standing in
 *
 * The Local model is the desktop app's: the page shows "On this Mac" only in the desktop window (a browser tab stands in for it with the dev flag set in
 * nav/desktop.web.ts; otherwise the same page is the phone's or the web's "On your computer"). `model=local` offers it with nothing connected,
 * `local-connected` has it answering, `local-down` has the app not running (Sylo stands in), `local-gone` the model gone, `local-cloud` is a Sylo that
 * lives in the cloud and does not offer it. `local=` names what the Mac's apps say (`sampleLocalInvoke`): found, server-off, nothing, no-models, tested-ok,
 * too-slow, short-context, not-running; `at=` opens the sheet on a step with the first ready app and its first model chosen.
 *
 * The sample keeps several connections, as `model_settings.connections` says them, answers a list for every provider, and decides what a
 * key check says by the made-up key it is given: `SAMPLE_KEYS` names one for each ending, so every state can be walked by hand. None of them is a key.
 */
import {
  CHATGPT_CODE_URL,
  LINK_CODE_MS,
  LOCAL_CONTEXT,
  type LocalKind,
  MODEL_STATE_LINES,
  type ModelChoice,
  type ModelCode,
  type ModelProblemKind,
  type ModelProvider,
  type ModelSettingsFrame,
} from "@sylo/protocol/client/model";
import { useLayoutEffect } from "react";

import type { LocalModelInvoke, ProbeApp, TestAnswer } from "@/core/desktop/local-model-commands";
import { useSession } from "@/session/session";
import { IDLE, type LinkFlow } from "./model-chatgpt";
import type { Status } from "./model-connections";
import { providerName, READING_ORDER } from "./model-settings";
import { type ModelDriver, useModel } from "./model-store";

export const SAMPLE_MODEL_STATES = [
  "default",
  "connected",
  "openrouter",
  "trouble",
  "troubles",
  "fellback",
  "busy",
  "gone",
  "fallbackoff",
  "fallbackoff-trouble",
  "unoffered",
  "unoffered-off",
  "locked",
  "unavailable",
  "offline",
  // ChatGPT, signed in to (offered with the sign-in on the `code` route): nothing connected yet; connected; and each way it can be in trouble
  "chatgpt",
  "chatgpt-approves",
  "chatgpt-expires",
  "chatgpt-noplan",
  "chatgpt-connected",
  "chatgpt-signedout",
  "chatgpt-limit",
  "chatgpt-limit-noreset",
  "chatgpt-noteligible",
  // a deployment that offers ChatGPT but takes no OpenAI keys; and one that signs in on the person's own device (`local`), which this app can't run
  "chatgpt-nokeys",
  "chatgpt-local",
  // the Local model (rules 1070 and 1071): offered with nothing connected; answering; its app not running; its model gone; and a Sylo in the cloud, which does not offer it
  "local",
  "local-connected",
  "local-down",
  "local-gone",
  "local-cloud",
] as const;
export type SampleModelState = (typeof SAMPLE_MODEL_STATES)[number];

/** Made-up keys that make the sample answer a given way: none is a key of any account. The word in it is what the sample reads. */
export const SAMPLE_KEYS = {
  ok: "sample-ok-0000000000000000",
  wrong: "sample-wrong-0000000000000000",
  nocredit: "sample-nocredit-0000000000000000",
  busy: "sample-busy-0000000000000000",
  down: "sample-down-0000000000000000",
  gone: "sample-gone-0000000000000000",
  slow: "sample-slow-0000000000000000",
} as const;

/** The code the sample's sign-in shows: made up, in the shape OpenAI's are (four characters, a dash, five), and a code of no account. */
export const SAMPLE_CODE = "B4KQ-7PXM2";
const SAMPLE_ACCOUNT = "j•••@example.com";

/** The sample key a dev link names, in a dev build; nothing else. */
export function sampleFill(name: string | undefined): string | undefined {
  if (!__DEV__ || name === undefined) return undefined;
  return (SAMPLE_KEYS as Record<string, string>)[name];
}

const LISTS: Readonly<Record<ModelProvider, readonly ModelChoice[]>> = {
  // the local model's models come from the Mac's own apps (core/desktop/local-model), never from a list the Sylo sends
  local: [],
  chatgpt: [{ id: "gpt-6.1-sol", name: "GPT-6.1", recommended: true }],
  anthropic: [
    { id: "claude-sonnet-5", name: "Claude Sonnet 5", recommended: true },
    { id: "claude-opus-5", name: "Claude Opus 5", costly: true },
    { id: "claude-haiku-5", name: "Claude Haiku 5" },
    { id: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
    { id: "claude-opus-4-5", name: "Claude Opus 4.5", costly: true },
    { id: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
  ],
  openai: [
    { id: "gpt-6.1", name: "GPT-6.1", recommended: true },
    { id: "gpt-6.1-mini", name: "GPT-6.1 mini" },
    { id: "gpt-6", name: "GPT-6" },
    { id: "gpt-6-pro", name: "GPT-6 Pro", costly: true },
    { id: "gpt-5.5", name: "GPT-5.5" },
    { id: "o5", name: "o5" },
    { id: "gpt-5-mini", name: "GPT-5 mini" },
    { id: "gpt-5-nano", name: "GPT-5 nano" },
  ],
  google: [
    { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash", recommended: true },
    { id: "gemini-3.5-pro", name: "Gemini 3.5 Pro", costly: true },
    { id: "gemini-3-flash-lite", name: "Gemini 3 Flash-Lite" },
    { id: "gemini-3-pro", name: "Gemini 3 Pro" },
    { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro" },
  ],
  xai: [
    { id: "grok-5", name: "Grok 5", recommended: true },
    { id: "grok-5-fast", name: "Grok 5 Fast" },
    { id: "grok-4.2", name: "Grok 4.2" },
    { id: "grok-4-mini", name: "Grok 4 mini" },
  ],
  openrouter: [
    { id: "anthropic/claude-sonnet-5", name: "Claude Sonnet 5", recommended: true },
    { id: "anthropic/claude-haiku-5.5", name: "Anthropic: Claude Haiku 5.5" },
    { id: "deepseek/deepseek-v4-flash-vision-exp", name: "DeepSeek: DeepSeek V4 Flash Vision Exp" },
    { id: "openai/gpt-6.1", name: "OpenAI: GPT-6.1 Terra Pro Extended", costly: true },
    { id: "deepseek/deepseek-v4.1-flash", name: "DeepSeek: DeepSeek V4.1 Flash (preview, rate limited)" },
    { id: "google/gemini-3.5-flash", name: "Gemini 3.5 Flash" },
    { id: "x-ai/grok-5", name: "Grok 5" },
    { id: "meta-llama/llama-5-70b", name: "Llama 5 70B" },
    { id: "deepseek/deepseek-v4", name: "DeepSeek V4" },
    { id: "qwen/qwen-4-max", name: "Qwen 4 Max" },
    { id: "mistralai/mistral-large-3", name: "Mistral Large 3" },
  ],
};

const ANSWER_MS = 350;
const CHECK_MS = 900;
const SLOW_MS = 9_000;
const HOUR = 3_600_000;
const ALL: readonly ModelProvider[] = READING_ORDER;
/** The rows' order: the providers that take a key, in reading order, then the one signed in to. */
const ROW_ORDER: readonly ModelProvider[] = [...READING_ORDER, "chatgpt", "local"];

const isState = (state: string | undefined): state is SampleModelState => (SAMPLE_MODEL_STATES as readonly string[]).includes(state ?? "");

type Conn = { model: string; status: Status; resetAt?: number; app?: LocalKind };
type Sim = {
  fallback: boolean;
  locked?: true;
  unoffered?: ModelProvider;
  using: ModelProvider | "sylo";
  conns: Map<ModelProvider, Conn>;
  version: number;
  gone?: string;
  /** This Sylo offers ChatGPT, signing the person in on the `code` route. */
  chatgpt?: true | "nokeys" | "local";
  /** This Sylo lives on a Mac and offers the Local model. */
  local?: true;
  /** The person's choice is this connection even while Sylo's model answers in its place. */
  keeps?: ModelProvider;
  /** A sign-in here is approved a few seconds after its code is shown. */
  approves?: true;
  /** Or its code runs out two seconds after it is shown; or OpenAI says the person's plan can't be used. */
  linkEnd?: "expires" | "not_eligible";
  cancelled: Set<string>;
};

/** Today at 4:20 pm, the device's own clock: the same words whatever hour a look is taken. */
function fourTwenty(): number {
  const at = new Date();
  at.setHours(16, 20, 0, 0);
  return at.getTime();
}

function seed(state: SampleModelState): Sim {
  const conns = new Map<ModelProvider, Conn>();
  const base = { cancelled: new Set<string>() };
  switch (state) {
    case "chatgpt":
    case "chatgpt-approves":
    case "chatgpt-expires":
    case "chatgpt-noplan":
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      return {
        ...base,
        fallback: true,
        using: "anthropic",
        conns,
        version: 5,
        chatgpt: true,
        ...(state === "chatgpt-approves" ? { approves: true as const } : {}),
        ...(state === "chatgpt-expires" ? { linkEnd: "expires" as const } : {}),
        ...(state === "chatgpt-noplan" ? { linkEnd: "not_eligible" as const } : {}),
      };
    case "chatgpt-nokeys":
    case "chatgpt-local":
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      return { ...base, fallback: true, using: "anthropic", conns, version: 5, chatgpt: state === "chatgpt-nokeys" ? "nokeys" : "local" };
    case "chatgpt-connected":
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      conns.set("chatgpt", { model: "gpt-6.1-sol", status: "ok" });
      return { ...base, fallback: true, using: "chatgpt", conns, version: 6, chatgpt: true };
    case "chatgpt-signedout":
    case "chatgpt-noteligible":
    case "chatgpt-limit":
    case "chatgpt-limit-noreset": {
      // theirs failed and Sylo's model stepped in: the choice stays theirs, and the row says what happened
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      const status: Status = state === "chatgpt-signedout" ? "signed_out" : state === "chatgpt-noteligible" ? "not_eligible" : "plan_limit";
      conns.set("chatgpt", { model: "gpt-6.1-sol", status, ...(state === "chatgpt-limit" ? { resetAt: fourTwenty() } : {}) });
      return { ...base, fallback: true, using: "sylo", keeps: "chatgpt", conns, version: 7, chatgpt: true };
    }
    case "local":
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      return { ...base, fallback: true, using: "sylo", conns, version: 5, local: true };
    case "local-connected":
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      conns.set("local", { model: "qwen3:30b", status: "ok", app: "ollama" });
      return { ...base, fallback: true, using: "local", conns, version: 6, local: true };
    case "local-down":
    case "local-gone":
      // the app stopped (or the model went) and Sylo's model stepped in: the choice stays the local model's, and its row says what happened
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      conns.set("local", { model: "qwen3:30b", status: state === "local-down" ? "disconnected" : "model_gone", app: "ollama" });
      return { ...base, fallback: true, using: "sylo", keeps: "local", conns, version: 7, local: true };
    case "local-cloud":
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      return { ...base, fallback: true, using: "anthropic", conns, version: 5 };
    case "connected":
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      conns.set("openai", { model: "gpt-6.1", status: "ok" });
      return { ...base, fallback: true, using: "anthropic", conns, version: 5 };
    case "openrouter":
      // OpenRouter's own way of naming a model, "Maker: Model" (a name only its list gives; the row reads it back from this device)
      conns.set("openrouter", { model: "deepseek/deepseek-v4-flash-vision-exp", status: "ok" });
      return { ...base, fallback: true, using: "openrouter", conns, version: 5 };
    case "trouble":
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      conns.set("openai", { model: "gpt-6.1", status: "key_expired" });
      return { ...base, fallback: true, using: "anthropic", conns, version: 5 };
    case "troubles":
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      conns.set("openai", { model: "gpt-6.1", status: "key_expired" });
      conns.set("google", { model: "gemini-3.5-flash", status: "model_gone" });
      conns.set("xai", { model: "grok-5", status: "busy" });
      conns.set("openrouter", { model: "anthropic/claude-sonnet-5", status: "billing" });
      return { ...base, fallback: true, using: "anthropic", conns, version: 7 };
    case "fellback":
      conns.set("anthropic", { model: "claude-sonnet-5", status: "billing" });
      return { ...base, fallback: true, using: "sylo", conns, version: 4 };
    case "busy":
      conns.set("openai", { model: "gpt-6.1", status: "busy" });
      return { ...base, fallback: true, using: "sylo", conns, version: 4 };
    case "gone":
      conns.set("google", { model: "gemini-3.5-flash", status: "model_gone" });
      return { ...base, fallback: true, using: "sylo", conns, version: 4 };
    case "fallbackoff":
      // the one account-wide setting, off: every connection's detail shows it off
      conns.set("anthropic", { model: "claude-sonnet-5", status: "ok" });
      conns.set("openai", { model: "gpt-6.1", status: "ok" });
      return { ...base, fallback: false, using: "anthropic", conns, version: 6 };
    case "fallbackoff-trouble":
      // theirs failed and Sylo's model did not step in, because Fallback is off
      conns.set("anthropic", { model: "claude-sonnet-5", status: "billing" });
      conns.set("openai", { model: "gpt-6.1", status: "ok" });
      return { ...base, fallback: false, using: "anthropic", conns, version: 6 };
    case "unoffered":
    case "unoffered-off":
      // the provider the person chose is no longer offered here (rule 927): its row reads disconnected; with Fallback on Sylo answers, with it off the turn fails
      // and the row stays the one that answers
      conns.set("anthropic", { model: "claude-sonnet-5", status: "disconnected" });
      conns.set("openai", { model: "gpt-6.1", status: "ok" });
      return { ...base, fallback: state === "unoffered", unoffered: "anthropic", using: state === "unoffered" ? "sylo" : "anthropic", conns, version: 6 };
    case "locked":
      // the keys are not held (rule 906's `no_keys`): a list asked for with the kept key is turned away until the phone is open
      conns.set("google", { model: "gemini-3.5-flash", status: "model_gone" });
      return { ...base, fallback: true, locked: true, using: "sylo", conns, version: 4 };
    default:
      return { ...base, fallback: true, using: "sylo", conns, version: 0 };
  }
}

const KIND_OF: Readonly<Record<Exclude<Status, "ok">, ModelProblemKind>> = {
  key_expired: "refused",
  signed_out: "signed_out",
  not_eligible: "not_eligible",
  plan_limit: "plan_limit",
  billing: "no_money",
  busy: "rate_limited",
  disconnected: "down",
  model_gone: "bad_model",
};

/** What the sample's connections look like as the protocol says them: the choice frame, and a row for Sylo and for each connection. */
function publish(sim: Sim, now: number): void {
  const store = useModel.getState();
  const named = sim.using !== "sylo" && sim.conns.has(sim.using) ? sim.using : (sim.keeps ?? [...sim.conns.keys()][0]);
  const rows = [
    { provider: "sylo" as const, name: "Sylo", model: "Default", state: "ok" as const, line: MODEL_STATE_LINES.ok, answering: sim.using === "sylo" },
    ...ROW_ORDER.filter((provider) => sim.conns.has(provider)).map((provider) => {
      const one = sim.conns.get(provider) as Conn;
      // a provider signed in to has no key to end in: its row names the account and the plan instead
      const signedIn = provider === "chatgpt";
      const local = provider === "local";
      return {
        provider,
        name: providerName(provider),
        model: one.model,
        // the local model has no key to end in; its row names the app it runs in
        ...(local ? { app: one.app ?? ("ollama" as const) } : signedIn ? { account: SAMPLE_ACCOUNT, plan: "Plus" } : { tail: "a1b2" }),
        state: one.status,
        line: MODEL_STATE_LINES[one.status],
        lastOk: now - 2 * HOUR,
        answering: sim.using === provider,
        ...(one.resetAt === undefined ? {} : { resetAt: one.resetAt }),
      };
    }),
  ];
  const base = {
    type: "model_settings" as const,
    version: sim.version,
    fallback: sim.fallback,
    offered: [
      ...ALL.filter((provider) => sim.chatgpt !== "nokeys" || provider !== "openai"),
      ...(sim.chatgpt ? (["chatgpt"] as const) : []),
      ...(sim.local ? (["local"] as const) : []),
    ].filter((provider) => provider !== sim.unoffered),
    connections: rows,
    ...(sim.chatgpt ? { linkRoute: sim.chatgpt === "local" ? ("local" as const) : ("code" as const) } : {}),
  };
  const at = sim.version === 0 ? {} : { at: now - 26 * HOUR };
  let frame: ModelSettingsFrame;
  if (named === undefined) {
    frame = { ...base, ...at, use: "sylo" };
  } else {
    const one = sim.conns.get(named);
    const kind = one !== undefined && one.status !== "ok" ? KIND_OF[one.status] : undefined;
    const problem =
      kind === undefined ? {} : { problem: { kind, at: now - HOUR, fellBack: sim.fallback, ...(one?.resetAt === undefined ? {} : { resetAt: one.resetAt }) } };
    frame = {
      ...base,
      ...at,
      use: sim.using === named || sim.unoffered === named || sim.keeps === named ? "key" : "sylo",
      provider: named,
      ...(named === "chatgpt" || named === "local" ? {} : { tail: "a1b2" }),
      ...(named === "local" ? { local: { app: one?.app ?? ("ollama" as const), context: LOCAL_CONTEXT } } : {}),
      model: one?.model ?? "",
      ...problem,
    };
  }
  store.heardSettings(frame);
}

/** The made-up key's ending: what a one-token call on this key would say. */
function ending(key: string | undefined): { code?: ModelCode; wait: number } {
  const k = key ?? "";
  if (k.includes("wrong")) {
    return { code: "key_refused", wait: CHECK_MS };
  }
  if (k.includes("nocredit")) {
    return { code: "no_money", wait: CHECK_MS };
  }
  if (k.includes("busy")) {
    return { code: "rate_limited", wait: CHECK_MS };
  }
  if (k.includes("down")) {
    return { code: "provider_down", wait: CHECK_MS };
  }
  if (k.includes("gone")) {
    return { code: "bad_model", wait: CHECK_MS };
  }
  if (k.includes("slow")) {
    return { wait: SLOW_MS };
  }
  return { wait: CHECK_MS };
}

function sampleDriver(sim: Sim): ModelDriver {
  const store = useModel.getState;
  return {
    // the ChatGPT sign-in: a code after a moment and then it waits; where the sample approves, it is approved a few seconds on and the connection appears
    link: {
      start: (opId) => {
        setTimeout(() => {
          if (sim.cancelled.has(opId)) return;
          if (sim.linkEnd === "not_eligible") {
            store().heardLink({ opId, outcome: "progress", link: { type: "model_link", opId, provider: "chatgpt", step: "failed", reason: "not_eligible" } });
            return;
          }
          const expiresAt = Date.now() + (sim.linkEnd === "expires" ? 2_000 : LINK_CODE_MS);
          store().heardLink({
            opId,
            outcome: "progress",
            link: { type: "model_link", opId, provider: "chatgpt", step: "code", code: SAMPLE_CODE, url: CHATGPT_CODE_URL, expiresAt },
          });
          if (sim.approves !== true) return;
          setTimeout(() => {
            if (sim.cancelled.has(opId)) return;
            sim.conns.set("chatgpt", { model: "gpt-6.1-sol", status: "ok" });
            sim.using = "chatgpt";
            sim.keeps = undefined;
            sim.version += 1;
            publish(sim, Date.now());
            store().heardLink({ opId, outcome: "progress", link: { type: "model_link", opId, provider: "chatgpt", step: "done" } });
          }, 3_000);
        }, ANSWER_MS);
      },
      cancel: (opId) => {
        sim.cancelled.add(opId);
      },
      give: () => {},
    },
    check: (provider, apiKey, opId) => {
      setTimeout(() => {
        // a list with the kept key while the keys are not held (rule 904): turned away, and the person is asked to open their phone
        if (sim.locked && apiKey === undefined && sim.conns.has(provider)) {
          store().heardAnswer({ op: "check", opId, outcome: "refused", code: "no_keys" });
          return;
        }
        // a list asked for with a typed key is the check of that key (the provider's own list, called with it): one it turns down, or whose account is out of
        // credit, is not taken; a provider that can't say (busy, down) gets the general list, marked as such
        const said = apiKey === undefined ? undefined : ending(apiKey).code;
        if (said === "key_refused" || said === "no_money") {
          store().heardAnswer({ op: "check", opId, outcome: "refused", code: said });
          return;
        }
        // with a key, the list is what that key can run: a model the key turned down is not in it
        const models = LISTS[provider].filter((m) => apiKey === undefined || m.id !== sim.gone);
        if (said === "rate_limited" || said === "provider_down") {
          store().heardAnswer({ op: "check", opId, outcome: "done", models, source: "public" });
          return;
        }
        // no key sent and none kept: the general list; the rest is what a key can run
        const source = apiKey === undefined && !sim.conns.has(provider) ? "public" : "live";
        store().heardAnswer({ op: "check", opId, outcome: "done", models, source });
      }, ANSWER_MS);
    },
    set: (change, opId) => {
      const answer = (outcome: "done" | "refused", code?: ModelCode, models?: readonly ModelChoice[]) =>
        store().heardAnswer({ op: "set", opId, outcome, ...(code === undefined ? {} : { code }), ...(models === undefined ? {} : { models }) });
      sim.fallback = change.fallback ?? sim.fallback;
      const forgetThem = () => {
        if (change.forget === true) {
          sim.conns.clear();
        } else if (change.forget !== undefined) {
          sim.conns.delete(change.forget);
        }
      };
      if (change.use === "sylo") {
        setTimeout(() => {
          forgetThem();
          sim.using = "sylo";
          sim.version += 1;
          publish(sim, Date.now());
          answer("done");
        }, ANSWER_MS);
        return;
      }
      const provider = change.provider;
      const model = change.model;
      if (provider === undefined || model === undefined) return;
      // the local model: no key at all; the Mac tested it before this was sent
      if (provider === "local") {
        setTimeout(() => {
          forgetThem();
          sim.conns.set("local", { model, status: "ok", app: change.local?.app ?? "ollama" });
          sim.using = "local";
          sim.keeps = undefined;
          sim.local = true;
          sim.version += 1;
          publish(sim, Date.now());
          answer("done");
        }, ANSWER_MS);
        return;
      }
      // no key travels: the one kept for that provider answers
      if (change.apiKey === undefined) {
        setTimeout(() => {
          const one = sim.conns.get(provider);
          if (one === undefined) return answer("refused", "no_keys");
          forgetThem();
          sim.conns.set(provider, { model, status: "ok" });
          sim.using = provider;
          sim.version += 1;
          publish(sim, Date.now());
          answer("done");
        }, ANSWER_MS);
        return;
      }
      const said = ending(change.apiKey);
      setTimeout(() => {
        if (said.code !== undefined) {
          if (said.code === "bad_model") {
            // the model this key can't run comes back with the list it can
            sim.gone = model;
            return answer(
              "refused",
              said.code,
              LISTS[provider].filter((m) => m.id !== model),
            );
          }
          return answer("refused", said.code);
        }
        sim.gone = undefined;
        sim.conns.set(provider, { model, status: "ok" });
        sim.using = provider;
        sim.version += 1;
        publish(sim, Date.now());
        answer("done");
      }, said.wait);
    },
  };
}

let started: SampleModelState | undefined;

/** Lays the sample out at `state`: the driver, the connections, and what is chosen. */
export function startSampleModel(state: SampleModelState): void {
  started = state;
  const store = useModel.getState();
  const sim = seed(state);
  store.drive(state === "offline" ? null : sampleDriver(sim), true, true);
  if (state === "offline") return;
  if (state === "unavailable") {
    store.heardSettings({ type: "model_settings", version: 0, offered: [], unavailable: true });
    return;
  }
  publish(sim, Date.now());
}

/** Starts the sample laid out at `state` before the first paint, in a dev build with no session's chat; once, so a sheet over the page leaves it as it is. */
export function useSampleModelRoute(state: string | undefined, fallback?: SampleModelState): void {
  const chat = useSession((s) => s.chat);
  useLayoutEffect(() => {
    if (!__DEV__ || chat) return;
    const want = isState(state) ? state : fallback;
    if (want === undefined || (started === want && useModel.getState().driver !== null)) return;
    startSampleModel(want);
  }, [chat, state, fallback]);
}

/** Dev: lays this device's ChatGPT sign-in out at a step, so a look at the sheet gets each of them (`/settings/model-add?provider=chatgpt&at=code`). */
export function seedSampleLink(at: string): void {
  if (!__DEV__) return;
  const opId = "sample-link";
  const flows: Readonly<Record<string, LinkFlow>> = {
    starting: { phase: "starting", opId },
    code: { phase: "code", opId, code: SAMPLE_CODE, expiresAt: Date.now() + 12 * 60_000 },
    expired: { phase: "code", opId, code: SAMPLE_CODE, expiresAt: Date.now() - 1_000 },
    noteligible: { phase: "failed", opId, reason: "not_eligible" },
    denied: { phase: "failed", opId, reason: "denied" },
    noplanuse: { phase: "failed", opId, reason: "no_plan_use" },
    done: { phase: "done", opId },
  };
  useModel.setState({ link: flows[at] ?? IDLE });
}

// ---- the Mac's model apps, standing in (the desktop window's `local_model_*` commands) ----

/** What the sample Mac's model apps say, by `?local=`: what Find sees, and how the test call ends. */
export const SAMPLE_LOCAL_HOSTS = ["found", "server-off", "nothing", "no-models", "tested-ok", "too-slow", "short-context", "not-running"] as const;
export type SampleLocalHost = (typeof SAMPLE_LOCAL_HOSTS)[number];

const gb = (n: number) => Math.round(n * 1e9);
const NO_HIDDEN = { noTools: 0, embedding: 0, tooBig: 0 } as const;
const OLLAMA: ProbeApp = {
  app: "ollama",
  state: "ready",
  version: "0.12.9",
  hidden: { noTools: 2, embedding: 1, tooBig: 1 },
  models: [
    { id: "qwen3:30b", name: "Qwen3 30B", sizeBytes: gb(18.6), maxContext: 262_144, loaded: true },
    { id: "gemma3:12b", name: "Gemma 3 12B", sizeBytes: gb(8.1), maxContext: 131_072, loaded: false },
    { id: "qwen3:8b", name: "Qwen3 8B", sizeBytes: gb(5.2), maxContext: 40_960, loaded: false },
  ],
};
const LMSTUDIO_OFF: ProbeApp = { app: "lmstudio", state: "server_off", models: [], hidden: NO_HIDDEN };

function sampleProbe(host: SampleLocalHost): unknown {
  const apps: ProbeApp[] =
    host === "server-off"
      ? [LMSTUDIO_OFF, { app: "ollama", state: "not_installed", models: [], hidden: NO_HIDDEN }]
      : host === "nothing"
        ? [
            { app: "ollama", state: "not_installed", models: [], hidden: NO_HIDDEN },
            { app: "lmstudio", state: "not_installed", models: [], hidden: NO_HIDDEN },
          ]
        : host === "no-models"
          ? [
              { app: "ollama", state: "no_models", models: [], hidden: { noTools: 3, embedding: 0, tooBig: 2 } },
              { app: "lmstudio", state: "not_installed", models: [], hidden: NO_HIDDEN },
            ]
          : [OLLAMA, LMSTUDIO_OFF];
  return { ok: true, memoryBytes: gb(38.7), apps };
}

/** An app that speaks the OpenAI format and lists its models by name only. */
const OPENAI_APP: ProbeApp = {
  app: "openai",
  state: "ready",
  hidden: NO_HIDDEN,
  models: [
    { id: "llama-3.3-70b-instruct", name: "llama-3.3-70b-instruct", sizeBytes: 0, maxContext: 131_072, loaded: false },
    { id: "qwen2.5-coder-32b", name: "qwen2.5-coder-32b", sizeBytes: 0, maxContext: 32_768, loaded: false },
    { id: "mistral-small-24b", name: "mistral-small-24b", sizeBytes: 0, maxContext: null, loaded: false },
  ],
};
const OWN_NETWORK = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/i;

/**
 * What this computer says of a typed address, in the sample: the desktop app's own refusals by their codes (a name, https, a public address, no port on this
 * computer), nothing answering at an address that ends in 99, an answer that is no model app's for a key with "wrong" in it, and otherwise an app with three models.
 */
function sampleAddress(address: string, key: string): unknown {
  const bare = address.trim().replace(/^http:\/\//i, "");
  const host = bare.split(/[/:]/)[0] ?? "";
  const refused = (code: string) => ({ ok: false, code });
  if (/^https:/i.test(address.trim())) return refused("https");
  if (/[a-z]/i.test(host) && host.toLowerCase() !== "localhost") return refused("name");
  if (!OWN_NETWORK.test(host)) return refused("public");
  if (/^(localhost|127\.)/i.test(host) && !/:\d+/.test(bare)) return refused("port_needed");
  if (/\.99(:|\/|$)|:9(\/|$)/.test(bare)) return refused("not_running");
  if (/wrong/i.test(key)) return refused("not_model_app");
  return { ok: true, memoryBytes: 0, apps: [OPENAI_APP] };
}

const SAMPLE_TESTS: Readonly<Record<string, TestAnswer>> = {
  "too-slow": { ok: true, verdict: "too_slow", firstWordsMs: 41_000, tokensPerSecond: 4, usedTool: true, context: LOCAL_CONTEXT, betterPick: "gemma3:12b" },
  "short-context": { ok: true, verdict: "context_short", firstWordsMs: 2_100, tokensPerSecond: 40, usedTool: true, context: 8_192 },
  "not-running": { ok: true, verdict: "not_running" },
};
const PASSED: TestAnswer = { ok: true, verdict: "passed", firstWordsMs: 2_400, tokensPerSecond: 60, usedTool: true, context: LOCAL_CONTEXT };

/**
 * The Mac's `local_model_*` commands for a page that has none (the sample build): what `?local=` says. A test takes a moment, so its running state shows.
 * Nothing here reaches a real app.
 */
export function sampleLocalInvoke(name: string | undefined): LocalModelInvoke | undefined {
  if (!__DEV__) {
    return undefined;
  }
  const host: SampleLocalHost = (SAMPLE_LOCAL_HOSTS as readonly string[]).includes(name ?? "") ? (name as SampleLocalHost) : "found";
  const later = <T>(value: T, ms: number) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
  return (command, args) => {
    switch (command) {
      case "local_model_probe":
        return later(sampleProbe(host), 300);
      case "local_model_probe_address":
        return later(sampleAddress(String(args.address ?? ""), String(args.key ?? "")), 700);
      case "local_model_test":
        return later(SAMPLE_TESTS[host] ?? PASSED, 1_400);
      case "local_model_use":
        return later({ ok: true }, 200);
      default:
        return later({ ok: true }, 100);
    }
  };
}
