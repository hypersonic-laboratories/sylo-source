// The person's own model on the client protocol (rules 900 to 909, minor 98): everything your Sylo thinks through runs on one main model, which
// is Sylo's own or the one an API key the person gave names. A full device checks a key and sets the choice; your Sylo keeps it sealed to `core`
// and tells every connection the choice, never the key. This file is what the codec, the server and the apps share: the spellings, the limits,
// the frames' schemas and types.
//
// The key is secret. It travels only in `model_key_check` and `model_set`, from a device to the person's own object, and never comes back: not
// in a frame, a log line, an error report or a diagnostic. Only the provider and the key's last four characters are ever shown.
import * as z from "zod";

/** The minor that added the person's own model (rules 900 to 909). */
export const MODEL_MINOR = 98;
/** The minor that added xAI, the kinds `overloaded` and `bad_model`, the key-less list and the fallback that is on for a new connection (rules 922 to 926). */
export const MODEL_PROVIDERS_MINOR = 104;

/** The minor that added ChatGPT, a provider the person signs in to instead of giving a key, its sign-in frames and the kinds `signed_out`, `not_eligible` and `plan_limit` (rules 940 to 945). */
export const MODEL_LINK_MINOR = 110;

/**
 * The minor that added the person's own model on the computer their Sylo lives on, a provider that takes neither a key nor a sign-in (rules 1070 to 1073).
 * The number is the next free one at the time of writing; it is renumbered to main's top plus one when it merges.
 */
export const MODEL_LOCAL_MINOR = 241;

/**
 * The minor that let the person's own model be any app that speaks the OpenAI format, at an address typed on the computer their Sylo lives on, as well as
 * Ollama and LM Studio (`openai` among the `app`s of a local choice, rules 1070 and 1071 as amended). The address and the key stay on that computer: no frame has them.
 */
export const MODEL_OPENAI_MINOR = 253;

/**
 * The providers of the person's own model (rules 900, 940 and 1070), a fixed list: no address is ever taken from a device. All but `chatgpt` and `local`
 * take an API key; `chatgpt` is the person's own ChatGPT plan, which they sign in to (`linkProviders`); `local` is a model running on the computer their
 * Sylo lives on (`localApps`), reached by the Sylo on that computer and by nothing else.
 */
export const modelProviders = ["openrouter", "openai", "anthropic", "google", "xai", "chatgpt", "local"] as const;
/** The providers a connection below `MODEL_LOCAL_MINOR` knows (rule 1070): every one but `local`. */
export const modelProvidersBeforeLocal = ["openrouter", "openai", "anthropic", "google", "xai", "chatgpt"] as const;
/** The providers a connection below `MODEL_PROVIDERS_MINOR` knows (rule 922). */
export const modelProvidersBefore104 = ["openrouter", "openai", "anthropic", "google"] as const;
/** The providers a connection below `MODEL_LINK_MINOR` knows (rule 940): every one that takes a key. */
export const modelProvidersBefore110 = ["openrouter", "openai", "anthropic", "google", "xai"] as const;
export type ModelProvider = (typeof modelProviders)[number];
/** The providers a person gives an API key to (rule 900). */
export const keyProviders = modelProvidersBefore110;
/** The providers a person signs in to instead of giving a key (rule 940): their own plan there pays for what Sylo asks. */
export const linkProviders = ["chatgpt"] as const;
export type LinkProvider = (typeof linkProviders)[number];

/** Whether a provider is signed in to rather than keyed (rule 940). */
export function isLinkProvider(provider: string): provider is LinkProvider {
  return (linkProviders as readonly string[]).includes(provider);
}

/** The apps the desktop app finds by name on its own computer (rule 1070), at the ports they keep. */
export const localApps = ["ollama", "lmstudio"] as const;
export type LocalApp = (typeof localApps)[number];
/**
 * The kinds of app a local choice may name (rules 1070 and 1071): the two above, and from `MODEL_OPENAI_MINOR` `openai`, any app that speaks the OpenAI format at an
 * address the person typed on that computer (llama.cpp, vLLM, Jan, LocalAI). The wire member is `app`. The address and the key are never in a frame.
 */
