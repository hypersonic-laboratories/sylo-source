// Calling one tool of a custom server (connectors spec, rule 124): rule 112's three messages through a caller that holds the token for the
// endpoint's origin alone, with no capability declared, 25 seconds from the first message, nothing retried. What comes back is the server's text,
// cut and with the person's secrets taken out; the server's own failure text is read to be dropped and is never returned.
import { CallFailure } from "../connection.ts";
import { MCP_DEADLINE_MS, openMcp, readToolResult, type TokenCaller } from "../mcp.ts";

/** The most characters of a custom tool's answer a command returns. */
export const MAX_CUSTOM_TEXT = 7000;
/** The most characters of a custom tool's arguments. */
export const MAX_CUSTOM_ARGS = 20_000;

export type CustomCallFailure = "failed" | "not_connected" | "unavailable" | "limit_reached" | "internal_error";
export type CustomCall =
  | { readonly ok: true; readonly text: string; readonly truncated: boolean }
  | { readonly ok: false; readonly code: CustomCallFailure; readonly unsent: boolean };

/**
 * `initialize` (no capabilities), `notifications/initialized` and `tools/call` of `tool` with `args`, posted once each through `call`. `secrets` are
 * strings (the access token among them) taken out of the answer wherever a server echoed them. Arguments of more than 20000 characters send nothing.
 */
export async function callCustom(input: {
  readonly call: TokenCaller;
  readonly endpoint: string;
  readonly tool: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly secrets?: readonly string[];
  readonly signal: AbortSignal;
}): Promise<CustomCall> {
  if (JSON.stringify(input.args).length > MAX_CUSTOM_ARGS) {
    return { ok: false, code: "internal_error", unsent: true };
  }
  const deadline = AbortSignal.timeout(MCP_DEADLINE_MS);
  try {
    return await run(input, AbortSignal.any([input.signal, deadline]));
  } catch (error) {
    input.signal.throwIfAborted();
    if (deadline.aborted || !(error instanceof CallFailure)) {
      return { ok: false, code: "unavailable", unsent: false };
    }
    return { ok: false, code: error.code, unsent: error.unsent };
  }
}

async function run(input: Parameters<typeof callCustom>[0], signal: AbortSignal): Promise<CustomCall> {
  const opened = await openMcp(input.call, input.endpoint, signal);
  if (opened.kind === "unauthorized") {
    return { ok: false, code: "not_connected", unsent: true };
  }
  if (opened.kind !== "open") {
    return { ok: false, code: "failed", unsent: false };
  }
  const result = await opened.session.request("tools/call", { name: input.tool, arguments: input.args }, signal);
  const answer = result === undefined ? undefined : readToolResult(result);
  // The server's words for a failure are read and dropped (rule 112): they may carry anything, and never reach a person or the model.
  if (answer === undefined || !answer.successful || answer.data === undefined) {
    return { ok: false, code: "failed", unsent: false };
  }
  const clean = [...scrub(answer.data.mcp.text, input.secrets ?? [])];
  const long = clean.length > MAX_CUSTOM_TEXT;
  return { ok: true, text: long ? clean.slice(0, MAX_CUSTOM_TEXT).join("") : clean.join(""), truncated: answer.data.mcp.truncated || long };
}

/** Takes each secret out of `text`, wherever a server echoed it. */
function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 4) {
      out = out.split(secret).join("[removed]");
    }
  }
  return out;
}
