/**
 * Settings › Model, as a person reads it: the connections that can answer (Sylo and each provider whose key is kept), who is chosen, what is wrong with
 * one, and the guided flow that adds or fixes one. Pure, so each row, step and sentence is tested without a screen (./model-connections.test.ts).
 *
 *   Connected          Sylo · Default                          (●)
 *                      Claude · Claude Sonnet 5 · ● ok         ( )
 *                      OpenAI · GPT-6.1 · ⚠ Key expired  [Fix] ( )
 *   Add your own       Claude · OpenAI · Gemini · Grok · OpenRouter  → the guided flow: 1 Model, 2 Key (verified on Continue)
 *
 * The rows are the server's (client protocol 1.104, rule 927): `model_settings.connections`, Sylo first, each with how it stands and the words for it. A
 * Sylo below minor 104 sends none, so the rows are read off the one key its choice frame names (`connectionsOf`).
 */
import { plural, t } from "@lingui/core/macro";
import {
  LOCAL_CONTEXT,
  type LocalKind,
  MODEL_STATE_LINES,
  type ModelChoice,
  type ModelCode,
  type ModelProblemKind,
  type ModelProvider,
  type ModelSettingsFrame,
  type ModelState,
  modelStateOf,
} from "@sylo/protocol/client/model";

import { actionFor, CHATGPT_SIGN_IN_OPEN, type ChatGptAction, planLine, troubleLine, troubleNote } from "./model-chatgpt";
import { LOCAL_REMOVE, localBanner, localModelLabel, localTrouble } from "./model-local";
import {
  type Flow,
  keyChange,
  keyKept,
  localChange,
  type ModelSource,
  providerName as nameOf,
  READING_ORDER,
  refusedWords,
  syloChange,
} from "./model-settings";

export type ConnectionId = "sylo" | ModelProvider;
/** How a connection is doing: `ok`, or what the server last saw of it (rule 927). */
export type Status = ModelState;

/** One row of Connected. */
export interface Connection {
  readonly id: ConnectionId;
  /** "Sylo", "Claude", "OpenAI"… */
  readonly name: string;
  /** What it answers with, as it reads: "Default" for Sylo, else the model's name. */
  readonly model: string;
  /** The model's id on the wire; absent for Sylo. */
  readonly modelId?: string;
  /** Whether it answers now. */
  readonly selected: boolean;
  readonly status: Status;
  /** The words for `status`, as the server says them. */
  readonly line: string;
  /** The key's last four characters; absent for Sylo. */
  readonly tail?: string;
  /** When a call on it last went through, in ms since the epoch. */
  readonly lastOk?: number;
  /** This Sylo no longer offers the provider (it is not in `offered`): its row reads `disconnected`, and no key or model of the person's can bring it back. */
  readonly unoffered?: true;
  /** For ChatGPT, signed in to (rule 942): the account (masked), the plan's name when ChatGPT said, and when a used-up limit resets when it said. */
  readonly account?: string;
  readonly plan?: string;
  readonly resetAt?: number;
  /** For the local model: the app it runs in, and the room for a long chat the choice asks of it (known while it is the choice). */
  readonly app?: LocalKind;
  readonly context?: number;
  /**
   * The person's choice is this connection while another answers in its place (it is in trouble and Sylo's model stepped in): its radio stays the chosen one,
   * with its trouble line, so it never looks as if the person switched away. `selected` stays who answers, honestly.
   */
  readonly keepsChoice?: true;
}

/** Sylo's own model has one model, so its row says only that. */
export const SYLO_MODEL = "Default";

/** The model a row names, as a person reads it: Sylo's own model has one, and `SYLO_MODEL` is the English the code compares against. */
export const shownModel = (c: Pick<Connection, "id" | "model">): string => (c.id === "sylo" && c.model === SYLO_MODEL ? t`Default` : c.model);

