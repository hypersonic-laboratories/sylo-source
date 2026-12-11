// The person's own model on your Sylo's side (client protocol, rules 900 to 909 and 927 to 930): one record, sealed to `core`, which names whose model answers
// (Sylo's or the person's through an API key) and holds a connection for each provider the person gave a key to, each with its model and its key. A full device checks a key
// with `model_key_check` and sets the choice whole with `model_set` at the version it read; your Sylo keeps it at the next version and tells every connection
// the choice, never the key. The key reaches this object once, over the device's own connection, and is opened only in this object, for the call that uses
// it; it is in no frame, no log, no error, no copy at the backend, and no other record.
//
// Storage holds the record sealed, and beside it in the clear only its version, when it was set, the last problem the person's model had (its kind,
// when, and whether Sylo's model answered in its place), and for each connection how it stands and when it last went through, which the Settings page says
// in a sentence and which hold no word of theirs. Logs hold the
// version, a provider's name, codes and which switches are on, never a key, a tail or a provider's words.

import type { ServerFrame } from "@sylo/protocol/client/frames";
import {
  CHATGPT_CODE_URL,
  DEFAULT_MODEL_FALLBACK,
  keyTail,
  type LinkReason,
  type LinkRoute,
  LOCAL_APP_NAMES,
  type LocalChoice,
  MODEL_STATE_LINES,
  type ModelChoice,
  type ModelCode,
  type ModelConnection,
  type ModelKeyCheckFrame,
  type ModelLinkCancelFrame,
  type ModelLinkFrame,
  type ModelLinkGiveFrame,
  type ModelLinkStartFrame,
  type ModelProblem,
  type ModelProblemKind,
  type ModelProvider,
  type ModelRecord,
  type ModelResultFrame,
  type ModelSetFrame,
  type ModelSettingsFrame,
  type ModelState,
  modelProviders,
  modelRecordSchema,
  modelStateOf,
  type SavedConnection,
} from "@sylo/protocol/client/model";
import { type Log, logEvent } from "./log.ts";
import { ChatGptLink, type LinkEnd, type LinkView } from "./model/chatgpt-link.ts";
import { chooseModel, discoverPlan, type PlanModel, probeCall } from "./model/chatgpt-plan.ts";
import type { OwnLink, OwnModel, OwnOutcome } from "./model/config.ts";
import { type KeyCheck, listModels, publicList, tryModel } from "./model/own-check.ts";
import { chatUrl, kindOfCode, PROVIDER_NAMES } from "./model/providers.ts";
import type { FetchFn } from "./model/request.ts";
import { proactiveWords } from "./proactive-words.ts";
import type { RecordContext } from "./sealed-store.ts";
import type { SyloKeys } from "./sylo-keys.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS own_model (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    version INTEGER NOT NULL,
    at INTEGER NOT NULL,
    use_key INTEGER NOT NULL DEFAULT 0,
    fallback INTEGER NOT NULL DEFAULT 1,
    problem TEXT,
    problem_at INTEGER,
    problem_fell INTEGER,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS own_connection (
    provider TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    state_at INTEGER NOT NULL,
    last_ok INTEGER
  );