export const localKinds = [...localApps, "openai"] as const;
export type LocalKind = (typeof localKinds)[number];
/** The name a person hears for an app (rule 1071). `openai` is any other app, which Sylo does not know by name. */
export const LOCAL_APP_NAMES: Readonly<Record<LocalKind, string>> = Object.freeze({ ollama: "Ollama", lmstudio: "LM Studio", openai: "Another app" });
/** The room for a long chat a local model is asked for (rule 1071): Sylo's prompt and tools alone take about 8,000, so a 4,000 default would cut a turn short. */
export const LOCAL_CONTEXT = 32_768;
/** The least and the most room a local connection may keep (rule 1070). */
export const MIN_LOCAL_CONTEXT = 8_192;
export const MAX_LOCAL_CONTEXT = 1_048_576;

/** Whether a provider is a model on the person's own computer rather than a service (rule 1070): it takes no key and no sign-in. */
export function isLocalProvider(provider: string): provider is "local" {
  return provider === "local";
}

/** Whether a provider takes no key: ChatGPT is signed in to, a local model is run. Its connection has no key tail and no stored key (rules 942 and 1070). */
export function takesNoKey(provider: string): boolean {
  return isLinkProvider(provider) || isLocalProvider(provider);
}

/**
 * A local connection's own choice (rule 1070): the app it runs in and the room for a long chat Sylo asks it for. The model is the connection's `model`.
 * Never an address: the computer holds the port.
 */
export const localChoiceSchema = z.strictObject({
  app: z.enum(localKinds),
  context: z.int().min(MIN_LOCAL_CONTEXT).max(MAX_LOCAL_CONTEXT),
});
export type LocalChoice = z.infer<typeof localChoiceSchema>;

/**
 * How a deployment signs a person in to ChatGPT (rule 940): `local`, OpenAI's Sign in with ChatGPT, run by the person's own device on its loopback address
 * and handed to their Sylo with `model_link_give`; or `code`, a device code their Sylo asks OpenAI for and waits on, which the person enters on OpenAI's page.
 */
export const linkRoutes = ["local", "code"] as const;
export type LinkRoute = (typeof linkRoutes)[number];

/** The page a device code is entered on (rule 941): a constant, never an address from a frame's sender. */
export const CHATGPT_CODE_URL = "https://auth.openai.com/codex/device";
/** Where a person sees and manages their ChatGPT plan's usage (rule 944). */
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";
/** What a person reads when their ChatGPT plan can't be used here (rule 944). */
export const CHATGPT_NOT_ELIGIBLE_TEXT = "Your ChatGPT plan doesn’t include this. It needs Plus, Pro or a work plan.";

/** Whose model answers (rule 900): Sylo's own, or the person's, through their key. */
export const modelUses = ["sylo", "key"] as const;
export type ModelUse = (typeof modelUses)[number];

/**
 * Why a model did not answer (rules 903, 923 and 944): the key was refused, the account is out of money or at its cap, it is rate limited, the provider says
 * it is overloaded, the provider cannot be reached, or the model is not available to the key. `overloaded` and `bad_model` came with minor 104. With minor 110,
 * for a provider signed in to: ChatGPT signed Sylo out, the person's plan doesn't include this use, or the plan's limit is used up for now.
 */
export const modelProblemKinds = [
  "refused",
  "no_money",
  "rate_limited",
  "overloaded",
  "down",
  "bad_model",
  "signed_out",
  "not_eligible",
  "plan_limit",
] as const;
export type ModelProblemKind = (typeof modelProblemKinds)[number];

/** What a person hears for a kind (rules 923 and 925): the words in a chat line's brackets and on the Model screen. */
export const MODEL_PROBLEM_WORDS: Readonly<Record<ModelProblemKind, string>> = Object.freeze({
  refused: "wrong key",
  no_money: "out of credits",
  rate_limited: "rate limited",
  overloaded: "overloaded",
  down: "unreachable",
  bad_model: "model not available",
  signed_out: "signed out",
  not_eligible: "plan doesn’t include this",
  plan_limit: "plan limit reached",
});