/** A model's name as a person reads it: the name a list gave, else its id made readable ("claude-sonnet-4-5-20250929" is "Claude Sonnet 4.5"). */
export function modelLabel(id: string, known?: string): string {
  if (known !== undefined && known.trim() !== "") return known;
  const bare = id
    .slice(id.lastIndexOf("/") + 1)
    .replace(/:.*$/, "")
    .replace(/-(latest|preview)$/i, "")
    .replace(/-\d{4}-?\d{2}-?\d{2}$/, "");
  const words: string[] = [];
  for (const part of bare.split("-").filter(Boolean)) {
    const last = words[words.length - 1];
    // a version written with dashes ("4-5") reads as one number
    if (last !== undefined && /^\d{1,2}$/.test(part) && /^\d{1,2}$/.test(last)) {
      words[words.length - 1] = `${last}.${part}`;
    } else {
      words.push(part);
    }
  }
  return (
    words
      .map((word) => {
        if (word === "gpt") return "GPT";
        if (/^[a-z]\d/.test(word) || /^\d/.test(word)) return word;
        return word.charAt(0).toUpperCase() + word.slice(1);
      })
      .join(" ")
      // GPT's own way of writing a version
      .replace(/^GPT (\d)/, "GPT-$1")
  );
}

/**
 * The connections the page lists: Sylo first, then each saved provider in reading order (a row never moves when the choice does). From `connections` when
 * the server sends it; else (a Sylo below minor 104) Sylo and the one key the choice frame names.
 */
export function connectionsOf(frame: ModelSettingsFrame | undefined, names: Readonly<Record<string, string>> = {}): readonly Connection[] {
  const readable = frame !== undefined && frame.unavailable !== true;
  if (readable && frame.connections !== undefined) {
    return frame.connections.map(
      (row): Connection => ({
        id: row.provider,
        name: row.provider === "sylo" ? t`Sylo` : nameOf(row.provider),
        model:
          row.provider === "sylo"
            ? SYLO_MODEL
            : row.provider === "local"
              ? localModelLabel(row.model, names[row.model])
              : modelLabel(row.model, names[row.model]),
        ...(row.provider === "sylo" ? {} : { modelId: row.model }),
        selected: row.answering,
        status: chatgptSoon(row.provider, frame.linkRoute) ? "disconnected" : row.state,
        line: row.line,
        ...(row.tail === undefined ? {} : { tail: row.tail }),
        ...(row.lastOk === undefined ? {} : { lastOk: row.lastOk }),
        ...(row.provider !== "sylo" && (!frame.offered.includes(row.provider) || chatgptSoon(row.provider, frame.linkRoute))
          ? { unoffered: true as const }
          : {}),
        ...(row.account === undefined ? {} : { account: row.account }),
        ...(row.plan === undefined ? {} : { plan: row.plan }),
        ...(row.resetAt === undefined ? {} : { resetAt: row.resetAt }),
        ...(row.provider === "local" && row.app !== undefined ? { app: row.app } : {}),
        ...(row.provider === "local" && frame.provider === "local" && frame.local !== undefined ? { context: frame.local.context } : {}),
        ...((row.provider === "chatgpt" || row.provider === "local") && !row.answering && frame.use === "key" && frame.provider === row.provider
          ? { keepsChoice: true as const }
          : {}),
      }),
    );
  }
  const using = readable && frame.use === "key" ? frame.provider : undefined;
  const rows: Connection[] = [{ id: "sylo", name: t`Sylo`, model: SYLO_MODEL, selected: using === undefined, status: "ok", line: MODEL_STATE_LINES.ok }];
  if (readable && frame.provider === "local" && frame.local !== undefined && frame.model !== undefined) {
    const status: Status = frame.problem === undefined ? "ok" : modelStateOf(frame.problem.kind);
    rows.push({
      id: "local",
      name: nameOf("local"),
      model: localModelLabel(frame.model, names[frame.model]),
      modelId: frame.model,
      selected: using === "local",
      status,
      line: MODEL_STATE_LINES[status],
      app: frame.local.app,
      context: frame.local.context,
    });
  } else if (readable && keyKept(frame) && frame.model !== undefined) {
    const status: Status = frame.problem === undefined ? "ok" : modelStateOf(frame.problem.kind);
    rows.push({
      id: frame.provider,
      name: nameOf(frame.provider),
      model: modelLabel(frame.model, names[frame.model]),
      modelId: frame.model,
      selected: using === frame.provider,
      status,
      line: MODEL_STATE_LINES[status],
      tail: frame.tail,
    });
  }
  return rows;
}

