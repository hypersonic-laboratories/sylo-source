// The backend's routes recovery uses (backend API spec, rules 22 to 24 and 95 to 98), with the person's backend token: the recovery wrap, the
// account's chain, a joining device's head and its registration. Writes carry a request proof the device signs for exactly the bytes sent.
import { responseSchemas } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { DevicePlatform, FetchFn } from "../device/enroll.ts";
import { sendRegistration } from "../device/registration.ts";
import { CHAIN_BOUND, PagingRefused, readPages } from "../paging.ts";

export interface BackendTarget {
  /** The backend's origin. */
  readonly origin: string;
  /** The person's backend token, renewed as it nears its end. */
  readonly backendToken: () => Promise<string>;
  readonly fetch?: FetchFn;
}

/** Signs a request proof for a write (rule 85): the device the backend's newest head lists, or one joining once its head is stored. */
export type Prover = (request: { readonly method: string; readonly target: string; readonly body: Uint8Array }) => Uint8Array;

/** A failure that isn't the backend's answer: no connection, or an answer that isn't the spec's. `code` says which, content-free. */
export class BackendUnreachable extends Error {
  override readonly name = "BackendUnreachable";
  readonly code: string;

  constructor(message: string, options: ErrorOptions & { readonly code?: string } = {}) {
    super(message, options);
    this.code = options.code ?? "unreachable";
  }
}