/**
 * A failed reply's `rawStopReason` when the model's trouble has a kind (rule 926): this prefix, then the kind. Content-free, so it can ride on the reply
 * to the turn that ends on it without a provider's words.
 */
export const MODEL_PROBLEM_PREFIX = "problem:";

/** Which of the account's limits refused a paid call before it left: the week's Sparks, or the day's ceiling. */
export const spendLimitKinds = ["week", "day"] as const;
export type SpendLimitKind = (typeof spendLimitKinds)[number];

/** A failed reply's `rawStopReason` when the account's limit refused the call: this prefix, then the limit. Content-free, as the problem's. */
export const SPEND_LIMIT_PREFIX = "limit:";

/** The limit a failed reply's `rawStopReason` names, or undefined for any other. */
export function spendLimitFrom(rawStopReason: string | undefined): SpendLimitKind | undefined {
  if (rawStopReason === undefined || !rawStopReason.startsWith(SPEND_LIMIT_PREFIX)) {
    return undefined;
  }
  const kind = rawStopReason.slice(SPEND_LIMIT_PREFIX.length);
  return spendLimitKinds.find((candidate) => candidate === kind);
}

/** The kind a failed reply's `rawStopReason` names, or undefined for any other. */
export function modelProblemFrom(rawStopReason: string | undefined): ModelProblemKind | undefined {
  if (rawStopReason === undefined || !rawStopReason.startsWith(MODEL_PROBLEM_PREFIX)) {
    return undefined;
  }
  const kind = rawStopReason.slice(MODEL_PROBLEM_PREFIX.length);
  return modelProblemKinds.find((candidate) => candidate === kind);
}

/**
 * How one connection stands, in words a screen can show as they are (rule 927): `ok`, or what the last call or check on it came to. The six kinds of rule 923
 * read to five states, since a rate limit and an overload both mean "busy, try again", and no credit and a billing problem are one thing to fix.
 */
export const modelStates = ["ok", "key_expired", "billing", "busy", "model_gone", "disconnected", "signed_out", "not_eligible", "plan_limit"] as const;
export type ModelState = (typeof modelStates)[number];

/** The short line a screen shows for each state (rule 927): never a code, never a provider's words. */
export const MODEL_STATE_LINES: Readonly<Record<ModelState, string>> = Object.freeze({
  ok: "Connected",
  key_expired: "Key expired",
  billing: "There's a billing issue",
  busy: "Busy right now",
  model_gone: "That model is gone",
  disconnected: "Got disconnected",
  signed_out: "Signed out",
  not_eligible: "Plan doesn’t include this",
  plan_limit: "Plan limit reached",
});

const STATE_OF_KIND: Readonly<Record<ModelProblemKind, ModelState>> = Object.freeze({
  refused: "key_expired",
  no_money: "billing",
  rate_limited: "busy",
  overloaded: "busy",
  down: "disconnected",
  bad_model: "model_gone",
  signed_out: "signed_out",
  not_eligible: "not_eligible",
  plan_limit: "plan_limit",
});

/** The state a kind of trouble reads as (rule 927). */
export function modelStateOf(kind: ModelProblemKind): ModelState {
  return STATE_OF_KIND[kind];
}

/** Why a `model_key_check` or `model_set` wasn't carried out, in the order the server checks (rules 904 and 905). A later minor may add to them. */
export const modelCodes = [
  "unavailable",
  "no_keys",
  "busy",
  "changed",
  "key_refused",
  "no_money",
  "rate_limited",
  "provider_down",
  "bad_model",
  "refused",
  "overloaded",
  "not_linked",
  "signed_out",
  "not_eligible",
  "plan_limit",
] as const;
export type ModelCode = (typeof modelCodes)[number];

export const modelOutcomes = ["done", "refused"] as const;

/** Where a list of models came from (rule 904). */
export const modelSources = ["live", "public"] as const;
export type ModelSource = (typeof modelSources)[number];

/** The frames of the person's own model (rule 900), by who sends them. */
export const MODEL_CLIENT_TYPES = ["model_key_check", "model_set"] as const;
export const MODEL_SERVER_TYPES = ["model_settings", "model_result"] as const;