/**
 * The providers that can still be added: the offered ones, in reading order (a kept one is added again from its Fix, so it stays in the row of logos). OpenAI's
 * logo is there when ChatGPT can be signed in to, even where OpenAI keys are not offered: the sign-in is reached through it.
 */
export const logoRow = (offered: readonly ModelProvider[], chatgpt = false): readonly ModelProvider[] =>
  READING_ORDER.filter((provider) => offered.includes(provider) || (chatgpt && provider === "openai"));

/** What is wrong with a connection, in a few friendly words: the small warning under its row. The server's words; none while it is well. */
export const troubleWords = (
  c: Pick<Connection, "status" | "line" | "unoffered" | "resetAt"> & { readonly id?: ConnectionId; readonly app?: LocalKind },
  here = true,
  name?: string,
): string | undefined =>
  c.unoffered === true
    ? c.id === "chatgpt"
      ? t`Not available yet`
      : t`Not available right now`
    : c.status === "ok"
      ? undefined
      : c.id === "chatgpt"
        ? (troubleLine(c) ?? c.line)
        : c.id === "local"
          ? (localTrouble(c.status, c.app, here, name) ?? c.line)
          : c.line;

/** A ChatGPT connection made by the cloud's sign-in route stands as not available yet while that route is closed. */
const chatgptSoon = (provider: string, route: string | undefined): boolean => provider === "chatgpt" && route === "code" && !CHATGPT_SIGN_IN_OPEN;

/** What the one button on a row in trouble says and does: Fix for a key or a model; for ChatGPT, signing in again, a key, or the usage page. */
export type RowAction = { readonly kind: "fix"; readonly label: string } | { readonly kind: ChatGptAction; readonly label: string };

/**
 * `can` says what this deployment lets the person do: sign in to ChatGPT (a code, the one route this app runs), and give an OpenAI key. A button for what can't
 * be done is not shown.
 */
export function rowAction(
  c: Pick<Connection, "id" | "status" | "unoffered">,
  can: { readonly signIn: boolean; readonly key: boolean; readonly here?: boolean } = { signIn: true, key: true },
): RowAction | undefined {
  // the local model is fixed on the computer it runs on; any other window says where to go and has no button
  if (c.id === "local") {
    return can.here === false ? undefined : needsFix(c.status, c.unoffered) ? { kind: "fix", label: t`Fix` } : undefined;
  }
  if (c.id === "chatgpt") {
    const action = c.unoffered === true ? undefined : actionFor(c.status);
    return action === undefined || (action.kind === "signin" && !can.signIn) || (action.kind === "apikey" && !can.key) ? undefined : action;
  }
  return needsFix(c.status, c.unoffered) ? { kind: "fix", label: t`Fix` } : undefined;
}

/** Whether Fix is the way in: any trouble but a busy provider, which clears itself (its row says so, and a key is no help), or one this Sylo no longer offers. */
export const needsFix = (status: Status, unoffered?: true): boolean => unoffered !== true && status !== "ok" && status !== "busy";

/**
 * What a provider this Sylo no longer offers means for the person, plainly (rules 924 and 927): with Fallback on Sylo's model takes the reply and the key is kept;
 * with it off the reply fails and nothing is sent anywhere, so the way on is to turn Fallback on or choose Sylo's model.
 */
export function unofferedWords(name: string, fallbackOn: boolean, answering: boolean, id?: ConnectionId): string {
  if (id === "chatgpt") {
    if (fallbackOn) return t`Connecting a ChatGPT plan isn’t available yet, so Sylo’s model is answering. You can remove it.`;
    return answering
      ? t`Connecting a ChatGPT plan isn’t available yet, and Fallback is off, so Sylo can’t reply. Turn Fallback on, or choose Sylo.`
      : t`Connecting a ChatGPT plan isn’t available yet. You can remove it.`;
  }
  if (fallbackOn) {
    return t`${name} isn’t available right now, so Sylo’s model is answering. Your key is kept for when it is.`;
  }
  return answering
    ? t`${name} isn’t available right now, and Fallback is off, so Sylo can’t reply. Turn Fallback on, or choose Sylo.`
    : t`${name} isn’t available right now. Your key is kept for when it is.`;
}