`;

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const OWN_MODEL_TABLES = ["own_model", "own_connection", "own_link"] as const;
/** The model a ChatGPT sign-in answers with until the person picks one (rule 942): the plan's general model. */
export const CHATGPT_MODEL = "gpt-6.1-sol";

/** How many `model_set` and how many `model_key_check` a person may send in any 60 seconds (rule 905). */
const SETS_PER_MINUTE = 20;
const CHECKS_PER_MINUTE = 10;
/** How long a list a key got is believed, and how many keys' lists are kept (rule 904): in this object's memory only. */
const LIST_FRESH_MS = 5 * 60_000;
const LISTS_KEPT = 10;
/** How often a call that goes through writes "last worked" for its connection (rule 927): not once a call. */
const LAST_OK_REFRESH_MS = 5 * 60_000;
/** How long a problem of the person's model is believed before another try is allowed. */
const PROBLEM_FRESH_MS = 30 * 60_000;
// The same problem again refreshes its time at most this often, so a failing loop is not a stream of writes.
const PROBLEM_REFRESH_MS = 60_000;
/** How long the models a plan serves are believed, and how soon a list that could not be had is asked for again: in this object's memory only. */
const PLAN_FRESH_MS = 10 * 60_000;
const PLAN_RETRY_MS = 60_000;
const PLAN_RETRY_MAX_MS = 30 * 60_000;
/** The least time between two probes of the plan after a failure, so a failing loop is not a stream of calls on the person's plan. */
const PROBE_GAP_MS = 5 * 60_000;
/** The model ids the app shows as "the best one on your plan" (`modelIsPicked` there): no id of ChatGPT's, so they are resolved from the plan's list on each call. */
const PICKED = /^(auto|default|best|plan)$/i;
/** The record's id: one a person, so a fixed word, never content. */
const RECORD_ID = "model-settings";

export type OwnModelKeys = Pick<SyloKeys, "holds" | "seal" | "open">;

export interface OwnModelHost {
  readonly storage: DurableObjectStorage;
  readonly keys: OwnModelKeys;
  readonly log?: Log;
  /** The providers this deployment can reach (`MODEL_OWN_PROVIDERS`, and ChatGPT where `linkRoute` names a route). */
  readonly offered: () => readonly ModelProvider[];
  /** How this deployment signs a person in to ChatGPT (rule 940), or undefined where it does not. */
  readonly linkRoute?: () => LinkRoute | undefined;
  /** Whether a sign-in by device code may start: not yet in any deployment, as chatgpt.com refuses calls from a Worker; only the tests open it. */
  readonly codeSignInOpen?: () => boolean;
  readonly fetch?: FetchFn;
  now(): number;
  broadcast(frame: ServerFrame): void;
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  /** The devices are asked for a session: a set came while no keys were held. */
  rekey(): void;
  /** Says one line in the chat, in Sylo's own voice, outside any turn (rule 925). Never throws. */
  say(text: string): void;
  /** The language the person set their app to (lab only), which the lines said in the chat follow; none says them in English. */
  language?(): string | undefined;
}

type Chosen = ModelRecord;
const recordSchema = modelRecordSchema;

/** The choice as kept, or why it can't be read now. */
export type ReadChoice =
  | { readonly state: "set"; readonly version: number; readonly at: number; readonly record: Chosen }
  | { readonly state: "default" }
  | { readonly state: "unavailable"; readonly version: number };

function context(version: number): RecordContext {
  return { use: "record", scope: "core", kind: "model-settings", id: RECORD_ID, version };
}

export class OwnModelDesk {
  readonly #host: OwnModelHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;
  readonly #send: FetchFn;
  #sets: number[] = [];
  #checks: number[] = [];
  /** The lists a key got lately, by provider and a hash of the key (never the key): memory only, dropped with the keys. */
  readonly #lists = new Map<string, { readonly at: number; readonly models: readonly ModelChoice[]; readonly limits?: ReadonlyMap<string, number> }>();
  /** The record as opened, for the version it was opened at: in this object's memory only, dropped when the keys go. */
  #opened: { readonly version: number; readonly record: Chosen } | undefined;
  /** The person's ChatGPT sign-in (rules 941 to 943), its own sealed row. */
  readonly #link: ChatGptLink;
  /** When the ChatGPT plan's limit resets, when ChatGPT said (rule 944): memory only, since a limit is short and a call finds it again. */
  #resetAt: number | undefined;
  /** The models the person's plan serves, as last asked (`chatgpt-plan.ts`), and when a list last could not be had: memory only, dropped with the keys. */
  #served: { readonly at: number; readonly models: readonly PlanModel[] } | undefined;
  #servedFailedAt: number | undefined;
  /** How many asks in a row could not be had, which lengthens the wait before the next. */
  #servedFailures = 0;
  /** Bumped whenever what was asked of a plan is dropped, so an ask that began before does not put its answer back. */
  #planGeneration = 0;
  /** The sign-ins whose first check is running, by the op that made them, so a cancel that comes meanwhile is heard. */
  readonly #checking = new Map<string, { cancelled: boolean; signIn: number }>();
  #servedAsking: Promise<readonly PlanModel[] | undefined> | undefined;
  /** When the plan was last probed after a failure: memory only. */
  #probedAt: number | undefined;
  /** The names the plan gave its models, kept past a list that no longer holds one, so a model it stopped serving can still be named to the person. */
  readonly #names = new Map<string, string>();

  constructor(host: OwnModelHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#send = host.fetch ?? ((url, init) => fetch(url, init));
    this.#sql.exec(SCHEMA);
    this.#link = new ChatGptLink({ storage: host.storage, keys: host.keys, fetch: this.#send, now: () => host.now() });
    // Whether this episode of the person's model failing has been told in the chat (rule 925): a column an older table lacks.
    try {
      this.#sql.exec("ALTER TABLE own_model ADD COLUMN noticed INTEGER NOT NULL DEFAULT 0");
    } catch {
      // It is there already.
    }
  }

  /** The choice as kept: Sylo's model until a device sets any, or unavailable while the keys that open it aren't held. */
  read(): ReadChoice {
    const row = this.#sql.exec("SELECT version, at, sealed FROM own_model WHERE slot = 1").toArray()[0];
    if (row === undefined) {
      return { state: "default" };
    }
    const version = Number(row.version);
    if (!this.#host.keys.holds("core") || !(row.sealed instanceof ArrayBuffer)) {
      this.#opened = undefined;
      return { state: "unavailable", version };
    }
    if (this.#opened?.version === version) {
      return { state: "set", version, at: Number(row.at), record: this.#opened.record };
    }
    try {
      const opened = JSON.parse(new TextDecoder().decode(this.#host.keys.open(context(version), new Uint8Array(row.sealed))));
      const parsed = recordSchema.safeParse(opened);
      if (!parsed.success) {
        return { state: "unavailable", version };
      }
      this.#opened = { version, record: parsed.data };
      return { state: "set", version, at: Number(row.at), record: parsed.data };
    } catch {
      return { state: "unavailable", version };
    }
  }

  /**
   * The person's own model for a call, or undefined when they use Sylo's, when it can't be read (the keys aren't held) or none is chosen. The key is in
   * the value only for the call that builds a request from it.
   */
  current(): OwnModel | undefined {
    const read = this.read();
    if (read.state !== "set" || read.record.use !== "key") {
      return undefined;
    }
    const answering = answeringOf(read.record);
    if (answering === undefined) {
      return undefined;
    }
    if (!this.#host.offered().includes(answering.provider)) {
      // Sylo's model answers in its place only for a person who allows it (rule 924); else the call fails, with their words going nowhere, and no key goes with it.
      return read.record.fallback
        ? undefined
        : { provider: answering.provider, apiKey: "", model: answering.model, fallback: false, unoffered: true, onOutcome: (outcome) => this.outcome(outcome) };
    }
    const { provider, apiKey, model, maxOutput } = answering;
    if (provider === "chatgpt") {
      // No key: the sign-in's token, refreshed here when it is about to run out (rule 943). A call while signed out fails as `signed_out` before anything is sent.
      return { provider, apiKey: "signed-in", model, fallback: read.record.fallback, link: this.#ownLink(), onOutcome: (outcome) => this.outcome(outcome) };
    }
    if (provider === "local") {
      // No key and no address (rule 1070): the app and the room, and the computer's keeper reaches the rest. A record without them is not one this version writes.
      return answering.local === undefined
        ? undefined
        : { provider, apiKey: "local-model", model, fallback: read.record.fallback, local: answering.local, onOutcome: (outcome) => this.outcome(outcome) };
    }
    return { provider, apiKey: apiKey ?? "", model, fallback: read.record.fallback, maxOutput, onOutcome: (outcome) => this.outcome(outcome) };
  }

  /** A call's view of the ChatGPT sign-in (rule 943): the address its route names, its token and where a plan limit is noted. */
  #ownLink(): OwnLink {
    return {
      url: chatUrl("chatgpt", this.#link.route()),
      token: (force) => this.#link.token(force),
      headers: this.#link.extraHeaders(),
      noteLimit: (resetAt) => {
        this.#resetAt = resetAt;
      },
      served: (model, quiet) => this.#serving(model, quiet),
    };
  }

  /**
   * The models the person's plan serves, asked of ChatGPT at most every `PLAN_FRESH_MS` (a call at once on the same list waits on one ask), or undefined when
   * the list could not be had: then the connection's own model stands, and ChatGPT is asked again after `PLAN_RETRY_MS`.
   */
  async #planModels(force: boolean): Promise<readonly PlanModel[] | undefined> {
    const now = this.#host.now();
    if (!force && this.#served !== undefined && now - this.#served.at < PLAN_FRESH_MS) {
      return this.#served.models;
    }
    if (!force && this.#servedFailedAt !== undefined && now - this.#servedFailedAt < Math.min(PLAN_RETRY_MS * 2 ** this.#servedFailures, PLAN_RETRY_MAX_MS)) {
      return undefined;
    }
    if (this.#servedAsking === undefined) {
      // Cleared only by its own ask: a forgotten plan's old ask may end after a newer one began.
      const asking: Promise<readonly PlanModel[] | undefined> = this.#askPlan().finally(() => {
        if (this.#servedAsking === asking) {
          this.#servedAsking = undefined;
        }
      });
      this.#servedAsking = asking;
    }
    return this.#servedAsking;
  }

  async #askPlan(): Promise<readonly PlanModel[] | undefined> {
    // Only the `code` route's Codex backend lists what a plan serves; the other route has no such list to ask.
    if (this.#link.route() !== "code") {
      return undefined;
    }
    const generation = this.#planGeneration;
    const answer = await discoverPlan(this.#send, this.#ownLink());
    if (generation !== this.#planGeneration) {
      // The keys went, ChatGPT was removed or another sign-in was made while it was asked: the answer is of a sign-in that is gone.
      return undefined;
    }
    const now = this.#host.now();
    if (!answer.ok) {
      this.#servedFailedAt = now;
      this.#servedFailures += 1;
      this.#log("model.own", {
        outcome: "plan_list",
        ok: false,
        ...(answer.status === undefined ? {} : { status: answer.status }),
        ...(answer.kind === undefined ? {} : { kind: answer.kind }),
        ...(answer.code === undefined ? {} : { code: answer.code }),
      });
      return undefined;
    }
    this.#served = { at: now, models: answer.models };
    this.#servedFailedAt = undefined;
    this.#servedFailures = 0;
    for (const one of answer.models) {
      this.#names.set(one.id, one.name);
    }
    return answer.models;
  }

  /**
   * The model a call on the plan runs (`OwnLink.served`): the connection's while the plan serves it. One it does not serve is replaced by one it does, the
   * connection is moved to that one so the next call starts there, and the person is told once, here, since a model the plan does not serve would have failed
   * every message. "The best one on your plan" (`auto`) is resolved on each call and moves nothing. Never throws.
   */
  async #serving(model: string, quiet: boolean): Promise<string> {
    try {
      const listed = await this.#planModels(false);
      if (listed === undefined || listed.length === 0) {
        return model;
      }
      const picked = PICKED.test(model.trim());
      const choice = chooseModel(listed, picked ? "" : model);
      if (choice.kept && !picked) {
        return model;
      }
      if (!picked && !quiet) {
        this.#moveTo(model, choice.model, this.#modelName(model), choice.name);
      }
      return choice.model;
    } catch {
      return model;
    }
  }

  /** A model's name as the plan gave it, else its id. */
  #modelName(id: string): string {
    return this.#names.get(id) ?? id;
  }

  /** Moves the ChatGPT connection from a model its plan does not serve to one it does, and says so once in the chat: a model that fails every message is no choice. */
  #moveTo(from: string, to: string, fromName: string, toName: string): void {
    const read = this.read();
    if (read.state !== "set" || read.record.use !== "key") {
      return;
    }
    const held = read.record;
    const connection = held.connections.find((saved) => saved.provider === "chatgpt");
    if (connection === undefined || connection.model !== from) {
      return;
    }
    const connections = held.connections.map((saved) => (saved.provider === "chatgpt" ? { ...saved, model: to } : saved));
    if (this.#commit(read.version + 1, this.#host.now(), { ...held, connections }, held, undefined)) {
      this.#log("model.own", { outcome: "model_moved", provider: "chatgpt", from, to });
      this.#host.say(swapLine(fromName, toName, this.#host.language?.()));
    }
  }

  /** The route a frame names: this deployment's, where it offers ChatGPT. */
  #route(): LinkRoute | undefined {
    return this.#host.offered().includes("chatgpt") ? (this.#host.linkRoute?.() ?? "local") : undefined;
  }

  /**
   * How the person's own model stands, read from the clear columns alone, so it can be asked with no keys held (a routine's occurrence is judged
   * before anything is released): none when Sylo's model answers, else whether theirs had a problem in the last `PROBLEM_FRESH_MS` and whether the
   * fallback is on. A problem older than that is tried again, since a topped-up account clears it only by answering.
   */
  standing(): { readonly fallback: boolean; readonly problem: boolean } | undefined {
    const row = this.#sql.exec("SELECT use_key, fallback, problem, problem_at FROM own_model WHERE slot = 1").toArray()[0];
    if (row === undefined || Number(row.use_key) !== 1) {
      return undefined;
    }
    const fresh = typeof row.problem === "string" && row.problem_at !== null && Number(row.problem_at) > this.#host.now() - PROBLEM_FRESH_MS;
    return { fallback: Number(row.fallback) === 1, problem: fresh };
  }

  /**
   * Which model answers a reply now, as a fact in words the model can say as they are ("ChatGPT’s GPT-6.1 Sol via your Plus plan", "Sylo’s default model"):
   * the person's own while it answers, Sylo's when they use it or while theirs is in trouble and Sylo's answers in its place. Content-free and read from this
   * object's own record, so what is said is what is true, and nothing in a prompt has to guess it.
   */
  answeredBy(): { readonly provider: string; readonly model: string; readonly line: string } {
    const sylo = { provider: "sylo", model: "default", line: "Sylo’s default model" } as const;
    const read = this.read();
    if (read.state !== "set" || read.record.use !== "key") {
      return sylo;
    }
    const answering = answeringOf(read.record);
    if (answering === undefined) {
      return sylo;
    }
    const stands = this.standing();
    if (!this.#host.offered().includes(answering.provider) || (stands?.problem === true && stands.fallback)) {
      return sylo;
    }
    if (answering.provider === "chatgpt") {
      const listed = this.#served?.models ?? [];
      const id = PICKED.test(answering.model.trim()) && listed.length > 0 ? chooseModel(listed, "").model : answering.model;
      const name = this.#modelName(id);
      const plan = this.#link.view()?.plan;
      return { provider: "chatgpt", model: id, line: `ChatGPT’s ${name} via your ${plan === undefined ? "ChatGPT plan" : `${plan} plan`}` };
    }
    if (answering.provider === "local" && answering.local !== undefined) {
      return { provider: "local", model: answering.model, line: `${answering.model} running in ${LOCAL_APP_NAMES[answering.local.app]} on your computer` };
    }
    return { provider: answering.provider, model: answering.model, line: `${nameOf(answering.provider)}’s ${answering.model}` };
  }

  /** The `model_settings` frame (rule 901), for the sync and each change. */
  frame(): ModelSettingsFrame {
    const offered = [...this.#host.offered()];
    const route = this.#route();
    const linked = route === undefined ? {} : { linkRoute: route };
    const read = this.read();
    switch (read.state) {
      case "default":
        return {
          type: "model_settings",
          version: 0,
          use: "sylo",
          fallback: DEFAULT_MODEL_FALLBACK,
          connections: this.#connections(undefined),
          offered,
          ...linked,
        };
      case "unavailable":
        return { type: "model_settings", version: read.version, unavailable: true, offered, ...linked };
      case "set": {
        const { record } = read;
        const { use } = record;
        const problem = this.#problem();
        // The members of the first minors speak of the one chosen last; `connections` (from 104) lists them all.
        const selected = record.connections.find((saved) => saved.provider === record.selected);
        return {
          type: "model_settings",
          version: read.version,
          at: read.at,
          use,
          ...(selected === undefined
            ? {}
            : {
                provider: selected.provider,
                ...(selected.apiKey === undefined ? {} : { tail: keyTail(selected.apiKey) }),
                model: selected.model,
                ...(selected.local === undefined ? {} : { local: selected.local }),
              }),
          fallback: record.fallback,
          ...(problem === undefined || record.use !== "key" ? {} : { problem }),
          connections: this.#connections(record),
          offered,
          ...linked,
        };
      }
    }
  }

  /** The rows a screen shows (rule 927): Sylo's model, then each saved connection, with how it stands. */
  #connections(record: Chosen | undefined): ModelConnection[] {
    const rows = new Map<string, { readonly state: ModelState; readonly lastOk: number | undefined }>();
    for (const row of this.#sql.exec("SELECT provider, state, last_ok FROM own_connection").toArray()) {
      rows.set(String(row.provider), { state: row.state as ModelState, lastOk: row.last_ok === null ? undefined : Number(row.last_ok) });
    }
    const offered = this.#host.offered();
    const chosen = record?.use === "key" ? answeringOf(record) : undefined;
    // A chosen provider the deployment no longer offers answers nothing: Sylo's model does when they allow the fallback; else the turn fails and the row stays theirs.
    const answering = chosen !== undefined && !offered.includes(chosen.provider) && record?.fallback === true ? undefined : chosen;
    const sylo: ModelConnection = {
      provider: "sylo",
      name: "Sylo",
      model: "Default",
      state: "ok",
      line: MODEL_STATE_LINES.ok,
      answering: answering === undefined,
    };
    // Not offered here, a connection cannot be called whatever it last met (rule 927).
    const saved = (record?.connections ?? []).map((connection) =>
      this.#row(connection, rows.get(connection.provider), offered.includes(connection.provider), answering?.provider === connection.provider),
    );
    return [sylo, ...saved];
  }

  /** One saved connection's row (rule 927); a ChatGPT one has its account and plan and no tail (rule 942). */
  #row(
    connection: SavedConnection,
    row: { readonly state: ModelState; readonly lastOk: number | undefined } | undefined,
    offered: boolean,
    answering: boolean,
  ): ModelConnection {
    const view = connection.provider === "chatgpt" ? this.#link.view() : undefined;
    const state = offered ? standingOf(connection.provider, view, row?.state) : "disconnected";
    return {
      provider: connection.provider,
      name: nameOf(connection.provider),
      model: connection.model,
      ...(connection.apiKey === undefined ? {} : { tail: keyTail(connection.apiKey) }),
      ...(connection.local === undefined ? {} : { app: connection.local.app }),
      state,
      line: MODEL_STATE_LINES[state],
      ...(row?.lastOk === undefined ? {} : { lastOk: row.lastOk }),
      answering,
      ...this.#linkMembers(view, state),
    };
  }

  /** What a ChatGPT row adds (rules 942 and 944): the masked account, the plan, and with a plan limit its reset time when ChatGPT said one. */
  #linkMembers(view: LinkView | undefined, state: ModelState): Pick<ModelConnection, "account" | "plan" | "resetAt"> {
    if (view === undefined) {
      return {};
    }
    return {
      ...(view.account === undefined ? {} : { account: view.account }),
      ...(view.plan === undefined ? {} : { plan: view.plan }),
      ...(state === "plan_limit" && this.#resetAt !== undefined ? { resetAt: this.#resetAt } : {}),
    };
  }

  /**
   * Notes how a connection stands (rule 927): `ok` also says when it last went through (written at most every `LAST_OK_REFRESH_MS`). Tells every
   * connection when the state changes and `tell` is set; true when it did.
   */
  #mark(provider: string, state: ModelState, tell: boolean): boolean {
    const now = this.#host.now();
    const row = this.#sql.exec("SELECT state, last_ok FROM own_connection WHERE provider = ?", provider).toArray()[0];
    const changed = row === undefined ? state !== "ok" : row.state !== state;
    const lastOk = row?.last_ok === null || row === undefined ? null : Number(row.last_ok);
    if (!changed && (state !== "ok" || (lastOk !== null && now - lastOk < LAST_OK_REFRESH_MS))) {
      return false;
    }
    this.#sql.exec(
      `INSERT INTO own_connection (provider, state, state_at, last_ok) VALUES (?, ?, ?, ?)
       ON CONFLICT (provider) DO UPDATE SET state = excluded.state, state_at = excluded.state_at, last_ok = excluded.last_ok`,
      provider,
      state,
      now,
      state === "ok" ? now : lastOk,
    );
    if (changed && tell) {
      this.#host.broadcast(this.frame());
    }
    return changed;
  }

  #problem(): ModelProblem | undefined {
    const row = this.#sql.exec("SELECT problem, problem_at, problem_fell FROM own_model WHERE slot = 1").toArray()[0];
    if (row === undefined || typeof row.problem !== "string" || row.problem_at === null) {
      return undefined;
    }
    const kind = row.problem as ModelProblemKind;
    const reset = kind === "plan_limit" && this.#resetAt !== undefined && this.#resetAt > this.#host.now() ? { resetAt: this.#resetAt } : {};
    return { kind, at: Number(row.problem_at), fellBack: Number(row.problem_fell) === 1, ...reset };
  }

  /**
   * What a call on the person's own model came to (rule 903): a problem is kept, with whether Sylo's model answered in its place, and told to every
   * connection once when it changes; a call that went through clears one. Never writes for a call that changes nothing. An episode, from the first
   * failure to the next call that goes through, says so in the chat once, when Sylo's model takes over, and a quiet line says theirs is back (rule 925).
   */
  outcome(outcome: OwnOutcome): void {
    if (outcome.problem === undefined) {
      if (outcome.ok) {
        this.#answered(outcome.provider);
      }
      return;
    }
    const held = this.#problem();
    const moved = this.#mark(outcome.provider, modelStateOf(outcome.problem), false);
    if (outcome.background === true && held !== undefined) {
      // A background call fails quietly (rule 924): the episode a reply opened keeps its kind and whether Sylo's model answered; only the time is kept current.
      this.#refreshProblem(held);
      if (moved) {
        this.#host.broadcast(this.frame());
      }
      return;
    }
    if (held?.kind === outcome.problem && held.fellBack === outcome.fellBack) {
      // The same problem again keeps the problem current (a routine is skipped while it is) without telling the devices a second time.
      this.#refreshProblem(held);
      return;
    }
    this.#openEpisode({ ...outcome, problem: outcome.problem });
  }

  /** A problem that is new, or a kind that changed: kept, told to the devices, said once in the chat when Sylo's model took over, and looked at (`#recheck`). */
  #openEpisode(outcome: OwnOutcome & { readonly problem: ModelProblemKind }): void {
    // Told in the chat once an episode, when Sylo's model answers in place of theirs: a call that fails with nothing to take over is told by its own turn.
    // A kind that changes inside an episode is the same episode: nothing more is said.
    const tell = outcome.fellBack && !this.#noticed();
    this.#sql.exec(
      "UPDATE own_model SET problem = ?, problem_at = ?, problem_fell = ?, noticed = ? WHERE slot = 1",
      outcome.problem,
      this.#host.now(),
      outcome.fellBack ? 1 : 0,
      tell || this.#noticed() ? 1 : 0,
    );
    this.#log("model.own", {
      outcome: "problem",
      kind: outcome.problem,
      provider: outcome.provider,
      fell_back: outcome.fellBack,
      told: tell,
      ...(outcome.status === undefined ? {} : { status: outcome.status }),
    });
    this.#host.broadcast(this.frame());
    if (tell) {
      this.#host.say(fallbackLine(outcome.provider, outcome.problem, this.#chosenModel(outcome.provider), this.#host.language?.()));
    }
    if (outcome.provider === "chatgpt" && outcome.background !== true) {
      this.#recheck();
    }
  }

  /** The model the connection for `provider` holds now, when the record is readable. */
  #chosenModel(provider: string): string | undefined {
    const read = this.read();
    return read.state === "set" ? read.record.connections.find((saved) => saved.provider === provider)?.model : undefined;
  }

  /**
   * After a failure on the plan, one look at what ChatGPT says now (`#checkPlan`), at most every `PROBE_GAP_MS`, so the row and the log tell the door that turned
   * the call away, and a model the plan has since stopped serving is replaced before the next message. A pass changes nothing: only a reply that went through
   * ends an episode (rule 925), or one that flaps would be told in the chat again and again.
   */
  #recheck(): void {
    const now = this.#host.now();
    if (this.#probedAt !== undefined && now - this.#probedAt < PROBE_GAP_MS) {
      return;
    }
    this.#probedAt = now;
    const wanted = this.#chosenModel("chatgpt");
    if (wanted === undefined || !this.#link.holds()) {
      return;
    }
    void this.#checkPlan("after_failure", wanted)
      .then((checked) => {
        if (checked.state !== "ok") {
          this.#mark("chatgpt", checked.state, true);
        }
        if (checked.model !== wanted && !PICKED.test(wanted.trim())) {
          this.#moveTo(wanted, checked.model, this.#modelName(wanted), this.#modelName(checked.model));
        }
      })
      .catch(() => undefined);
  }

  #refreshProblem(held: ModelProblem): void {
    if (this.#host.now() - held.at >= PROBLEM_REFRESH_MS) {
      this.#sql.exec("UPDATE own_model SET problem_at = ? WHERE slot = 1", this.#host.now());
    }
  }

  /** A call went through: the connection is well and says when it last was; an episode that was held ends (rule 925). */
  #answered(provider: string): void {
    const held = this.#problem();
    const changed = this.#mark(provider, "ok", held === undefined);
    if (held !== undefined) {
      this.#recovered(provider);
    } else if (changed) {
      this.#log("model.own", { outcome: "state", provider, state: "ok" });
    }
  }

  /** Their model answered after a problem: the episode ends, and one quiet line says so if the episode was told. */
  #recovered(provider: string): void {
    const told = this.#noticed();
    this.#sql.exec("UPDATE own_model SET problem = NULL, problem_at = NULL, problem_fell = NULL, noticed = 0 WHERE slot = 1");
    this.#host.broadcast(this.frame());
    if (told) {
      this.#host.say(recoveryLine(provider, this.#host.language?.()));
    }
  }

  #noticed(): boolean {
    const row = this.#sql.exec("SELECT noticed FROM own_model WHERE slot = 1").toArray()[0];
    return row !== undefined && Number(row.noticed) === 1;
  }

  /**
   * The models a key can run (rule 904): the provider's own list for the key, kept for `LIST_FRESH_MS` under the provider and a hash of the key, in this
   * object's memory alone. A list the public catalogue stood in for is not kept, so the next ask tries the provider again.
   */
  async #list(provider: ModelProvider, apiKey: string): Promise<KeyCheck> {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(apiKey));
    const id = `${provider}:${[...new Uint8Array(bytes).slice(0, 12)].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`;
    const now = this.#host.now();
    const hit = this.#lists.get(id);
    if (hit !== undefined && now - hit.at < LIST_FRESH_MS) {
      return { ok: true, models: hit.models, source: "live", ...(hit.limits === undefined ? {} : { limits: hit.limits }) };
    }
    const listed = await listModels(this.#send, provider, apiKey);
    if (listed.ok && listed.source === "live") {
      this.#lists.delete(id);
      this.#lists.set(id, { at: now, models: listed.models, ...(listed.limits === undefined ? {} : { limits: listed.limits }) });
      for (const old of [...this.#lists.keys()].slice(0, Math.max(0, this.#lists.size - LISTS_KEPT))) {
        this.#lists.delete(old);
      }
    }
    return listed;
  }

  /** A device's `model_key_check` (rule 904): the models the key can run, or why it is not taken. Without a key it asks with the stored one. Keeps nothing. */
  async check(socket: WebSocket, frame: ModelKeyCheckFrame): Promise<void> {
    const answer = (result: Omit<ModelResultFrame, "type" | "opId">): void => {
      this.#host.sendTo(socket, { type: "model_result", opId: frame.opId, ...result });
      this.#log("model.own", {
        outcome: "checked",
        provider: frame.provider,
        ...(result.code === undefined ? {} : { code: result.code }),
        ...(result.source === undefined ? {} : { source: result.source }),
      });
    };
    const now = this.#host.now();
    this.#checks = [...this.#checks.filter((at) => at > now - 60_000), now];
    if (this.#checks.length > CHECKS_PER_MINUTE) {
      answer({ outcome: "refused", code: "busy" });
      return;
    }
    if (!this.#host.offered().includes(frame.provider)) {
      answer({ outcome: "refused", code: "unavailable" });
      return;
    }
    if (frame.provider === "local") {
      // The computer tests its own model (rule 1070); the frame's schema refuses this, and a check from here would only ask a provider that is no address.
      answer({ outcome: "refused", code: "unavailable" });
      return;
    }
    if (frame.provider === "chatgpt") {
      // A plan has no key to check (rule 942): what it runs is the plan's, and only a kept sign-in can say.
      answer(this.#link.holds() ? { outcome: "done", models: [{ id: CHATGPT_MODEL, recommended: true }] } : { outcome: "refused", code: "not_linked" });
      return;
    }
    const stored = this.#storedKey(frame.provider);
    const apiKey = frame.apiKey ?? stored;
    if (apiKey === undefined && frame.apiKey === undefined && this.#lockedWithConnection(frame.provider)) {
      // The provider has a connection but the keys that open it are not held (rule 904): the list with its key cannot be had until a device opens a session, and
      // the public list would say "may be out of date" of a connection that is well. The devices are asked for a session, as a `model_set` does.
      this.#host.rekey();
      answer({ outcome: "refused", code: "no_keys" });
      return;
    }
    if (apiKey === undefined) {
      // Before any key (rule 904): OpenRouter's public list stands for what the provider would say, with the ids the provider itself uses.
      const models = await this.#publicModels(frame.provider);
      answer(models.length > 0 ? { outcome: "done", models: [...models], source: "public" } : { outcome: "refused", code: "provider_down" });
      return;
    }
    const listed = await this.#list(frame.provider, apiKey);
    if (frame.apiKey === undefined) {
      // Asking with the stored key is a real call on the connection: how it stands is noted (rule 927).
      this.#markChecked(frame.provider, listed);
    }
    answer(listed.ok ? { outcome: "done", models: [...listed.models], source: listed.source } : { outcome: "refused", code: listed.code });
  }

  /**
   * What a check with a stored key says of the connection (rule 927). A list that came back, live or from the memory, proves the key is read and nothing of what
   * a call needs (OpenAI lists models for an account with no credit), so it never makes a connection Connected: only a call that goes through does
   * (`#answered`), or a connect. A list that failed says what it met: a key refused or no credit stands at once, a pace or a provider out of reach only when
   * nothing worse stands, since a billing or key trouble a call met is cleared by a call that goes through and by nothing a list says. A refusal that is not the
   * provider's says nothing.
   */
  #markChecked(provider: ModelProvider, listed: KeyCheck): void {
    // A list that came back says nothing of the key; one that a public list stood in for says why the provider's own could not be had.
    const why = troubleOf(listed);
    const kind = why === undefined ? undefined : kindOfCode(why);
    if (kind === undefined) {
      return;
    }
    const state = modelStateOf(kind);
    const standing = this.#sql.exec("SELECT state FROM own_connection WHERE provider = ?", provider).toArray()[0]?.state;
    const sticks = standing === "key_expired" || standing === "billing" || standing === "model_gone";
    if (sticks && state !== "key_expired" && state !== "billing") {
      return;
    }
    this.#mark(provider, state, true);
  }

  /** OpenRouter's public list for one provider, kept five minutes in memory like a key's list; empty when it cannot be had. */
  async #publicModels(provider: ModelProvider): Promise<readonly ModelChoice[]> {
    const id = `public:${provider}`;
    const now = this.#host.now();
    const hit = this.#lists.get(id);
    if (hit !== undefined && now - hit.at < LIST_FRESH_MS) {
      return hit.models;
    }
    const models = await publicList(this.#send, provider);
    if (models.length > 0) {
      this.#lists.delete(id);
      this.#lists.set(id, { at: now, models });
      for (const old of [...this.#lists.keys()].slice(0, Math.max(0, this.#lists.size - LISTS_KEPT))) {
        this.#lists.delete(old);
      }
    }
    return models;
  }

  /** Whether a connection is kept for `provider` that cannot be opened now, because the keys that open the record are not held. Read from the clear rows alone. */
  #lockedWithConnection(provider: ModelProvider): boolean {
    return !this.#host.keys.holds("core") && this.#sql.exec("SELECT 1 FROM own_connection WHERE provider = ?", provider).toArray().length > 0;
  }

  /** The key stored for `provider`, when the choice is readable and holds one for it. */
  #storedKey(provider: ModelProvider): string | undefined {
    const read = this.read();
    return read.state === "set" ? read.record.connections.find((saved) => saved.provider === provider)?.apiKey : undefined;
  }

  /** A device's `model_set` (rule 905), answered on the sender's connection in the spec's order of codes. */
  async set(socket: WebSocket, frame: ModelSetFrame): Promise<void> {
    const answer = (code?: ModelResultFrame["code"], listed?: Pick<ModelResultFrame, "models" | "source">): void => {
      this.#host.sendTo(socket, {
        type: "model_result",
        opId: frame.opId,
        ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code, ...listed }),
      });
      if (code !== undefined) {
        this.#log("model.own", { outcome: "refused", code });
      }
    };
    // The spec's first code: a provider this deployment doesn't offer is unavailable before anything else is asked.
    if (frame.use === "key" && frame.provider !== undefined && !this.#host.offered().includes(frame.provider)) {
      answer("unavailable");
      return;
    }
    if (!this.#host.keys.holds("core")) {
      this.#host.rekey();
      answer("no_keys");
      return;
    }
    const now = this.#host.now();
    this.#sets = [...this.#sets.filter((at) => at > now - 60_000), now];
    if (this.#sets.length > SETS_PER_MINUTE) {
      answer("busy");
      return;
    }
    const read = this.read();
    if (read.state === "unavailable") {
      answer("unavailable");
      return;
    }
    const version = read.state === "default" ? 0 : read.version;
    if (frame.version !== version) {
      this.#host.sendTo(socket, this.frame());
      answer("changed");
      return;
    }
    const held = read.state === "set" ? read.record : undefined;
    const next = await this.#next(frame, held);
    if ("code" in next) {
      answer(next.code, next.listed);
      return;
    }
    // The check took a moment: another device may have set the choice meanwhile, and then this one is stale.
    if (this.#versionNow() !== version) {
      this.#host.sendTo(socket, this.frame());
      answer("changed");
      return;
    }
    if (held !== undefined && sameRecord(held, next.record)) {
      answer();
      return;
    }
    const kept = this.#commit(version + 1, now, next.record, held, next.tried);
    if (kept && !next.record.connections.some((saved) => saved.provider === "chatgpt")) {
      // The connection went: the sign-in goes with it (rule 942).
      this.#link.forget();
      this.#forgetPlan();
    }
    answer(kept ? undefined : "refused");
  }

  /** A device's `model_link_start` (rule 941): a device code where the route is `code`, then a wait on it here; refused where the route is `local`. */
  async linkStart(socket: WebSocket, frame: ModelLinkStartFrame): Promise<void> {
    const tell = (link: Omit<ModelLinkFrame, "type" | "opId" | "provider">): void => {
      this.#host.sendTo(socket, { type: "model_link", opId: frame.opId, provider: "chatgpt", ...link } as ModelLinkFrame);
    };
    const refused = this.#linkRefusal();
    if (refused !== undefined || this.#route() !== "code" || this.#host.codeSignInOpen?.() !== true) {
      tell({ step: "failed", reason: refused ?? "unavailable" });
      return;
    }
    const started = await this.#link.startCode(frame.opId, (end) => {
      this.#log("model.own", { outcome: "link", route: "code", ok: end.ok, ...(end.ok ? {} : { reason: end.reason }) });
      void this.#finishLink(frame.opId, end, tell);
    });
    if (typeof started === "string") {
      tell({ step: "failed", reason: started });
      return;
    }
    tell({ step: "code", code: started.code, url: CHATGPT_CODE_URL, expiresAt: started.expiresAt });
  }

  /** A device's `model_link_give` (rule 942): a sign-in it ran on its own loopback address, checked, then kept. Its tokens are never logged. */
  async linkGive(socket: WebSocket, frame: ModelLinkGiveFrame): Promise<void> {
    const tell = (link: Omit<ModelLinkFrame, "type" | "opId" | "provider">): void => {
      this.#host.sendTo(socket, { type: "model_link", opId: frame.opId, provider: "chatgpt", ...link } as ModelLinkFrame);
    };
    const refused = this.#linkRefusal();
    if (refused !== undefined || this.#route() !== "local") {
      tell({ step: "failed", reason: refused ?? "unavailable" });
      return;
    }
    const { clientId, accessToken, refreshToken, scope } = frame;
    const end = await this.#link.give({
      clientId,
      accessToken,
      refreshToken,
      scope,
      ...(frame.idToken === undefined ? {} : { idToken: frame.idToken }),
      ...(frame.expiresIn === undefined ? {} : { expiresIn: frame.expiresIn }),
    });
    this.#log("model.own", { outcome: "link", route: "local", ok: end.ok, ...(end.ok ? {} : { reason: end.reason }) });
    await this.#finishLink(frame.opId, end, tell);
  }

  /**
   * A sign-in ended (rules 941 and 942). One that was kept is asked once whether a reply can be had through it (a models list, then one tiny call), before the
   * device is told `done`: the row reads Connected because ChatGPT answered, not because a token exists. Only ChatGPT's own code for a plan that doesn't
   * include this ends the sign-in as the plan's refusal does; any other refusal keeps the tokens with its trouble on the row, since a guess must not cost the
   * person a working sign-in (the old refresh token is already revoked). A cancel that comes during the check, or another sign-in made meanwhile, is heard: the
   * connection is not made for a sign-in the person stopped.
   */
  async #finishLink(opId: string, end: LinkEnd, tell: (link: Omit<ModelLinkFrame, "type" | "opId" | "provider">) => void): Promise<void> {
    if (!end.ok) {
      tell({ step: "failed", reason: end.reason });
      return;
    }
    const signIn = this.#link.signIns;
    this.#forgetPlan();
    const heard = { cancelled: false as boolean, signIn };
    this.#checking.set(opId, heard);
    let checked: PlanCheck;
    try {
      checked = await this.#checkPlan("connect", this.#savedModel());
    } catch {
      // A check that could not be made is no pass: the row does not read Connected on a token alone.
      checked = { model: this.#savedModel(), state: "disconnected" };
    } finally {
      this.#checking.delete(opId);
    }
    if (heard.cancelled) {
      return;
    }
    if (this.#link.signIns !== signIn || !this.#link.holds()) {
      tell({ step: "failed", reason: this.#link.signIns !== signIn ? "cancelled" : "unavailable" });
      return;
    }
    const refused = this.#refusedSignIn(checked);
    if (refused !== undefined) {
      this.#link.forget();
      this.#forgetPlan();
      tell({ step: "failed", reason: refused });
      return;
    }
    tell({ step: "done" });
    this.#linked(checked);
  }

  /** Why a check ends the sign-in it was made for: ChatGPT's own code for a plan without this, or a token it will not take for a reply even refreshed. */
  #refusedSignIn(checked: PlanCheck): LinkReason | undefined {
    if (checked.code === "subscription_sharing_user_not_eligible") {
      return "not_eligible";
    }
    return checked.state === "signed_out" ? "bad_sign_in" : undefined;
  }

  /** The model the ChatGPT connection holds now, or the plan's general one before it has any. */
  #savedModel(): string {
    const read = this.read();
    return (read.state === "set" ? read.record.connections.find((saved) => saved.provider === "chatgpt")?.model : undefined) ?? CHATGPT_MODEL;
  }

  /**
   * One real check of the person's plan (`chatgpt-plan.ts`): the models it serves, then one tiny call on the model a reply would run, through the path a reply
   * takes. Logged with its status and kind, never ChatGPT's words, so a failure says which door turned it away. A list that could not be had does not fail the
   * check; the call decides.
   */
  async #checkPlan(when: "connect" | "after_failure", wanted: string): Promise<PlanCheck> {
    const listed = await this.#planModels(true);
    const model = probeModel(listed, wanted);
    const call = await probeCall(this.#send, this.#ownLink(), model);
    const state: ModelState = call.ok ? "ok" : modelStateOf(call.kind ?? "down");
    this.#log("model.own", {
      outcome: "probe",
      when,
      ok: call.ok,
      model,
      listed: listed?.length ?? -1,
      ...(call.ok
        ? {}
        : {
            ...(call.status === undefined ? {} : { status: call.status }),
            ...(call.kind === undefined ? {} : { kind: call.kind }),
            ...(call.code === undefined ? {} : { code: call.code }),
          }),
    });
    return { model, state, ...(call.ok || call.code === undefined ? {} : { code: call.code }) };
  }

  /** A device's `model_link_cancel` (rule 941). */
  linkCancel(socket: WebSocket, frame: ModelLinkCancelFrame): void {
    const checking = this.#checking.get(frame.opId);
    if (checking !== undefined) {
      // The sign-in is kept and being checked: the person stopped it, so it goes, with its tokens revoked, and no connection is made (rule 941).
      checking.cancelled = true;
      // Only the sign-in this check was made for: a newer one kept from another device is not the person's stop.
      if (this.#link.signIns === checking.signIn) {
        this.#link.forget();
        this.#forgetPlan();
      }
    }
    if (!this.#link.cancel(frame.opId)) {
      this.#host.sendTo(socket, { type: "model_link", opId: frame.opId, provider: "chatgpt", step: "failed", reason: "cancelled" });
    }
  }

  /** Why a sign-in can't start now: not offered here, no keys held, or too many tries in a minute. */
  #linkRefusal(): LinkReason | undefined {
    if (!this.#host.offered().includes("chatgpt")) {
      return "unavailable";
    }
    if (!this.#host.keys.holds("core")) {
      this.#host.rekey();
      return "unavailable";
    }
    const now = this.#host.now();
    this.#sets = [...this.#sets.filter((at) => at > now - 60_000), now];
    return this.#sets.length > SETS_PER_MINUTE ? "busy" : undefined;
  }

  /**
   * A sign-in was kept (rule 942): the ChatGPT connection is kept with the model it had, or the plan's general one, and answers from now on; a sign-out
   * or a limit it had is cleared, since the new sign-in is a fresh start.
   */
  #linked(checked: PlanCheck): void {
    const read = this.read();
    if (read.state === "unavailable") {
      return;
    }
    const held = read.state === "set" ? read.record : undefined;
    const before = held?.connections.find((saved) => saved.provider === "chatgpt");
    const made: SavedConnection = { provider: "chatgpt", model: linkedModel(before?.model, checked.model) };
    const connections = [...(held?.connections ?? []).filter((other) => other.provider !== "chatgpt"), made].sort(
      (a, b) => modelProviders.indexOf(a.provider) - modelProviders.indexOf(b.provider),
    );
    const fallback = held !== undefined && held.connections.length > 0 ? held.fallback : DEFAULT_MODEL_FALLBACK;
    this.#resetAt = undefined;
    const version = read.state === "default" ? 0 : read.version;
    // Connected only when the check said so: a trouble it met is on the row, and the commit does not overwrite it with a pass.
    if (checked.state !== "ok") {
      this.#mark("chatgpt", checked.state, false);
    }
    const tried = checked.state === "ok" ? "chatgpt" : undefined;
    this.#commit(version + 1, this.#host.now(), { use: "key", selected: "chatgpt", connections, fallback }, held, tried);
  }

  /** The version the choice stands at now, or -1 while it can't be read. */
  #versionNow(): number {
    const read = this.read();
    if (read.state === "default") {
      return 0;
    }
    return read.state === "set" ? read.version : -1;
  }

  /**
   * Keeps a record, tells every device and logs it; false when the record is not one this version writes. A connection that was tried is noted as well
   * (rule 927), and one the record no longer holds loses its note.
   */
  #commit(version: number, now: number, record: Chosen, before: Chosen | undefined, tried: ModelProvider | undefined): boolean {
    const checked = recordSchema.safeParse(record);
    if (!checked.success) {
      return false;
    }
    this.#keep(version, now, checked.data, answeringKey(before) !== answeringKey(checked.data));
    for (const row of this.#sql.exec("SELECT provider FROM own_connection").toArray()) {
      if (!checked.data.connections.some((saved) => saved.provider === row.provider)) {
        this.#sql.exec("DELETE FROM own_connection WHERE provider = ?", row.provider);
      }
    }
    if (tried !== undefined) {
      this.#mark(tried, "ok", false);
    }
    const { use, selected } = checked.data;
    this.#log("model.own", { outcome: "kept", version, use, provider: selected, connections: checked.data.connections.length });
    this.#host.broadcast(this.frame());
    return true;
  }

  /**
   * The record a `model_set` makes (rules 905 and 928): `forget` first, then Sylo's model, which keeps every connection, or a connection, whose model is
   * tried once on the provider before it is kept when its key or its model is new. A model the provider does not run for the key is `bad_model`, and the
   * answer carries the list that key can run, so the person can pick another.
   */
  async #next(
    frame: ModelSetFrame,
    held: Chosen | undefined,
  ): Promise<Made | { readonly code: NonNullable<ModelResultFrame["code"]>; readonly listed?: Listed }> {
    const kept = (held?.connections ?? []).filter((each) => frame.forget !== true && each.provider !== frame.forget);
    const selected = kept.some((each) => each.provider === held?.selected) ? held?.selected : undefined;
    // The person's Fallback setting (rule 924): what the frame says, else what the record holds while it still holds a connection, else the default for a new one.
    const fallback = frame.fallback ?? (held !== undefined && kept.length > 0 ? held.fallback : DEFAULT_MODEL_FALLBACK);
    if (frame.use === "sylo") {
      return { record: { use: "sylo", ...(selected === undefined ? {} : { selected }), connections: kept, fallback } };
    }
    return this.#connect(frame, kept, fallback);
  }

  /** A `model_set` for a connection (rule 928): switched to as it is, or its new key or model tried once and kept in place of that provider's. */
  /** A plan is signed in to, not keyed (rule 942): it is switched to only with a sign-in that holds, and needs no try. */
  #connectLinked(model: string, kept: readonly SavedConnection[], fallback: boolean): Made | { readonly code: "signed_out" | "not_linked" } {
    if (!this.#link.holds()) {
      return { code: this.#link.signedOut() ? "signed_out" : "not_linked" };
    }
    const made: SavedConnection = { provider: "chatgpt", model };
    const connections = [...kept.filter((other) => other.provider !== "chatgpt"), made].sort(
      (a, b) => modelProviders.indexOf(a.provider) - modelProviders.indexOf(b.provider),
    );
    return { record: { use: "key", selected: "chatgpt", connections, fallback } };
  }

  /**
   * A model on the person's own computer is run, not keyed or signed in to (rule 1070): the computer tested it before the device sent this, and a call to it
   * from here would have no address to go to but the keeper's, so it is kept as chosen and the first call tells whether it answers.
   */
  #connectLocal(model: string, local: LocalChoice, kept: readonly SavedConnection[], fallback: boolean): Made {
    const made: SavedConnection = { provider: "local", model, local };
    const connections = [...kept.filter((other) => other.provider !== "local"), made].sort(
      (a, b) => modelProviders.indexOf(a.provider) - modelProviders.indexOf(b.provider),
    );
    return { record: { use: "key", selected: "local", connections, fallback } };
  }

  async #connect(
    frame: ModelSetFrame,
    kept: readonly SavedConnection[],
    fallback: boolean,
  ): Promise<Made | { readonly code: NonNullable<ModelResultFrame["code"]>; readonly listed?: Listed }> {
    const { provider, model } = frame;
    if (provider === undefined || model === undefined) {
      return { code: "refused" };
    }
    if (!this.#host.offered().includes(provider)) {
      return { code: "unavailable" };
    }
    const saved = kept.find((each) => each.provider === provider);
    if (provider === "chatgpt") {
      return this.#connectLinked(model, kept, fallback);
    }
    if (provider === "local") {
      return frame.local === undefined ? { code: "refused" } : this.#connectLocal(model, frame.local, kept, fallback);
    }
    const apiKey = frame.apiKey ?? saved?.apiKey;
    if (apiKey === undefined) {
      // No key to try is no failed try: `key_refused` is the provider's answer to one.
      return { code: "refused" };
    }
    // Only a new key or a new model is tried: the same ones again changed nothing.
    const fresh = frame.apiKey !== undefined || saved?.model !== model;
    // What the provider's list says the model writes at most (rule 907), so the try below asks for what a turn will: a figure the list does not give stays unknown.
    const limit = fresh ? await this.#limitOf(provider, apiKey, model) : saved?.maxOutput;
    const failed = fresh ? await this.#tried(provider, apiKey, model, limit) : undefined;
    if (failed !== undefined) {
      return failed;
    }
    const made: SavedConnection = { provider, model, apiKey, ...(limit === undefined ? {} : { maxOutput: limit }) };
    const connections = [...kept.filter((other) => other.provider !== provider), made].sort(
      (a, b) => modelProviders.indexOf(a.provider) - modelProviders.indexOf(b.provider),
    );
    return { record: { use: "key", selected: provider, connections, fallback }, ...(fresh ? { tried: provider } : {}) };
  }

  /** The most `model` writes in a reply, from the live list of the key (rule 907); unknown when the list does not say or cannot be had. */
  async #limitOf(provider: ModelProvider, apiKey: string, model: string): Promise<number | undefined> {
    const listed = await this.#list(provider, apiKey);
    return listed.ok && listed.source === "live" ? listed.limits?.get(model) : undefined;
  }

  /** One call on the model (rule 905): nothing when it went through, else the code, with the list the key can run when the model is the trouble. */
  async #tried(
    provider: ModelProvider,
    apiKey: string,
    model: string,
    limit: number | undefined,
  ): Promise<{ readonly code: NonNullable<ModelResultFrame["code"]>; readonly listed?: Listed } | undefined> {
    const tried = await tryModel(this.#send, provider, apiKey, model, limit);
    if (tried === "ok") {
      return undefined;
    }
    const listed = tried.code === "bad_model" ? await this.#whatItRuns(provider, apiKey) : undefined;
    return { code: tried.code, ...(listed === undefined ? {} : { listed }) };
  }

  /** The list a key can run, to go with a `bad_model` (rule 905); none when the provider cannot say. */
  async #whatItRuns(provider: ModelProvider, apiKey: string): Promise<Listed | undefined> {
    const listed = await this.#list(provider, apiKey);
    return listed.ok ? { models: [...listed.models], source: listed.source } : undefined;
  }

  #keep(version: number, at: number, record: Chosen, clearProblem: boolean): void {
    const sealed = this.#host.keys.seal(context(version), new TextEncoder().encode(JSON.stringify(record)));
    this.#host.storage.transactionSync(() => {
      this.#sql.exec(
        `INSERT INTO own_model (slot, version, at, use_key, fallback, problem, problem_at, problem_fell, sealed) VALUES (1, ?, ?, ?, ?, NULL, NULL, NULL, ?)
         ON CONFLICT (slot) DO UPDATE SET version = excluded.version, at = excluded.at, use_key = excluded.use_key, fallback = excluded.fallback,
           problem = CASE WHEN ? THEN NULL ELSE problem END, problem_at = CASE WHEN ? THEN NULL ELSE problem_at END,
           problem_fell = CASE WHEN ? THEN NULL ELSE problem_fell END, noticed = CASE WHEN ? THEN 0 ELSE noticed END, sealed = excluded.sealed`,
        version,
        at,
        record.use === "key" ? 1 : 0,
        record.fallback ? 1 : 0,
        sealed.slice().buffer,
        ...(clearProblem ? [1, 1, 1, 1] : [0, 0, 0, 0]),
      );
    });
    this.#opened = { version, record };
  }

  /** The keys went (a session ended): nothing opened stays in memory. */
  dropped(): void {
    this.#opened = undefined;
    this.#lists.clear();
    this.#forgetPlan();
    this.#link.dropped();
  }

  /** The account's purge or a wipe: the choice goes. */
  forget(): void {
    this.#sql.exec("DELETE FROM own_model");
    this.#sql.exec("DELETE FROM own_connection");
    this.#link.forget();
    this.#opened = undefined;
    this.#lists.clear();
    this.#forgetPlan();
  }

  /** What was asked of a plan is not kept past the keys, a removal or a new sign-in. */
  #forgetPlan(): void {
    this.#planGeneration += 1;
    this.#servedAsking = undefined;
    this.#servedFailures = 0;
    this.#names.clear();
    this.#served = undefined;
    this.#servedFailedAt = undefined;
    this.#probedAt = undefined;
  }
}