/** The most models one answer lists (rule 904), and the longest id and name. */
export const MAX_MODELS = 60;
export const MAX_MODEL_ID = 200;
export const MAX_MODEL_NAME = 80;
/** A key's length (rule 902): visible ASCII with no space, as every provider's keys are. */
export const MIN_API_KEY = 8;
export const MAX_API_KEY = 512;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MODEL_ID = /^[\w.:/-]+$/;
const API_KEY = /^[\x21-\x7e]+$/;
const TAIL = /^[\x21-\x7e]{4}$/;
const CONTROL = /\p{Cc}/u;
const PLAN = /^[\w .+-]+$/;
/** The longest account and plan a connection's row shows (rule 942). */
export const MAX_ACCOUNT = 80;
export const MAX_PLAN = 40;

const id = z.string().max(64).regex(ID);
const time = z.int().min(0);
const modelId = z.string().min(1).max(MAX_MODEL_ID).regex(MODEL_ID);

/** The key as a device pastes it (rule 902). Never echoed. */
export const apiKeySchema = z.string().min(MIN_API_KEY).max(MAX_API_KEY).regex(API_KEY);

/** One model a key can run (rule 904): its id, a name to show, and whether it is the one to start with or the slow, dear kind a warning goes with. */
export const modelChoiceSchema = z.strictObject({
  id: modelId,
  name: z
    .string()
    .min(1)
    .max(MAX_MODEL_NAME * 2)
    .refine((name) => name.isWellFormed() && !CONTROL.test(name) && [...name].length <= MAX_MODEL_NAME)
    .exactOptional(),
  recommended: z.literal(true).exactOptional(),
  costly: z.literal(true).exactOptional(),
});
export type ModelChoice = z.infer<typeof modelChoiceSchema>;

/**
 * A device checks a key (rule 904): the server lists what it can run and makes a one-token call, and keeps nothing. Answered by `model_result`. For a provider
 * signed in to it takes no key and lists what the person's plan runs (rule 942).
 */
export const modelKeyCheckFrameSchema = z
  .strictObject({
    type: z.literal("model_key_check"),
    opId: id,
    provider: z.enum(modelProviders),
    /** Absent, the stored key of that provider lists again (rule 904): the key itself never comes back to a device. */
    apiKey: apiKeySchema.exactOptional(),
  })
  .refine((frame) => !takesNoKey(frame.provider) || frame.apiKey === undefined, { message: "no key for a provider that takes none" })
  .refine((frame) => !isLocalProvider(frame.provider), { message: "a local model is checked by the computer it runs on, not by a frame" });

/**
 * A device sets the choice whole (rule 905), naming the version it read. `key` needs the provider and the model; the key itself only when it is new or
 * changed (without it the stored key of that provider stays), and it is checked again with a one-token call on that model before it is kept. `sylo` takes
 * none of them, keeps a stored key unless `forget` removes it, and still keeps `fallback`.
 */
export const modelSetFrameSchema = z
  .strictObject({
    type: z.literal("model_set"),
    opId: id,
    version: z.int().min(0),
    use: z.enum(modelUses),
    provider: z.enum(modelProviders).exactOptional(),
    model: modelId.exactOptional(),
    apiKey: apiKeySchema.exactOptional(),
    /** For `local` (rule 1070), exactly: the app and the room the computer tested. The model is `model`. */
    local: localChoiceSchema.exactOptional(),
    /** The person's Fallback setting (rule 924): whether Sylo's model answers a turn when theirs does not. Absent, the setting stays as it is (on for a first connection). */
    fallback: z.boolean().exactOptional(),
    /** `true` removes every stored key (with `sylo`); a provider removes that connection's key alone, with `sylo` or with `key` for another provider (rule 905). */
    forget: z.union([z.literal(true), z.enum(modelProviders)]).exactOptional(),
  })
  .refine((frame) => (frame.use === "key") === (frame.provider !== undefined && frame.model !== undefined), {
    message: "a provider and a model exactly with key",
  })
  .refine((frame) => frame.use === "key" || (frame.apiKey === undefined && frame.provider === undefined), { message: "no key with sylo" })
  .refine((frame) => frame.forget === undefined || frame.use === "sylo" || (frame.forget !== true && frame.forget !== frame.provider), {
    message: "forget all only with sylo, one connection with sylo or another provider",
  })
  .refine((frame) => frame.provider === undefined || !takesNoKey(frame.provider) || frame.apiKey === undefined, {
    message: "no key for a provider that takes none",
  })
  .refine((frame) => (frame.provider === "local") === (frame.local !== undefined), { message: "local exactly with the local provider" });