/** What a row says to a screen reader: who, with what, how it is doing, and whether it answers. */
export function connectionLabel(c: Connection, here = true, name?: string): string {
  const trouble = troubleWords(c, here, name);
  const model = shownModel(c);
  const plan = c.id === "chatgpt" ? planLine(c) : "";
  const named = c.name;
  const who = c.id === "chatgpt" ? t`${named}, ${model}, ${plan}` : t`${named}, ${model}`;
  return [who, trouble ?? t`Working`, c.selected ? t`Answering` : c.keepsChoice ? t`Your choice` : undefined].filter(Boolean).join(". ");
}

/**
 * The change that chooses a kept connection's model, with what else rides along: a provider's key is kept (none travels); the local model goes with the
 * app it runs in and the room it was given (what the choice held, else the room Sylo asks for).
 */
function choiceChange(
  flow: Flow,
  c: Connection & { readonly id: ModelProvider; readonly modelId: string },
  extra: { readonly forget?: ModelProvider; readonly fallback?: boolean } = {},
) {
  if (c.id === "local") {
    return localChange(flow, { app: c.app ?? "ollama", model: c.modelId, context: c.context ?? flow.held?.local?.context ?? LOCAL_CONTEXT, ...extra });
  }
  return keyChange(flow, { provider: c.id, model: c.modelId, ...extra });
}

/** The change a tap on a row sends: Sylo, or that provider's model on the key kept for it (no key travels). */
export function switchChange(flow: Flow, c: Connection) {
  return c.id === "sylo" || c.modelId === undefined ? syloChange(flow) : choiceChange(flow, { ...c, id: c.id, modelId: c.modelId });
}

/**
 * The change that removes a connection: its key is forgotten (rule 905). While another provider answers, that one stays chosen in the same change; else
 * Sylo takes over.
 */
export function removeChange(flow: Flow, rows: readonly Connection[], provider: ModelProvider) {
  const other = rows.find((row) => row.selected && row.id !== "sylo" && row.id !== provider);
  if (other !== undefined && other.id !== "sylo" && other.modelId !== undefined) {
    return choiceChange(flow, { ...other, id: other.id, modelId: other.modelId }, { forget: provider });
  }
  return syloChange(flow, { forget: provider });
}

/** The change that turns FALLBACK_TITLE ("Use Sylo’s model if this one can’t answer") on or off: the choice stays as it is, only the switch moves. */
export function fallbackChange(flow: Flow, rows: readonly Connection[], on: boolean) {
  // the choice is the one that answers, or the one the person chose while Sylo’s model stands in (`keepsChoice`): flipping the switch never moves it
  const chosen = rows.find((row) => (row.selected || row.keepsChoice === true) && row.id !== "sylo");
  if (chosen !== undefined && chosen.id !== "sylo" && chosen.modelId !== undefined) {
    return choiceChange(flow, { ...chosen, id: chosen.id, modelId: chosen.modelId }, { fallback: on });
  }
  return syloChange(flow, { fallback: on });
}

/**
 * The Fallback switch's words. It sits in a connection's detail but is ONE setting for the whole account (rule 924): turning it on or off there turns it on or
 * off for every connection, and the words say so. Only Sylo's reply to the person falls back; what Sylo does in the background waits for their model instead.
 */
export const FALLBACK_TITLE = () => t`Use Sylo’s model if this one can’t answer`;
export const FALLBACK_ALL = () => t`This is one setting for all your connections, not only this one.`;
export function fallbackLine(on: boolean): string {
  return on
    ? `${FALLBACK_ALL()} ${t`Sylo’s model replies in its place, so a reply that has to switch goes to Sylo’s providers. Work Sylo does in the background waits for your model instead.`}`
    : `${FALLBACK_ALL()} ${t`Sylo tells you what went wrong and nothing goes to Sylo’s providers. Fix the connection or pick another to carry on.`}`;
}

