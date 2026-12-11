// What the person's ChatGPT plan can run, found out rather than assumed (client protocol, rules 940 to 945). A plan does not serve every model, and which it
// serves moves (a model is retired, another is rolled out by plan), so a model id kept in our code is a guess that goes stale. The plan's own list says what
// it serves: the device-code route's Codex backend lists its models at `/models` for the person's token and account, and the model a sign-in runs is chosen
// from that list. One cheap call through the same path a reply takes then says whether the connection works at all, so a row reads "Connected" because
// something was asked and answered, and not because a token exists.
//
// Nothing ChatGPT says is kept in its words (rule 944): a list is read to model ids and names, a refusal to a kind and a status.
import type { ModelProblemKind } from "@sylo/protocol/client/model";
import { chatgptCode, chatgptKind, chatgptSaid } from "./chatgpt.ts";
import type { OwnLink } from "./config.ts";
import type { FetchFn } from "./request.ts";

/** Where the device-code route lists the models the person's plan serves (the Codex CLI asks the same address, with its version). */
export const CHATGPT_CODE_MODELS_URL = "https://chatgpt.com/backend-api/codex/models";
/** The client version the plan's list is asked for: the list leaves out a model a client of an older version can't run, and the newest models need a recent one. */
export const CODEX_CLIENT_VERSION = "0.159.0";
/** How long either call may take: a person is waiting on a sign-in or a reply to a probe. */
const PROBE_MS = 10_000;
/** The plan's own general model, taken when the plan serves it and the person has not picked one: OpenAI's guidance for the model that replaces the retired ones. */
export const PLAN_DEFAULT_MODEL = "gpt-6.1-sol";

/** One model the plan serves. */
export interface PlanModel {
  readonly id: string;
  readonly name: string;
  /** Whether the plan's own picker shows it (the list also holds models it serves but hides). */
  readonly listed: boolean;
  /** The plan's own order, lower first; the order the list came in when it gives none. */
  readonly rank: number;
}

/** What asking the plan for its models, or for a word, came to: it worked, or the kind of trouble and the status that said so. */
export type PlanAnswer<T> =
  | ({ readonly ok: true } & T)
  | { readonly ok: false; readonly kind: ModelProblemKind | undefined; readonly status: number | undefined; readonly code: string | undefined };

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/**
 * The models a list names, in the plan's order: the Codex backend's `{"models": [{slug, display_name, visibility, priority, ...}]}`, or OpenAI's own
 * `{"data": [{id}]}`. An entry the plan marks `none` is not served to the person. Anything else in an entry is dropped.
 */
export function planModels(body: unknown): PlanModel[] {
  const parsed = record(body);
  const raw = [parsed.models, parsed.data].find(Array.isArray) ?? [];
  const seen = new Set<string>();
  const ranked: { id: string; name: string; listed: boolean; priority: number; at: number }[] = [];
  for (const entry of raw as unknown[]) {
    const one = readEntry(entry, ranked.length);
    if (one !== undefined && !seen.has(one.id)) {
      seen.add(one.id);
      ranked.push(one);
    }
  }
  ranked.sort((a, b) => a.priority - b.priority || a.at - b.at);
  return ranked.map((one, rank) => ({ id: one.id, name: one.name, listed: one.listed, rank }));
}

/** One list entry as the id, name, whether the plan's picker shows it and its priority; none for an entry that names no model or that the plan marks `none`. */
function readEntry(entry: unknown, at: number): { id: string; name: string; listed: boolean; priority: number; at: number } | undefined {
  const each = record(entry);
  const id = [each.slug, each.id].find((value): value is string => typeof value === "string");
  if (id === undefined || !/^[\w.:-]{1,80}$/.test(id) || each.visibility === "none") {
    return undefined;
  }
  // A name goes into a chat line and a prompt, so only a plain one is kept; anything else is the id.
  const shown = typeof each.display_name === "string" && /^[\w .+()/-]{1,60}$/.test(each.display_name.trim()) ? each.display_name.trim() : "";
  const priority = typeof each.priority === "number" && Number.isFinite(each.priority) ? each.priority : Number.MAX_SAFE_INTEGER;
  return { id, name: shown === "" ? id : shown, listed: each.visibility === undefined || each.visibility === "list", priority, at };
}

/**
 * The model a call should run on this plan: the one asked for while the plan serves it, else the plan's general model, else the plan's first listed one.
 * `kept` is false when the plan does not serve what was asked for. An empty list says nothing about the plan, so the choice stands.
 */