/** The most one reply of a model may be asked to write, as kept for a connection (rule 907): a provider's own figure, far under this. */
export const MAX_OUTPUT_TOKENS = 10_000_000;

/**
 * One saved connection (rule 928): a provider, the model chosen at it, the key that opens it and, when the provider's list said, the most that model writes in
 * one reply (rule 907), which a call is held to. Kept in the sealed record alone; no frame carries it.
 */
export const savedConnectionSchema = z
  .strictObject({
    provider: z.enum(modelProviders),
    model: modelId,
    /** Absent exactly for a provider signed in to (rule 942), whose sign-in is kept in a sealed record of its own. */
    apiKey: apiKeySchema.exactOptional(),
    maxOutput: z.int().min(1).max(MAX_OUTPUT_TOKENS).exactOptional(),
    /** Exactly for `local` (rule 1070): the app and the room. No address: the computer the Sylo lives on holds the port. */
    local: localChoiceSchema.exactOptional(),
  })
  .refine((saved) => takesNoKey(saved.provider) === (saved.apiKey === undefined), { message: "a key exactly for a provider that takes one" })
  .refine((saved) => isLocalProvider(saved.provider) === (saved.local !== undefined), { message: "local exactly with the local provider" });
export type SavedConnection = z.infer<typeof savedConnectionSchema>;

/**
 * What the sealed record holds (rule 902): the choice, and a key for each provider the person connected (rule 928), at most one a provider. `selected` is
 * the connection that answers while `use` is `key` and the one chosen last while it is `sylo`. Strict, so a member a later writer adds is never read as
 * this version's.
 */
const currentRecordSchema = z
  .strictObject({
    use: z.enum(modelUses),
    selected: z.enum(modelProviders).exactOptional(),
    connections: z.array(savedConnectionSchema).max(modelProviders.length),
    fallback: z.boolean(),
  })
  .refine((record) => new Set(record.connections.map((saved) => saved.provider)).size === record.connections.length, { message: "one connection a provider" })
  .refine((record) => record.selected === undefined || record.connections.some((saved) => saved.provider === record.selected), {
    message: "selected is a saved connection",
  })
  .refine((record) => record.use !== "key" || record.selected !== undefined, { message: "a selected connection with key" });

/** The record as the first writers kept it (minor 98): one key. It is read as a record with one connection. */
const singleRecordSchema = z
  .strictObject({
    use: z.enum(modelUses),
    provider: z.enum(modelProviders).exactOptional(),
    model: modelId.exactOptional(),
    apiKey: apiKeySchema.exactOptional(),
    fallback: z.boolean(),
  })
  .refine((record) => (record.provider === undefined) === (record.apiKey === undefined), { message: "a provider exactly with its key" })
  .refine((record) => record.use !== "key" || record.model !== undefined, { message: "a model with key" })
  .transform((record): z.output<typeof currentRecordSchema> => {
    const { provider, model, apiKey } = record;
    if (provider === undefined || apiKey === undefined || model === undefined) {
      return { use: record.use, connections: [], fallback: record.fallback };
    }
    return { use: record.use, selected: provider, connections: [{ provider, model, apiKey }], fallback: record.fallback };
  });

export const modelRecordSchema = z.union([currentRecordSchema, singleRecordSchema]);
export type ModelRecord = z.output<typeof currentRecordSchema>;