/** The model a check asks a tiny question of: one the plan serves (the connection's, else its best), and while the plan's list is unknown the connection's own. */
function probeModel(listed: readonly PlanModel[] | undefined, wanted: string): string {
  const picked = PICKED.test(wanted.trim());
  if (listed === undefined || listed.length === 0) {
    return picked ? CHATGPT_MODEL : wanted;
  }
  return chooseModel(listed, picked ? "" : wanted).model;
}

/** The model a kept sign-in holds: the one found to be served, unless the person's pick (or "the best on your plan") stands, else the plan's general one. */
function linkedModel(before: string | undefined, found: string | undefined): string {
  if (before !== undefined && PICKED.test(before.trim())) {
    return before;
  }
  return found ?? before ?? CHATGPT_MODEL;
}

/**
 * The chat line when theirs failed and Sylo's model answers in its place (rule 925). A plan that doesn't serve the model says which, since "model not available"
 * leaves the person guessing what to change.
 */
export function fallbackLine(provider: string, kind: ModelProblemKind, model?: string, language?: string): string {
  const words = proactiveWords(language);
  const why = provider === "chatgpt" && kind === "bad_model" && model !== undefined ? words.planCannotUse(model) : words.problem[kind];
  return words.fallback(theirs(provider, language), why);
}

