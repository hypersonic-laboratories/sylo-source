/**
 * Settings › Model: which model answers (client protocol, rules 900 to 909). Sylo's own, or the one an API key the person gives names. Pure, so
 * each step and each sentence is tested without a screen; the store (./model-store.ts) keeps a `Flow` and the link sends what these say to.
 * The connections the page lists, the guided flow and what a failed check says are in ./model-connections.ts.
 *
 *   a provider opened → its models  begin(flow, "check", opId, provider)     the models come back as `checked` (with a key, the ones that key can run)
 *   key pasted → "Continue"         begin(flow, "set", opId, provider)       the choice is set whole, at the version read, and tried with one call
 *   what your Sylo says             answered(flow, event) · heard(flow, frame)
 *
 * WHAT IT WILL NOT DO
 * - Hold the key. It is in the screen's own state until it is sent, and nothing here takes it as an argument but `keyLooksRight`.
 * - Show as set what your Sylo turned down: the choice reads as your Sylo holds it, with one calm line why.
 * - Run two operations at once: a second press while one is on its way is dropped.
 */

import { t } from "@lingui/core/macro";
import {
  apiKeySchema,
  type LocalKind,
  type ModelChoice,
  type ModelCode,
  type ModelProvider,
  type ModelSetFrame,
  type ModelSettingsFrame,
} from "@sylo/protocol/client/model";

export type ModelWay = "sylo" | "key";

/** The providers by name, as the person reads them. */
export const PROVIDER_NAMES: Readonly<Record<ModelProvider, string>> = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Claude",
  google: "Gemini",
  xai: "Grok",
  chatgpt: "ChatGPT",
  // a getter: read when drawn, so a change of language shows
  get local() {
    return t`Local model`;
  },
};

/** The order the logos and the rows read in: Claude, OpenAI, Gemini, Grok, then the one that reaches all of them. */
export const READING_ORDER: readonly ModelProvider[] = ["anthropic", "openai", "google", "xai", "openrouter"];

export const providerName = (provider: ModelProvider): string => PROVIDER_NAMES[provider];

/** The providers this deployment reaches, in reading order; the rest are never shown (rule 901). */
export function offeredProviders(frame: ModelSettingsFrame | undefined): readonly ModelProvider[] {
  const offered = new Set(frame?.offered ?? []);
  return READING_ORDER.filter((provider) => offered.has(provider));
}

/** Whose model answers as your Sylo holds it: version 0, or a frame that can't be read, is Sylo's own. */
export function wayOf(frame: ModelSettingsFrame | undefined): ModelWay {
  return frame?.use === "key" ? "key" : "sylo";
}

/** Whether a key is kept, whoever answers now (rule 901). */
export function keyKept(frame: ModelSettingsFrame | undefined): frame is ModelSettingsFrame & { provider: ModelProvider; tail: string } {
  return frame?.provider !== undefined && frame.tail !== undefined;
}

export const fallbackOf = (frame: ModelSettingsFrame | undefined): boolean => frame?.fallback ?? true;

/** What a pasted key must look like before it is sent anywhere: the protocol's own rule (visible characters, no space, 8 to 512). */
export function keyLooksRight(typed: string): boolean {
  return apiKeySchema.safeParse(typed.trim()).success;
}

/** The model to start on: the recommended one, else the first. */
export function startModel(models: readonly ModelChoice[]): string | undefined {
  return (models.find((model) => model.recommended) ?? models[0])?.id;
}

/** A model as it reads in a list: its name, else its id. */
export const modelTitle = (model: ModelChoice): string => model.name ?? model.id;

export function modelLine(model: ModelChoice): string | undefined {
  if (model.recommended) return t`Recommended`;
  if (model.costly) return t`Costly`;
  return undefined;
}

/** AI & your data while the person's own key answers: what goes where, in plain words (the zero-retention line is only true of Sylo's own model). */
export function ownModelNotice(frame: ModelSettingsFrame | undefined): { readonly title: string; readonly body: string } | undefined {
  if (frame?.use !== "key" || frame.provider === undefined) return undefined;
  // a model on the person's own computer: nothing leaves it for the thinking, and the services around it stay Sylo's
  if (frame.provider === "local") {
    return {
      title: t`Your own model`,
      body: fallbackOf(frame)
        ? t`Thinking happens on your computer or at the private-network address you chose there, with a model you run. Search, voice typing and memory search still use Sylo’s services. When Sylo’s model has to answer instead, that reply goes to Sylo’s providers.`
        : t`Thinking happens on your computer or at the private-network address you chose there, with a model you run. Search, voice typing and memory search still use Sylo’s services.`,
    };
  }
  const who = providerName(frame.provider);
  return {
    title: t`Your own model`,
    body: fallbackOf(frame)
      ? t`What you ask Sylo, and what it needs to answer, goes to ${who} under your own account and their terms, not Sylo’s zero-retention routing. Search, voice typing and memory search still use Sylo’s services. When Sylo’s model has to answer instead, that reply goes to Sylo’s providers.`
      : t`What you ask Sylo, and what it needs to answer, goes to ${who} under your own account and their terms, not Sylo’s zero-retention routing. Search, voice typing and memory search still use Sylo’s services.`,
  };
}

