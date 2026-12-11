// The page's side of the desktop app's commands for the model apps on this computer, which capabilities/local-model.json grants the window `main`
// (apps/desktop/src-tauri/src/local_model/commands.rs): `local_model_probe`, which of Ollama and LM Studio answer and the models of each that Sylo could
// use; `local_model_test`, one real conversation with a tool; `local_model_use`, choosing one for your Sylo's runtime to call once the app answers; and
// `local_model_forget`, removing the choice; and `local_model_probe_address`, the app at an address the person typed here, which the test and the choice name again.
// No command takes a path or a port: the app is a name, and where an app is reached by an address (another app on this computer or its own network) the
// desktop app checks that address itself and the page's word is never trusted: the page keeps the address and the key only while the sheet is open and sends
// them to this computer's commands, never to any other place, and never shows the key back. The page never fetches the apps itself.
// The answers are read strictly (like home-commands.ts): anything this module doesn't recognise is no answer. Which window has a host to ask is
// local-model.ts's to say (local-model.web.ts on the web, a no-op on a phone).
import { type LocalKind, localApps, localKinds } from "@sylo/protocol/client/model";

/** The page's local-model commands: exactly the ones capabilities/local-model.json grants. */
export const LOCAL_MODEL_COMMANDS = ["local_model_probe", "local_model_probe_address", "local_model_test", "local_model_use", "local_model_forget"] as const;
export type LocalModelCommand = (typeof LOCAL_MODEL_COMMANDS)[number];

/** How a local-model command reaches the native host. Only the desktop window has one. */
export type LocalModelInvoke = (command: LocalModelCommand, args: Readonly<Record<string, unknown>>) => Promise<unknown>;

/** Where an app stands: answering with models Sylo can use (`ready`), installed with its server off, answering with nothing usable, or not found. */
export const APP_STATES = ["ready", "server_off", "no_models", "not_installed"] as const;
export type AppState = (typeof APP_STATES)[number];

/** A model the probe kept: it uses tools and fits this computer's memory with room for a long chat. */
export interface ProbeModel {
  readonly id: string;
  readonly name: string;
  readonly sizeBytes: number;
  /** The most room for chat it reports, in tokens; null when it doesn't say. */
  readonly maxContext: number | null;
  readonly loaded: boolean;
}

/** How many of an app's models the probe left out, and why. */
export interface Hidden {
  readonly noTools: number;
  readonly embedding: number;
  readonly tooBig: number;
}

export interface ProbeApp {
  readonly app: LocalKind;
  readonly state: AppState;
  readonly version?: string;
  readonly models: readonly ProbeModel[];
  readonly hidden: Hidden;
}

/** What `local_model_probe` said, or no answer (no host, another system, a failure, anything unread). */
export type Probe = { readonly ok: true; readonly memoryBytes: number; readonly apps: readonly ProbeApp[] } | { readonly ok: false };

/** How a test call ended. */
export const VERDICTS = ["passed", "too_slow", "no_tool", "context_short", "not_running", "model_missing", "failed"] as const;
export type Verdict = (typeof VERDICTS)[number];

/** What `local_model_test` said. The numbers are what the call measured; `betterPick` is the id of a smaller probed model that would do. */
export type TestAnswer =
  | {
      readonly ok: true;
      readonly verdict: Verdict;
      readonly firstWordsMs?: number;
      readonly tokensPerSecond?: number;
      readonly usedTool?: boolean;
      readonly context?: number;
      readonly betterPick?: string;
    }
  | { readonly ok: false };

/** Why an address this computer won't dial was refused, as `local_model_probe_address`, `local_model_test` and `local_model_use` say it. */
export const ADDRESS_REFUSALS = ["name", "https", "public", "port", "port_needed", "invalid"] as const;
export type AddressRefusal = (typeof ADDRESS_REFUSALS)[number];

/** What `local_model_probe_address` said when the address gave no app: refused as an address, nothing answering, or an answer that is no model app's. */
export const ADDRESS_FAILURES = [...ADDRESS_REFUSALS, "not_running", "not_model_app", "unavailable"] as const;
export type AddressFailure = (typeof ADDRESS_FAILURES)[number];