/** The words of the banner over the list while the model the person chose could not answer: what happened, and (when it fell back) who answered. */
export interface Banner {
  readonly text: string;
  readonly tone: FailTone;
  readonly title?: string;
}

export function bannerOf(frame: ModelSettingsFrame | undefined, rows: readonly Connection[], canSignIn = true, here = true, name?: string): Banner | undefined {
  const problem = frame?.problem;
  const provider = frame?.provider;
  // the provider chosen is one this Sylo no longer offers: said plainly, and what to do (rule 927)
  const gone = rows.find((one) => one.id === provider && one.unoffered === true);
  if (frame !== undefined && gone !== undefined && frame.use === "key") {
    return { text: unofferedWords(gone.name, frame.fallback === true, gone.selected, gone.id), tone: frame.fallback === true ? "warn" : "bad" };
  }
  if (problem === undefined || provider === undefined) return undefined;
  // only while the connection it names still stands badly: a fixed or removed one says nothing
  const row = rows.find((one) => one.id === provider);
  if (row === undefined || row.status === "ok") return undefined;
  const who = nameOf(provider);
  if (provider === "local") {
    const text = localBanner(problem.kind, row.app, problem.fellBack === true, frame?.fallback === false, here, name);
    return text === undefined ? undefined : { text, tone: problem.fellBack ? "warn" : "bad" };
  }
  if (provider === "chatgpt") {
    const note = troubleNote({ status: row.status, resetAt: row.resetAt ?? problem.resetAt, fellBack: problem.fellBack, canSignIn });
    if (note === undefined) return undefined;
    // the row under it has the one button (sign in again, a key, or the usage page); this is the sentence
    return { text: note.body, tone: row.status === "not_eligible" ? "bad" : "warn", ...(note.title === undefined ? {} : { title: note.title }) };
  }
  const head: Record<ModelProblemKind, string> = {
    refused: t`${who} turned down your key`,
    no_money: t`${who} says your account is out of credit`,
    rate_limited: t`${who} is limiting requests right now`,
    overloaded: t`${who} is overloaded right now`,
    down: t`Sylo couldn’t reach ${who}`,
    bad_model: t`${who} no longer has the model you chose`,
    signed_out: t`You’re signed out of ChatGPT`,
    not_eligible: t`Your ChatGPT plan doesn’t include this`,
    plan_limit: t`You’ve reached your ChatGPT plan’s usage limit`,
  };
  const tail: Record<ModelProblemKind, string> = {
    refused: t`Fix it to use it again.`,
    no_money: t`Add credit there, then try again.`,
    rate_limited: t`It usually clears within a minute.`,
    overloaded: t`It usually clears on its own.`,
    down: t`It usually clears on its own.`,
    bad_model: t`Fix it and choose another model.`,
    signed_out: t`Sign in again to use it.`,
    not_eligible: t`It needs Plus, Pro or a work plan.`,
    plan_limit: t`It resets on its own.`,
  };
  // fell back, or did not because the person turned Fallback off (then it says so)
  const lead = head[problem.kind];
  const said = problem.fellBack
    ? t`${lead}, so Sylo answered for now`
    : frame?.fallback === false
      ? t`${lead}, and Fallback is off, so Sylo’s model didn’t step in`
      : lead;
  const next = tail[problem.kind];
  const tone: FailTone =
    problem.kind === "rate_limited" || problem.kind === "overloaded" || problem.kind === "down" || problem.kind === "plan_limit" ? "warn" : "bad";
  return { text: t`${said}. ${next}`, tone };
}

/** What the sheet asks before a connection is removed. */
export function removeWords(c: Connection): { readonly title: string; readonly body: string; readonly confirm: string } {
  if (c.id === "local") {
    return { title: LOCAL_REMOVE().title, body: LOCAL_REMOVE().body(c.selected), confirm: t`Remove` };
  }
  // a connection signed in to has no key: Sylo forgets the sign-in, and the person signs in again to use it
  const name = c.name;
  const signIn = c.id === "chatgpt";
  return {
    title: t`Remove ${name}?`,
    body: signIn
      ? c.selected
        ? t`Sylo forgets this sign-in and answers with its own model instead. To use ${name} again, you sign in again.`
        : t`Sylo forgets this sign-in. To use ${name} again, you sign in again.`
      : c.selected
        ? t`Sylo forgets this key and answers with its own model instead. To use ${name} again, you add it again.`
        : t`Sylo forgets this key. To use ${name} again, you add it again.`,
    confirm: t`Remove`,
  };
}