/** Why a key check or a change didn't hold, in one line (rules 904 and 905's codes, and what kept it from being sent). */
export function refusedWords(outcome: string, code: ModelCode | undefined, provider: ModelProvider | undefined): string {
  if (outcome === "offline") return t`Not connected, so nothing changed.`;
  const who = provider === undefined ? t`Your provider` : providerName(provider);
  switch (code) {
    case "unavailable":
      return t`Choosing a model isn’t available here yet.`;
    case "no_keys":
      return t`Sylo is locked. Open the app on your phone to unlock it, then try again.`;
    case "busy":
      return t`Too many changes just now. Try again in a moment.`;
    case "changed":
      return t`Changed on another device. This is how it is now.`;
    case "key_refused":
      return t`${who} didn’t accept that key. Check it and paste it again.`;
    case "no_money":
      return t`${who} says that account is out of credit. Add credit there, then try again.`;
    case "rate_limited":
      return t`${who} is limiting requests right now. Try again in a minute.`;
    case "overloaded":
      return t`${who} is overloaded right now. Try again in a moment.`;
    case "provider_down":
      return t`${who} isn’t answering right now. Try again in a moment.`;
    case "bad_model":
      return t`That model isn’t available on your key. Choose another.`;
    default:
      return t`That didn’t save. Try again.`;
  }
}

/** The operation on its way, and what it was for. */
export interface Pending {
  readonly op: "check" | "set";
  readonly opId: string;
  readonly provider?: ModelProvider;
  /** The change carries a key: the guided sheet asked for it and says how it went, so the page behind it stays quiet. */
  readonly sheet?: true;
  /** Which list a check asked for: the public one (no key sent, none kept) or the one the key (sent or kept) can run. */
  readonly source?: ModelSource;
}

/** Where a list of models came from: `public` is the provider's general catalogue before any key, `live` is what a key can run. */
export type ModelSource = "live" | "public";

/** The choice as this device holds it: what your Sylo sent, the operation on its way, the models a checked key can run, and the last word. */
export interface Flow {
  readonly held?: ModelSettingsFrame;
  readonly pending?: Pending;
  readonly checked?: { readonly provider: ModelProvider; readonly models: readonly ModelChoice[]; readonly source: ModelSource };
  /** Why the last operation didn't hold, until the next one. */
  readonly problem?: string;
  /** Which operation didn't hold and how (the code your Sylo gave, or that it never got there), until the next one: what the guided flow words. */
  readonly failed?: { readonly op: "check" | "set"; readonly outcome: "refused" | "offline"; readonly code?: ModelCode; readonly sheet?: true };
  /** Set once a change was kept, until the screen has shown it. */
  readonly saved?: boolean;
}

export function flowOf(held: ModelSettingsFrame | undefined): Flow {
  return held === undefined ? {} : { held };
}

/** A new frame from your Sylo: kept; what was asked stays on its way. */
export function heard(flow: Flow, frame: ModelSettingsFrame | undefined): Flow {
  return { ...flow, ...(frame === undefined ? {} : { held: frame }) };
}

/** The version a change is made from: what is held (0 before any choice). */
export const versionOf = (flow: Flow): number => flow.held?.version ?? 0;

/** Whether an operation may start now: none is on its way. */
export const canBegin = (flow: Flow): boolean => flow.pending === undefined;

/** An operation starts: its answer is waited for, and the line about the last one goes. */
export function begin(flow: Flow, op: "check" | "set", opId: string, provider: ModelProvider | undefined, withKey = false, source?: ModelSource): Flow {
  const { problem: _problem, failed: _failed, saved: _saved, ...rest } = flow;
  return {
    ...rest,
    pending: {
      op,
      opId,
      ...(provider === undefined ? {} : { provider }),
      ...(withKey ? { sheet: true as const } : {}),
      ...(source === undefined ? {} : { source }),
    },
  };
}