/** The chat line when the plan stopped serving the model a connection held and another was found: said once, as the connection moves. */
export function swapLine(from: string, to: string, language?: string): string {
  return proactiveWords(language).swap(from, to);
}

/** The quiet chat line when theirs answers again (rule 925). */
export function recoveryLine(provider: string, language?: string): string {
  const words = proactiveWords(language);
  return words.recovered(provider === "local" ? words.localModel.name : nameOf(provider, language));
}

/** What the chat calls a connection when it speaks of reaching it: a provider by its name, a model on the person's own computer as theirs. */
function theirs(provider: string, language?: string): string {
  return provider === "local" ? proactiveWords(language).localModel.their : nameOf(provider, language);
}

/** How a connection stands from what a call last met; a ChatGPT sign-in that is gone or that ChatGPT ended reads as signed out whatever that was (rule 943). */
function standingOf(provider: ModelProvider, view: LinkView | undefined, kept: ModelState | undefined): ModelState {
  if (provider === "chatgpt" && (view === undefined || view.signedOut)) {
    return "signed_out";
  }
  return kept ?? "ok";
}

function nameOf(provider: string, language?: string): string {
  return provider in PROVIDER_NAMES ? PROVIDER_NAMES[provider as ModelProvider] : proactiveWords(language).yourModel;
}