/** What the server last saw of the person's model failing (rule 903): why, when, and whether Sylo's model answered in its place. */
export const modelProblemSchema = z
  .strictObject({
    kind: z.enum(modelProblemKinds),
    at: time,
    fellBack: z.boolean(),
    /** When the plan's limit resets, in ms since the epoch, when the provider said (rule 944): only with `plan_limit`, and never guessed. */
    resetAt: time.exactOptional(),
  })
  .refine((problem) => problem.resetAt === undefined || problem.kind === "plan_limit", { message: "a reset time only with plan_limit" });
export type ModelProblem = z.infer<typeof modelProblemSchema>;

/** One row of the list a screen shows (rule 927): Sylo's model, then each saved connection, with how it stands and whether it answers now. */
export const modelConnectionSchema = z
  .strictObject({
    /** `sylo` for Sylo's own model, else the provider. */
    provider: z.enum(["sylo", ...modelProviders]),
    /** The name to show: Sylo, Claude, OpenAI, Gemini, Grok, OpenRouter or ChatGPT. */
    name: z.string().min(1).max(40),
    /** The model chosen at it; `Default` for Sylo's, which has no choice. */
    model: z.string().min(1).max(MAX_MODEL_ID),
    tail: z.string().regex(TAIL).exactOptional(),
    state: z.enum(modelStates),
    /** The words for `state` (rule 927). */
    line: z.string().min(1).max(60),
    /** When a call or check on it last went through, in ms since the epoch; absent until one has. */
    lastOk: time.exactOptional(),
    answering: z.boolean(),
    /** For a provider signed in to (rule 942): the account, its email with all but the first letter of the name hidden, such as `j•••@example.com`. */
    account: z.string().min(1).max(MAX_ACCOUNT).exactOptional(),
    /** For a provider signed in to, when it says: the plan's name, such as `Plus` or `Pro`. */
    plan: z.string().min(1).max(MAX_PLAN).regex(PLAN).exactOptional(),
    /** With `plan_limit`, when the provider said: when the limit resets, in ms since the epoch (rule 944). */
    resetAt: time.exactOptional(),
    /** For `local` (rule 1070), exactly: the app it runs in, so the row can say "Qwen3 30B on Ollama" and a device can look for it again. */
    app: z.enum(localKinds).exactOptional(),
  })
  .refine((row) => (row.provider === "sylo" || takesNoKey(row.provider)) === (row.tail === undefined), { message: "a tail exactly with a key" })
  .refine((row) => (row.provider === "local") === (row.app !== undefined), { message: "app exactly with the local provider" })
  .refine((row) => isLinkProvider(row.provider) || (row.account === undefined && row.plan === undefined), { message: "an account only when signed in" })
  .refine((row) => row.resetAt === undefined || row.state === "plan_limit", { message: "a reset time only with plan_limit" });
export type ModelConnection = z.infer<typeof modelConnectionSchema>;

/**
 * The choice (rule 901), in the sync and on each change; or, when the server can't read it, `unavailable`. `provider` and `tail` (the key's last four
 * characters) are there whenever a key is kept, whoever answers now; `model` with `use` `key`, and also while `sylo` answers if one was chosen before.
 * `offered` is the providers this deployment can reach. Version 0 is the default: Sylo's model, with the fallback on.
 */