/** Why a choice wasn't written: the test of this exact choice not run here, an address refused, or the app not answering. */
export const USE_REFUSALS = ["not_running", "not_tested", ...ADDRESS_REFUSALS, "unavailable"] as const;
export type UseRefusal = (typeof USE_REFUSALS)[number];
export type UseAnswer = { readonly ok: true } | { readonly ok: false; readonly code: UseRefusal };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function oneOf<T extends string>(values: readonly T[], value: unknown): T | undefined {
  return typeof value === "string" && (values as readonly string[]).includes(value) ? (value as T) : undefined;
}

const count = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined);
const measure = (value: unknown): number | undefined => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined);
const text = (value: unknown, max: number): string | undefined => (typeof value === "string" && value.length > 0 && value.length <= max ? value : undefined);

/** One model of a probe's list, or undefined when it doesn't read. */
export function readProbeModel(value: unknown): ProbeModel | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = text(value.id, 256);
  const name = text(value.name, 256);
  const sizeBytes = count(value.sizeBytes);
  const maxContext = value.maxContext === null ? null : count(value.maxContext);
  if (id === undefined || name === undefined || sizeBytes === undefined || maxContext === undefined || typeof value.loaded !== "boolean") {
    return undefined;
  }
  return { id, name, sizeBytes, maxContext, loaded: value.loaded };
}

function readHidden(value: unknown): Hidden | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const noTools = count(value.noTools);
  const embedding = count(value.embedding);
  const tooBig = count(value.tooBig);
  return noTools === undefined || embedding === undefined || tooBig === undefined ? undefined : { noTools, embedding, tooBig };
}

/** One app of a probe, or undefined when it doesn't read. `kinds`: the apps this answer may name (a look at the usual places names Ollama and LM Studio only). */
export function readProbeApp(value: unknown, kinds: readonly LocalKind[] = localApps): ProbeApp | undefined {
  if (!isRecord(value) || !Array.isArray(value.models)) {
    return undefined;
  }
  const app = oneOf(kinds, value.app);
  const state = oneOf(APP_STATES, value.state);
  const hidden = readHidden(value.hidden);
  if (app === undefined || state === undefined || hidden === undefined) {
    return undefined;
  }
  const models = value.models.map(readProbeModel);
  if (models.some((m) => m === undefined)) {
    return undefined;
  }
  const version = value.version === undefined ? undefined : text(value.version, 64);
  if (value.version !== undefined && version === undefined) {
    return undefined;
  }
  return { app, state, models: models as ProbeModel[], hidden, ...(version === undefined ? {} : { version }) };
}

/** `local_model_probe`'s whole answer. One app that doesn't read, or a repeated app, makes the whole an no answer. */
export function readProbe(value: unknown): Probe {
  if (!isRecord(value) || value.ok !== true || !Array.isArray(value.apps)) {
    return { ok: false };
  }
  const memoryBytes = count(value.memoryBytes);
  if (memoryBytes === undefined) {
    return { ok: false };
  }
  const apps = value.apps.map((each) => readProbeApp(each));
  if (apps.some((a) => a === undefined)) {
    return { ok: false };
  }
  const read = apps as ProbeApp[];
  if (new Set(read.map((a) => a.app)).size !== read.length) {
    return { ok: false };
  }
  return { ok: true, memoryBytes, apps: read };
}

/** A member that may be missing but, when present, must read: `null` is present and unreadable, `undefined` is missing. */
function member<T>(value: unknown, read: (value: unknown) => T | undefined): T | undefined | null {
  if (value === undefined) {
    return undefined;
  }
  return read(value) ?? null;
}

const flag = (value: unknown): boolean | undefined => (typeof value === "boolean" ? value : undefined);

/** `local_model_test`'s whole answer. A measure that is present but not a number makes it no answer. */
export function readTest(value: unknown): TestAnswer {
  if (!isRecord(value) || value.ok !== true) {
    return { ok: false };
  }
  const verdict = oneOf(VERDICTS, value.verdict);
  const found = {
    firstWordsMs: member(value.firstWordsMs, measure),
    tokensPerSecond: member(value.tokensPerSecond, measure),
    usedTool: member(value.usedTool, flag),
    context: member(value.context, count),
    betterPick: member(value.betterPick, (pick) => text(pick, 256)),
  };
  if (verdict === undefined || Object.values(found).includes(null)) {
    return { ok: false };
  }
  const kept = Object.fromEntries(Object.entries(found).filter(([, each]) => each !== undefined));
  return { ok: true, verdict, ...kept };
}