// ---- the guided flow: 1 Key, 2 Model ----

export type Step = "key" | "model";
export const STEP_LABELS = () => [t`Key`, t`Model`] as const;
export const stepNumber = (step: Step): 1 | 2 => (step === "key" ? 1 : 2);

/** Where the guided flow stands: the provider, which step, the model chosen, what is typed in the search. The key is the sheet's own state, never here. */
export interface Guided {
  readonly provider: ModelProvider;
  readonly mode: "add" | "fix";
  readonly step: Step;
  readonly model?: string;
  readonly query: string;
}

/** A provider's logo opened: its key first, then (once the key is checked) the models that key can run. */
export const startGuided = (provider: ModelProvider): Guided => ({ provider, mode: "add", step: "key", query: "" });

/** Fix opened on a connection: at the key step too, and the model it had stays chosen when the new key's list still has it. */
export function startFix(c: Connection & { readonly id: ModelProvider }): Guided {
  const gone = c.status === "model_gone";
  return { provider: c.id, mode: "fix", step: "key", ...(gone || c.modelId === undefined ? {} : { model: c.modelId }), query: "" };
}

export const chooseModel = (g: Guided, model: string): Guided => ({ ...g, model });
export const searched = (g: Guided, query: string): Guided => ({ ...g, query });

/** The key was checked and its models are in: on to choosing one. */
export const toModel = (g: Guided): Guided => (g.step === "key" ? { ...g, step: "model", query: "" } : g);

/** Back from the model step to the key; from the first step there is no step before (the sheet closes). */
export const stepBack = (g: Guided): Guided | undefined => (g.step === "model" ? { ...g, step: "key" } : undefined);

/** The recommended model first, the rest as listed. */
export const ordered = (models: readonly ModelChoice[]): readonly ModelChoice[] =>
  [...models].sort((a, b) => Number(b.recommended === true) - Number(a.recommended === true));