export const modelSettingsFrameSchema = z
  .strictObject({
    type: z.literal("model_settings"),
    version: z.int().min(0),
    at: time.exactOptional(),
    use: z.enum(modelUses).exactOptional(),
    provider: z.enum(modelProviders).exactOptional(),
    model: modelId.exactOptional(),
    tail: z.string().regex(TAIL).exactOptional(),
    fallback: z.boolean().exactOptional(),
    problem: modelProblemSchema.exactOptional(),
    /** From minor 104 (rule 927): Sylo's model first, then each saved connection in the order of `modelProviders`. Absent with `unavailable`. */
    connections: z
      .array(modelConnectionSchema)
      .min(1)
      .max(modelProviders.length + 1)
      .exactOptional(),
    offered: z
      .array(z.enum(modelProviders))
      .max(modelProviders.length)
      .refine((list) => new Set(list).size === list.length),
    unavailable: z.literal(true).exactOptional(),
    /** From minor 110, exactly when `offered` names ChatGPT: how this deployment signs a person in to it (rule 940). */
    linkRoute: z.enum(linkRoutes).exactOptional(),
    /** From `MODEL_LOCAL_MINOR`, exactly when `provider` is `local` (rule 1070): the app and the room of the choice. */
    local: localChoiceSchema.exactOptional(),
  })
  .refine((frame) => (frame.linkRoute !== undefined) === frame.offered.includes("chatgpt"), { message: "a sign-in route exactly when ChatGPT is offered" })
  .refine(
    (frame) =>
      frame.unavailable === true
        ? frame.use === undefined && frame.fallback === undefined
        : frame.use !== undefined && frame.fallback !== undefined && (frame.version === 0) === (frame.at === undefined),
    { message: "the choice with its version, or unavailable" },
  )
  .refine((frame) => (frame.provider === undefined || takesNoKey(frame.provider)) === (frame.tail === undefined), {
    message: "a provider that takes a key exactly with the key's tail",
  })
  .refine((frame) => (frame.provider === "local") === (frame.local !== undefined), { message: "local exactly with the local provider" })
  .refine((frame) => frame.use !== "key" || (frame.provider !== undefined && frame.model !== undefined), { message: "a provider and a model with key" });

/** How a `model_key_check` or a `model_set` went (rules 904 and 905): done, with the models a checked key can run, or refused with a code. */
export const modelResultFrameSchema = z
  .strictObject({
    type: z.literal("model_result"),
    opId: id,
    outcome: z.enum(modelOutcomes),
    code: z.enum(modelCodes).exactOptional(),
    models: z.array(modelChoiceSchema).max(MAX_MODELS).exactOptional(),
    /** Where `models` came from (rule 904): the provider's own list for the key, or the public list when the provider could not say. */
    source: z.enum(modelSources).exactOptional(),
  })
  .refine((frame) => (frame.outcome === "refused") === (frame.code !== undefined), { message: "a code exactly with refused" })
  .refine((frame) => frame.models === undefined || frame.outcome === "done" || frame.code === "bad_model", {
    message: "models only with done, or with bad_model",
  })
  .refine((frame) => frame.source === undefined || frame.models !== undefined, { message: "a source only with models" });

export type ModelKeyCheckFrame = z.infer<typeof modelKeyCheckFrameSchema>;
export type ModelSetFrame = z.infer<typeof modelSetFrameSchema>;
export type ModelSettingsFrame = z.infer<typeof modelSettingsFrameSchema>;
export type ModelResultFrame = z.infer<typeof modelResultFrameSchema>;

/** What a person has until they choose: Sylo's model, and the fallback on (rule 901). */
export const DEFAULT_MODEL_FALLBACK = true;

/** The last four characters of a key, as shown (rule 902). */
export function keyTail(apiKey: string): string {
  return apiKey.slice(-4);
}

/** The frames that sign a person in to a provider (rules 941 and 942), by who sends them. */
export const MODEL_LINK_CLIENT_TYPES = ["model_link_start", "model_link_give", "model_link_cancel"] as const;
export const MODEL_LINK_SERVER_TYPES = ["model_link"] as const;

/** The longest token a sign-in hands over (rule 942): OpenAI's are signed JWTs of a few kilobytes. */
export const MAX_LINK_TOKEN = 16_384;
/** How long a device code may be waited on (rule 941): OpenAI's last fifteen minutes. */
export const LINK_CODE_MS = 15 * 60_000;

const LINK_TOKEN = /^[\x21-\x7e]+$/;
const CLIENT_ID = /^[A-Za-z0-9_.:-]{1,200}$/;
const USER_CODE = /^[A-Z0-9]{3,6}-[A-Z0-9]{3,6}$/;
const SCOPE = /^[\x21-\x7e]+(?: [\x21-\x7e]+)*$/;
const linkToken = z.string().min(16).max(MAX_LINK_TOKEN).regex(LINK_TOKEN);

/**
 * A device starts signing the person in where the deployment's route is `code` (rule 941): their Sylo asks the provider for a device code and answers with
 * `model_link` at step `code`, then waits on it by itself. Refused at step `failed` with `unavailable` where the route is `local`.
 */