/** `local_model_use`'s answer. A refusal whose code isn't known reads as `unavailable`; an answer that isn't an answer at all is `unavailable` too. */
export function readUse(value: unknown): UseAnswer {
  if (!isRecord(value)) {
    return { ok: false, code: "unavailable" };
  }
  if (value.ok === true) {
    return { ok: true };
  }
  return { ok: false, code: oneOf(USE_REFUSALS, value.code) ?? "unavailable" };
}

/** What `local_model_probe_address` said: the one app at the address, or why not (an answer that doesn't read is `unavailable`). */
export type AddressProbe = { readonly ok: true; readonly app: ProbeApp } | { readonly ok: false; readonly code: AddressFailure };

export function readAddressProbe(value: unknown): AddressProbe {
  if (!isRecord(value)) {
    return { ok: false, code: "unavailable" };
  }
  if (value.ok !== true) {
    return { ok: false, code: oneOf(ADDRESS_FAILURES, value.code) ?? "unavailable" };
  }
  const apps = Array.isArray(value.apps) ? value.apps : [];
  const app = apps.length === 1 ? readProbeApp(apps[0], localKinds) : undefined;
  return app === undefined ? { ok: false, code: "unavailable" } : { ok: true, app };
}

/** `local_model_forget` held. */
export const readForget = (value: unknown): boolean => isRecord(value) && value.ok === true;

/** What the page can ask the model apps on this computer. Where no host answers, each is the answer "none": `undefined` for a probe or a test. */
export interface LocalModelBridge {
  /** Whether this window has a host to ask at all (the desktop app's window). */
  readonly available: boolean;
  probe(): Promise<Probe>;
  /** The app at an address the person typed, with the key it asks for if any. */
  probeAddress(at: TypedApp): Promise<AddressProbe>;
  test(choice: Choice): Promise<TestAnswer>;
  use(choice: Choice): Promise<UseAnswer>;
  forget(): Promise<boolean>;
}

/** An address the person typed here and the key the app asks for, if it does: they go to this computer's commands and nowhere else. */
export interface TypedApp {
  readonly address: string;
  readonly key?: string | undefined;
}

/** A model of an app, the room asked of it and, for an app at a typed address, where it is. */
export interface Choice {
  readonly app: LocalKind;
  readonly model: string;
  readonly context: number;
  readonly at?: TypedApp | undefined;
}

/** The arguments a command takes for a choice: an address and a key only where the person typed them, never an empty one. */
function argsOf(choice: Choice): Readonly<Record<string, unknown>> {
  const at = choice.at;
  return {
    app: choice.app,
    model: choice.model,
    context: choice.context,
    ...(at === undefined ? {} : { address: at.address, ...(at.key === undefined || at.key === "" ? {} : { key: at.key }) }),
  };
}

const argsOfAddress = (at: TypedApp): Readonly<Record<string, unknown>> => ({
  address: at.address,
  ...(at.key === undefined || at.key === "" ? {} : { key: at.key }),
});

/**
 * The bridge over `invoke`, where the window has one. Without it nothing is sent: a probe and a test have no answer, and the choice can't be written.
 * An `invoke` that throws is no answer either.
 */
export function localModelOver(
  invoke: ((command: LocalModelCommand, args: Readonly<Record<string, unknown>>) => Promise<unknown>) | undefined,
): LocalModelBridge {
  const ask = async (command: LocalModelCommand, args: Readonly<Record<string, unknown>> = {}): Promise<unknown> => {
    if (invoke === undefined) {
      return undefined;
    }
    try {
      return await invoke(command, args);
    } catch {
      return undefined;
    }
  };
  return {
    available: invoke !== undefined,
    probe: async () => readProbe(await ask("local_model_probe")),
    probeAddress: async (at) => readAddressProbe(await ask("local_model_probe_address", argsOfAddress(at))),
    test: async (choice) => readTest(await ask("local_model_test", argsOf(choice))),
    use: async (choice) => readUse(await ask("local_model_use", argsOf(choice))),
    forget: async () => readForget(await ask("local_model_forget")),
  };
}