export function chooseModel(models: readonly PlanModel[], wanted: string): { readonly model: string; readonly name: string; readonly kept: boolean } {
  const served = models.find((one) => one.id === wanted);
  if (served !== undefined || models.length === 0) {
    return { model: wanted, name: served?.name ?? wanted, kept: true };
  }
  const pick = models.find((one) => one.id === PLAN_DEFAULT_MODEL) ?? models.find((one) => one.listed) ?? models[0];
  if (pick === undefined) {
    return { model: wanted, name: wanted, kept: true };
  }
  return { model: pick.id, name: pick.name, kept: false };
}

/** A refusal, read to its kind and status; never its words. */
async function refusal(response: Response): Promise<PlanAnswer<never> & { ok: false }> {
  const body = await response.text().then(
    (text) => text.slice(0, 4_000),
    () => "",
  );
  const code = chatgptCode(body);
  return { ok: false, kind: chatgptKind(response.status, code, chatgptSaid(body)), status: response.status, code };
}

/**
 * Sends one request with the sign-in's token, and, where `refresh` is set, once more with a refreshed one after a 401 (rule 943). Only a reply-path call may
 * rotate the person's refresh token: a list that keeps answering 401 would otherwise rotate it on every ask. A sign-in that cannot be used throws as a call's would.
 */
async function sendSigned(send: FetchFn, link: OwnLink, url: string, init: (token: string) => RequestInit, refresh: boolean): Promise<Response> {
  const once = async (force: boolean): Promise<Response> => {
    const token = await link.token(force);
    return send(url, { ...init(token), redirect: "manual", signal: AbortSignal.timeout(PROBE_MS) });
  };
  const first = await once(false);
  if (first.status !== 401 || !refresh) {
    return first;
  }
  await first.body?.cancel();
  return once(true);
}

function failed(error: unknown): PlanAnswer<never> & { ok: false } {
  const problem = typeof error === "object" && error !== null && "problem" in error ? (error as { problem?: ModelProblemKind }).problem : undefined;
  const status =
    typeof error === "object" && error !== null && "status" in error && typeof (error as { status?: unknown }).status === "number"
      ? (error as { status: number }).status
      : undefined;
  return { ok: false, kind: problem ?? "down", status, code: undefined };
}

/**
 * The models the person's plan serves, asked of the Codex backend the `code` route's sign-in calls (OpenAI's own list on the other route names models no plan
 * serves a person, so it is not asked). A list that can't be read is not an empty one, and a 401 on it is no reason to rotate the person's tokens.
 */
export async function discoverPlan(send: FetchFn, link: OwnLink): Promise<PlanAnswer<{ readonly models: PlanModel[] }>> {
  const url = `${CHATGPT_CODE_MODELS_URL}?client_version=${CODEX_CLIENT_VERSION}`;
  try {
    const response = await sendSigned(
      send,
      link,
      url,
      (token) => ({
        method: "GET",
        headers: new Headers([["authorization", `Bearer ${token}`], ...link.headers, ["accept", "application/json"]]),
      }),
      false,
    );
    if (!response.ok) {
      return await refusal(response);
    }
    const body: unknown = await response.json().catch(() => undefined);
    const models = planModels(body);
    return body === undefined ? { ok: false, kind: undefined, status: response.status, code: undefined } : { ok: true, models };
  } catch (error) {
    return failed(error);
  }
}

/**
 * One real, tiny call on `model` through the path a reply takes: the same address, token and headers, a one-word request, and the stream dropped as soon as
 * ChatGPT accepts it. It asks whether a reply could be had at all, which a token's existence does not say. Nothing of an answer is read.
 */
export async function probeCall(send: FetchFn, link: OwnLink, model: string): Promise<PlanAnswer<Record<never, never>>> {
  const body = JSON.stringify({
    model,
    instructions: "Reply with one word.",
    input: [{ role: "user", content: [{ type: "input_text", text: "Hi" }] }],
    store: false,
    stream: true,
  });
  try {
    const response = await sendSigned(
      send,
      link,
      link.url,
      (token) => ({
        method: "POST",
        headers: new Headers([["authorization", `Bearer ${token}`], ...link.headers, ["content-type", "application/json"], ["accept", "text/event-stream"]]),
        body,
      }),
      true,
    );
    if (!response.ok) {
      return await refusal(response);
    }
    await response.body?.cancel();
    return { ok: true };
  } catch (error) {
    return failed(error);
  }
}