export const modelLinkStartFrameSchema = z.strictObject({ type: z.literal("model_link_start"), opId: id, provider: z.enum(linkProviders) });

/** A device stops a sign-in it started (rule 941): the code is no longer waited on. Answered by `model_link` at step `failed` with `cancelled`. */
export const modelLinkCancelFrameSchema = z.strictObject({ type: z.literal("model_link_cancel"), opId: id });

/**
 * A device hands over a sign-in it ran itself where the route is `local` (rule 942): OpenAI's Sign in with ChatGPT on the device's loopback address, whose
 * tokens go once, over this connection, to the person's own object. They are secret: never echoed, never in a log or another frame.
 */
export const modelLinkGiveFrameSchema = z.strictObject({
  type: z.literal("model_link_give"),
  opId: id,
  provider: z.enum(linkProviders),
  /** The client id OpenAI issued this person's sign-in (never `dynamic_agent_client`), which every refresh names. */
  clientId: z.string().regex(CLIENT_ID),
  accessToken: linkToken,
  refreshToken: linkToken,
  /** The ID token of the sign-in, kept so a later sign-in can skip choosing the account. */
  idToken: linkToken.exactOptional(),
  /** The scopes granted, space separated: plan use needs `chatgpt.tokens.use.direct`. */
  scope: z.string().min(1).max(1000).regex(SCOPE),
  /** Seconds the access token was issued for. */
  expiresIn: z.int().min(1).max(86_400).exactOptional(),
});

/** How a sign-in stands (rule 941): a code to enter, done, or failed with why. */
export const linkSteps = ["code", "done", "failed"] as const;
/**
 * Why a sign-in did not complete (rules 941 and 942): not here or not now, too many tries, the code ran out, the person said no at the provider, their plan
 * doesn't include this, they did not allow plan use, the sign-in handed over does not hold, the provider can't be reached, or the device stopped it.
 */
export const linkReasons = ["unavailable", "busy", "expired", "denied", "not_eligible", "no_plan_use", "bad_sign_in", "provider_down", "cancelled"] as const;
export type LinkReason = (typeof linkReasons)[number];

/**
 * A sign-in's progress, to the device that started it (rule 941): at `code`, the code to enter, the page to enter it on and when it runs out; at `done`, the
 * connection is kept and answering, and `model_settings` follows; at `failed`, why.
 */
export const modelLinkFrameSchema = z
  .strictObject({
    type: z.literal("model_link"),
    opId: id,
    provider: z.enum(linkProviders),
    step: z.enum(linkSteps),
    code: z.string().regex(USER_CODE).exactOptional(),
    url: z.literal(CHATGPT_CODE_URL).exactOptional(),
    expiresAt: time.exactOptional(),
    reason: z.enum(linkReasons).exactOptional(),
  })
  .refine((frame) => (frame.step === "code") === (frame.code !== undefined && frame.url !== undefined && frame.expiresAt !== undefined), {
    message: "a code, its page and its end exactly at step code",
  })
  .refine((frame) => frame.step === "code" || (frame.code === undefined && frame.url === undefined && frame.expiresAt === undefined), {
    message: "a code only at step code",
  })
  .refine((frame) => (frame.step === "failed") === (frame.reason !== undefined), { message: "a reason exactly at step failed" });

export type ModelLinkStartFrame = z.infer<typeof modelLinkStartFrameSchema>;
export type ModelLinkCancelFrame = z.infer<typeof modelLinkCancelFrameSchema>;
export type ModelLinkGiveFrame = z.infer<typeof modelLinkGiveFrameSchema>;
export type ModelLinkFrame = z.infer<typeof modelLinkFrameSchema>;

/** An email as a connection's row shows it (rule 942): the first character of the name, then `•••`, then the domain. */
export function maskedAccount(email: string): string | undefined {
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) {
    return undefined;
  }
  const masked = `${[...email][0]}•••${email.slice(at)}`;
  return [...masked].length <= MAX_ACCOUNT && !CONTROL.test(masked) ? masked : undefined;
}