/** The list a search leaves: names and ids that hold every word typed. */
export function filterModels(models: readonly ModelChoice[], query: string): readonly ModelChoice[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return models;
  return models.filter((m) => {
    const text = `${m.name ?? ""} ${m.id}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The model the list starts on: the one chosen if the list still has it, else the recommended, else the first. */
export function standingModel(models: readonly ModelChoice[], chosen: string | undefined): string | undefined {
  if (chosen !== undefined && models.some((m) => m.id === chosen)) return chosen;
  return (models.find((m) => m.recommended) ?? models[0])?.id;
}

/** Whether the list is long enough to want a search (a handful reads at a glance). */
export const wantsSearch = (models: readonly ModelChoice[]): boolean => models.length > 6;

export const countWords = (shown: number, total: number, query: string): string => {
  const models = plural(total, { one: "# model", other: "# models" });
  return query.trim() === "" ? models : t`${shown} of ${models}`;
};

// ---- what the flow's operations say ----

/** The list at the model step. `idle` before it was asked for. */
export type Listing =
  | { readonly phase: "idle" }
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly models: readonly ModelChoice[]; readonly source: ModelSource }
  | { readonly phase: "failed"; readonly words: string };

export function listingOf(flow: Flow, provider: ModelProvider): Listing {
  if (flow.checked !== undefined && flow.checked.provider === provider) {
    return { phase: "ready", models: ordered(flow.checked.models), source: flow.checked.source };
  }
  if (flow.pending?.op === "check") {
    return { phase: "loading" };
  }
  if (flow.failed?.op === "check") {
    return { phase: "failed", words: flow.problem ?? t`That didn’t load. Try again.` };
  }
  return { phase: "idle" };
}

export type FailTone = "bad" | "warn";

/** The quiet line under the model list: whether it is the general list (before a key) or what the key can run. */
export function sourceWords(source: ModelSource, provider: ModelProvider): string {
  const providerName = nameOf(provider);
  return source === "public" ? t`A general list of ${providerName} models. Your key confirms which ones run.` : t`The ${providerName} models your key can run.`;
}

/** One failed check of the key and model, in words: the cause first, what to do second. */
export interface Fail {
  readonly title: string;
  readonly body: string;
  readonly tone: FailTone;
}

/** The six ways a key check ends badly (and the few a change can be refused for besides), said. */
export function failWords(code: ModelCode | undefined, outcome: "refused" | "offline", provider: ModelProvider): Fail {
  const who = nameOf(provider);
  if (outcome === "offline") {
    return { title: t`Not connected`, body: t`Check your connection, then try again.`, tone: "warn" };
  }
  switch (code) {
    case "key_refused":
      return { title: t`That key didn’t work`, body: t`${who} doesn’t recognise it. Check that you copied all of it.`, tone: "bad" };
    case "no_money":
      return {
        title: t`There’s a billing issue`,
        body: t`Your ${who} account is out of credit, or has a billing issue. Sort it out there, then try again.`,
        tone: "bad",
      };
    case "rate_limited":
    case "overloaded":
      return { title: t`${who} is busy`, body: t`It’s rate limiting or overloaded right now. Try again in a minute.`, tone: "warn" };
    case "provider_down":
      return { title: t`Can’t reach ${who}`, body: t`Its servers didn’t answer. Try again in a moment.`, tone: "warn" };
    case "bad_model":
      return { title: t`That model doesn’t run on this key`, body: t`Choose another from what this key can use.`, tone: "bad" };
    default:
      return { title: t`That didn’t save`, body: refusedWords("refused", code, provider), tone: "warn" };
  }
}

/** Where the key step stands, read off the store's flow. */
export type Verify =
  | { readonly phase: "idle" }
  | { readonly phase: "checking" }
  | { readonly phase: "saved" }
  | ({ readonly phase: "failed" } & Fail & {
        /** The key is what Connect turned down (the check let it through, as a provider whose list needs no credit does): the way on is back at the key step. */
        readonly atKey?: "key_refused" | "no_money";
      });

export function verifyOf(flow: Flow, provider: ModelProvider): Verify {
  if (flow.pending?.op === "set") {
    return { phase: "checking" };
  }
  if (flow.saved === true) {
    return { phase: "saved" };
  }
  if (flow.failed?.op === "set") {
    const { code, outcome } = flow.failed;
    return {
      phase: "failed",
      ...failWords(code, outcome, provider),
      ...(outcome === "refused" && (code === "key_refused" || code === "no_money") ? { atKey: code } : {}),
    };
  }
  return { phase: "idle" };
}

/**
 * Whether the key step is waiting on an operation that is not its own check: a change a closed sheet left on its way. Continue can't start a check until it
 * is answered (the store takes one operation at a time), so it shows as working instead of looking live and doing nothing.
 */
export const keyStepBusy = (flow: Flow, provider: ModelProvider): boolean => flow.pending !== undefined && keyCheckOf(flow, provider).phase === "idle";

/**
 * Where the key step stands while its key is checked (the models that key can run are asked for, which proves it): nothing yet, the check on its way, or why
 * the key wasn't taken. A check that held shows as the list itself (`listingOf`), and the sheet moves on to the models.
 */
export type KeyCheck = { readonly phase: "idle" } | { readonly phase: "checking" } | ({ readonly phase: "failed" } & Fail);

export function keyCheckOf(flow: Flow, provider: ModelProvider): KeyCheck {
  if (flow.pending?.op === "check" && flow.pending.provider === provider) {
    return { phase: "checking" };
  }
  if (flow.failed?.op !== "check") {
    return { phase: "idle" };
  }
  const { code, outcome } = flow.failed;
  const providerName = nameOf(provider);
  // a key that works but lists no model is not the key's fault, and "that model" has not been chosen yet
  if (code === "bad_model") {
    return {
      phase: "failed",
      title: t`No models on this key`,
      body: t`${providerName} lists nothing this key can run. Check that it is the right one.`,
      tone: "bad",
    };
  }
  const said = failWords(code, outcome, provider);
  // the catch-all says "didn't save"; nothing is saved yet at this step
  return { phase: "failed", ...(said.title === t`That didn’t save` ? { ...said, title: t`That didn’t check`, body: t`Try again in a moment.` } : said) };
}

/** A key typed, pasted or cleared is a new try: what the last check said about the old key is let go (never a check on its way, nor the saved state). */
export const failureGoesOnEdit = (verify: Verify | KeyCheck): boolean => verify.phase === "failed";

/** Whether the key field offers Paste: while it is empty, and while it holds a key the last check turned down (Paste then replaces it). */
export const offersPaste = (apiKey: string, verify: Verify | KeyCheck): boolean => apiKey === "" || verify.phase === "failed";

/** The key's own look before it is sent is the protocol's (./model-settings keyLooksRight); this is the state of the Continue button on the key step. */
export function canVerify(state: { readonly typedOk: boolean; readonly verify: Verify | KeyCheck; readonly editable: boolean }): boolean {
  return state.editable && state.typedOk && state.verify.phase !== "checking" && state.verify.phase !== "saved";
}

/** The headline of the key step. */
export const keyTitle = (provider: ModelProvider, mode: "add" | "fix"): string => {
  const providerName = nameOf(provider);
  return mode === "fix" ? t`Paste a new ${providerName} key` : t`Paste your ${providerName} key`;
};

/**
 * Where a person's chats go while their own model answers, in one plain sentence (the key step and a connection's detail). It says what AI & your data
 * says (their terms, not Sylo's zero-retention routing), in few words. OpenRouter passes a chat on to the maker of the model, so both are named.
 */
export const ownModelPrivacyLine = (provider: ModelProvider): string => {
  const providerName = nameOf(provider);
  return provider === "local"
    ? t`Your chats go to the model on your computer or at the private-network address you chose, not through Sylo’s services, while it is on.`
    : provider === "openrouter"
      ? t`Your chats go to OpenRouter and the model’s maker, under their terms, while this model is on.`
      : t`Your chats go to ${providerName}, under its terms, while this model is on.`;
};

/** The privacy line of a connection's detail: none for one that is not answering for the person (held or no longer offered, whose own words say so) or a plan that doesn't work. */
export const detailPrivacyLine = (c: Pick<Connection, "id" | "status" | "unoffered">): string | undefined =>
  c.unoffered === true || (c.id === "chatgpt" && c.status === "not_eligible") ? undefined : ownModelPrivacyLine(c.id as ModelProvider);

/**
 * The model's name inside a sentence: OpenRouter lists "Maker: Model" ("Anthropic: Claude Haiku 5.5") and the sentence already says where it runs, so the
 * maker's prefix goes. A name that has no such prefix, or is only a prefix, is left as it is.
 */
export function sentenceName(name: string): string {
  const cut = name.match(/^[^:]{1,40}:\s+(\S.*)$/);
  return cut?.[1]?.trim() ? cut[1].trim() : name.trim();
}

/** The line on the success state: the model the person picked (its name as the list gave it, else its id made readable), and where it runs. */
export function savedWords(provider: ModelProvider, model: string, known?: string): string {
  const name = modelLabel(model, known);
  const modelName = provider === "openrouter" ? sentenceName(name) : name;
  const providerName = nameOf(provider);
  return t`Sylo now answers with ${modelName} from ${providerName}.`;
}

/** The Model row in Settings: who answers, in a line ("Sylo · Default", "Claude · Claude Sonnet 5", "OpenAI · GPT-6.1 · Key expired"). */
export function rowLine(frame: ModelSettingsFrame | undefined, names: Readonly<Record<string, string>> = {}): string {
  const answering = connectionsOf(frame, names).find((c) => c.selected);
  if (answering === undefined) {
    const model = t`Default`;
    return t`Sylo · ${model}`;
  }
  const trouble = troubleWords(answering);
  // the product's own name is written in each language (사일로); another provider's is its own
  const who = answering.id === "sylo" ? t`Sylo` : answering.name;
  const shown = shownModel(answering);
  const line = t`${who} · ${shown}`;
  return trouble === undefined ? line : t`${line} · ${trouble}`;
}