/** Why a provider's own list could not be had: the code it failed with, or, when the public list stood in for it, the reason that was. Nothing for a list that came back. */
function troubleOf(listed: KeyCheck): ModelCode | undefined {
  if (!listed.ok) {
    return listed.code;
  }
  return listed.source === "public" ? listed.because : undefined;
}

type Listed = Pick<ModelResultFrame, "models" | "source">;

/** What one check of a plan came to: the model it asked a question of, how the connection stands, and the code ChatGPT named when it refused. */
interface PlanCheck {
  readonly model: string;
  readonly state: ModelState;
  readonly code?: string;
}
interface Made {
  readonly record: Chosen;
  /** The connection whose key or model was tried on the provider and went through. */
  readonly tried?: ModelProvider;
}

/** The connection that answers while `use` is `key`. */
function answeringOf(record: Chosen): SavedConnection | undefined {
  return record.use === "key" ? record.connections.find((saved) => saved.provider === record.selected) : undefined;
}

/** Who answers and with what: a different one starts another episode (rule 925), so a problem held for the last is let go. Memory only. */
function answeringKey(record: Chosen | undefined): string {
  const answering = record === undefined ? undefined : answeringOf(record);
  return answering === undefined
    ? "sylo"
    : `${answering.provider}\n${answering.model}\n${answering.apiKey}\n${answering.local?.app}\n${answering.local?.context}`;
}

function sameRecord(a: Chosen, b: Chosen): boolean {
  return (
    a.use === b.use &&
    a.selected === b.selected &&
    a.fallback === b.fallback &&
    a.connections.length === b.connections.length &&
    a.connections.every((saved, index) => {
      const other = b.connections[index];
      return (
        other !== undefined &&
        saved.provider === other.provider &&
        saved.model === other.model &&
        saved.apiKey === other.apiKey &&
        saved.maxOutput === other.maxOutput &&
        saved.local?.app === other.local?.app &&
        saved.local?.context === other.local?.context
      );
    })
  );
}