/** The backend's refusal of a request: `code` is its route, status and error code (`put_ark_wrap:404:no_bundle`). */
export class BackendRefused extends Error {
  override readonly name = "BackendRefused";
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

const REQUEST_TIMEOUT_MS = 15_000;

interface Answer {
  readonly status: number;
  readonly json: unknown;
}

async function call(target: BackendTarget, method: string, path: string, body?: string, proof?: Prover): Promise<Answer> {
  const headers: Record<string, string> = { authorization: `Bearer ${await target.backendToken()}` };
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (proof !== undefined) {
    headers["sylo-proof"] = encodeBase64url(proof({ method, target: path, body: new TextEncoder().encode(body ?? "") }));
  }
  const send = target.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  let response: Response;
  try {
    response = await send(`${target.origin}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new BackendUnreachable("the backend couldn't be reached", { cause: error });
  }
  return { status: response.status, json: await response.json().catch(() => undefined) };
}

function errorOf(answer: Answer): string | undefined {
  const value = typeof answer.json === "object" && answer.json !== null ? Reflect.get(answer.json, "error") : undefined;
  return typeof value === "string" ? value : undefined;
}

/** The account's recovery wrap (rule 97), or undefined when it has none. */
export async function fetchWrap(target: BackendTarget): Promise<{ readonly wrap: Uint8Array; readonly at: number } | undefined> {
  const answer = await call(target, "GET", "/v1/ark-wrap");
  if (answer.status === 404 && errorOf(answer) === "wrap_not_found") {
    return undefined;
  }
  const parsed = answer.status === 200 ? responseSchemas.get_ark_wrap.safeParse(answer.json) : undefined;
  const wrap = parsed?.success === true ? decodeBase64url(parsed.data.wrap) : undefined;
  if (parsed?.success !== true || wrap === undefined) {
    throw new BackendUnreachable(`get_ark_wrap answered ${answer.status}`);
  }
  return { wrap, at: parsed.data.at };
}

/**
 * Stores the recovery wrap in place of the account's old one (rule 96); the same wrap again is a safe retry. Throws `BackendRefused` for the
 * backend's refusal, with its code, and `BackendUnreachable` otherwise.
 */
export async function storeWrap(target: BackendTarget, wrap: Uint8Array, proof: Prover): Promise<{ readonly at: number }> {
  const answer = await call(target, "PUT", "/v1/ark-wrap", JSON.stringify({ wrap: encodeBase64url(wrap) }), proof);
  const parsed = answer.status === 200 ? responseSchemas.put_ark_wrap.safeParse(answer.json) : undefined;
  if (parsed?.success === true) {
    return { at: parsed.data.at };
  }
  const error = errorOf(answer);
  if (answer.status >= 400 && answer.status < 500 && error !== undefined && /^[a-z_]{1,40}$/.test(error)) {
    throw new BackendRefused(`put_ark_wrap:${answer.status}:${error}`);
  }
  throw new BackendUnreachable(`put_ark_wrap answered ${answer.status}`, { code: `put_ark_wrap:${answer.status}` });
}

/** Every head the backend stores for the account, from its genesis (rule 23), page by page to the last: a chain holds at most the spec's 1000 heads. */
export async function fetchChain(target: BackendTarget): Promise<Uint8Array[]> {
  try {
    return await readPages<Uint8Array, number>(
      async (from) => {
        const answer = await call(target, "GET", `/v1/bundle?from=${from ?? 0}`);
        const parsed = answer.status === 200 ? responseSchemas.get_bundle.safeParse(answer.json) : undefined;
        if (parsed?.success !== true) {
          throw new BackendUnreachable(`get_bundle answered ${answer.status}`);
        }
        const items = parsed.data.heads.map((text) => {
          const head = decodeBase64url(text);
          if (head === undefined) {
            throw new BackendUnreachable("get_bundle answered a head that isn't base64url");
          }
          return head;
        });
        return { items, ...(parsed.data.next === undefined ? {} : { next: parsed.data.next }) };
      },
      { start: 0, order: "rising", bound: CHAIN_BOUND },
    );
  } catch (error) {
    if (error instanceof PagingRefused) {
      throw new BackendUnreachable(`get_bundle answered ${error.reason === "bound" ? "more heads than a chain has" : "a next cursor that does not advance"}`, {
        code: `get_bundle:${error.reason}`,
        cause: error,
      });
    }
    throw error;
  }
}

/**
 * Posts a head (rule 22): stored, or another device's head took its place first (`head_conflict`), or refused with the code, and the
 * core's or the line's code where the backend gives one (`detail`). `line`, on an account that has a line, is the statement that states a
 * head that changes the trusted set, stored with it or neither (rule 209); left out, the request is the one it always was.
 */
export async function postHead(
  target: BackendTarget,
  head: Uint8Array,
  line?: Uint8Array,
): Promise<"stored" | "conflict" | { readonly refused: string; readonly detail?: string }> {
  const body = JSON.stringify({ head: encodeBase64url(head), ...(line === undefined ? {} : { line: encodeBase64url(line) }) });
  const answer = await call(target, "POST", "/v1/bundle", body);
  if (answer.status === 200) {
    return "stored";
  }
  const code = errorOf(answer);
  const detail = typeof answer.json === "object" && answer.json !== null ? Reflect.get(answer.json, "detail") : undefined;
  return code === "head_conflict"
    ? "conflict"
    : { refused: code ?? `status ${answer.status}`, ...(typeof detail === "string" && /^[a-z_]{1,40}$/.test(detail) ? { detail } : {}) };
}

/** Registers a device the newest head lists, by its own proof (rule 24), with its core's version where it says one (from 1.51). */
export async function registerDevice(target: BackendTarget, device: Uint8Array, platform: DevicePlatform, proof: Prover, core?: number): Promise<boolean> {
  return (await registration(target, device, platform, proof, core)) === "registered";
}

/** As `registerDevice`, saying why not: the backend's code. A device registered again changes nothing, so it also shows whether its proofs are taken. */
export async function registration(target: BackendTarget, device: Uint8Array, platform: DevicePlatform, proof: Prover, core?: number): Promise<string> {
  const path = `/v1/devices/${encodeBase64url(device)}`;
  const answer = await sendRegistration(
    platform,
    core,
    (body) => call(target, "PUT", path, body, proof),
    (sent) => sent.status === 400,
  );
  return answer.status === 200 ? "registered" : (errorOf(answer) ?? `status ${answer.status}`);
}