/** What your Sylo answered. An answer to an operation that isn't the one on its way is dropped. */
export function answered(
  flow: Flow,
  event: {
    readonly op: "check" | "set";
    readonly opId: string;
    readonly outcome: "done" | "refused" | "offline";
    readonly code?: ModelCode;
    readonly models?: readonly ModelChoice[];
    readonly source?: ModelSource;
  },
): Flow {
  const pending = flow.pending;
  if (pending === undefined || pending.opId !== event.opId) return flow;
  const { pending: _pending, ...rest } = flow;
  if (event.outcome !== "done") {
    const words = refusedWords(event.outcome, event.code, pending.provider);
    const failed = {
      op: pending.op,
      outcome: event.outcome,
      ...(event.code === undefined ? {} : { code: event.code }),
      ...(pending.sheet === true ? { sheet: true as const } : {}),
    };
    // a model the key can't run comes back with the list it can: kept, for the sheet to offer
    if (event.code === "bad_model" && event.models !== undefined && pending.provider !== undefined) {
      return { ...rest, problem: words, failed, checked: { provider: pending.provider, models: event.models, source: "live" } };
    }
    return { ...rest, problem: words, failed };
  }
  if (pending.op === "check") {
    const models = event.models ?? [];
    return pending.provider === undefined
      ? rest
      : { ...rest, checked: { provider: pending.provider, models, source: event.source ?? pending.source ?? "live" } };
  }
  const { checked: _checked, ...kept } = rest;
  return { ...kept, saved: true };
}

/** The last word is let go: a sheet opened or closed, so what the last operation said is no longer the screen's to show. */
export function settled(flow: Flow): Flow {
  const { problem: _problem, failed: _failed, saved: _saved, ...rest } = flow;
  return rest;
}

/**
 * The sheet is gone before the answer to what it asked. A check is the sheet's alone (the models of a key only its own field held), so it is let go and its
 * answer, when it comes, is dropped as one to an operation that isn't on its way: a sheet opened next never shows "Checking" or a refusal for a key it never
 * had. A change is the page's to show once the sheet is gone, not a sheet's.
 */
export function unsheeted(flow: Flow): Flow {
  if (flow.pending?.op === "check") {
    const { pending: _pending, ...rest } = flow;
    return rest;
  }
  if (flow.pending?.sheet !== true) return flow;
  const { sheet: _sheet, ...pending } = flow.pending;
  return { ...flow, pending };
}

/** The models a check listed are let go: another provider was opened. */
export function forgetChecked(flow: Flow): Flow {
  const { checked: _checked, ...rest } = flow;
  return rest;
}

/** The change that sets a model from a key: the key only when it is new (without it the one kept stays). */
export function keyChange(
  flow: Flow,
  choice: { readonly provider: ModelProvider; readonly model: string; readonly apiKey?: string; readonly forget?: ModelProvider; readonly fallback?: boolean },
): Omit<ModelSetFrame, "type" | "opId"> {
  return {
    version: versionOf(flow),
    use: "key",
    provider: choice.provider,
    model: choice.model,
    ...(choice.apiKey === undefined ? {} : { apiKey: choice.apiKey.trim() }),
    // the switch as the person left it (on until they turn it off); a change of anything else carries it on
    fallback: choice.fallback ?? fallbackOf(flow.held),
    // another provider's key removed in the same change (rule 905)
    ...(choice.forget === undefined ? {} : { forget: choice.forget }),
  };
}

/**
 * The change that sets a model on the person's own computer (rule 1070): no key travels, and the app and the room Sylo asks for go with it. The computer
 * tested the model itself before this is sent (the desktop app's `local_model_test`).
 */
export function localChange(
  flow: Flow,
  choice: { readonly app: LocalKind; readonly model: string; readonly context: number; readonly forget?: ModelProvider; readonly fallback?: boolean },
): Omit<ModelSetFrame, "type" | "opId"> {
  return {
    version: versionOf(flow),
    use: "key",
    provider: "local",
    model: choice.model,
    local: { app: choice.app, context: choice.context },
    fallback: choice.fallback ?? fallbackOf(flow.held),
    ...(choice.forget === undefined ? {} : { forget: choice.forget }),
  };
}

/** The change back to Sylo's model: the keys kept stay reachable unless `forget` (`true` for all, a provider for that one's). */
export function syloChange(
  flow: Flow,
  change: { readonly forget?: true | ModelProvider; readonly fallback?: boolean } = {},
): Omit<ModelSetFrame, "type" | "opId"> {
  return {
    version: versionOf(flow),
    use: "sylo",
    fallback: change.fallback ?? fallbackOf(flow.held),
    ...(change.forget === undefined ? {} : { forget: change.forget }),
  };
}

/** The line the page opens with when nothing can be changed: not connected, waiting, asleep, or an older Sylo. Undefined when it can. */
export function statusWords(state: { readonly driven: boolean; readonly takes: boolean; readonly held: ModelSettingsFrame | undefined }): string | undefined {
  if (!state.driven) return t`Not connected. Your choice shows once you are.`;
  if (state.held === undefined) return t`Waiting for your Sylo…`;
  if (state.held.unavailable === true) return t`Your Sylo is asleep, so this can’t be changed yet. Open the app on your phone.`;
  if (!state.takes) return t`Your Sylo can’t take this yet.`;
  return undefined;
}

/** Whether the choice can be changed: your Sylo sent it, can read it, and takes a change on this connection. */
export const canChange = (state: { readonly driven: boolean; readonly takes: boolean; readonly held: ModelSettingsFrame | undefined }): boolean =>
  statusWords(state) === undefined;
