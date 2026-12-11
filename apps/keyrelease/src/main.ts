// The key-release Worker (docs/specs/key-release/v1.md): no public route, reached only over the edge Worker's service binding (rule 25). It
// checks each request as rule 26 says, then hands it to the per-person object its path names, which checks the address is its own and
// answers. Logs hold the route, the status, the code and the duration: never an intent, a key object, a receipt, a head or an account.
import { decodeBindingRequest } from "@sylo/protocol/keyrelease/binding";
import { addressOf } from "./address.ts";
import { type KeyReleaseEnv, personNamespace, readDeployment } from "./env.ts";
import { logEvent } from "./log.ts";
import { type BindingAnswer, type BindingRequest, PersonObject } from "./person.ts";

// The Workers runtime finds Durable Object classes among the main module's exports.
export { PersonObject };

const DECODE_STATUSES = { invalid_request: 400, not_found: 404, too_large: 413, malformed: 400 } as const;

function forObject(decoded: Extract<ReturnType<typeof decodeBindingRequest>, { ok: true }>): BindingRequest {
  switch (decoded.route) {
    case "heads":
      return { route: "heads", query: decoded.query };
    case "state":
      return { route: "state" };
    case "purge":
      return { route: "purge" };
    default:
      return { route: decoded.route, body: decoded.body } as BindingRequest;
  }
}

function json(answer: BindingAnswer): Response {
  return Response.json(answer.body, { status: answer.status });
}

/** The target exactly as the binding's request carried it: its path and query, never resolved or decoded. */
function targetOf(request: Request): string {
  const url = new URL(request.url);
  return `${url.pathname}${url.search}`;
}

async function route(request: Request, env: KeyReleaseEnv): Promise<{ readonly route?: string; readonly answer: BindingAnswer }> {
  if (readDeployment(env.SYLO_ENV) === undefined) {
    return { answer: { status: 503, body: { error: "unavailable" } } };
  }
  const decoded = decodeBindingRequest({ method: request.method, target: targetOf(request), body: await request.text() });
  if (!decoded.ok) {
    return { answer: { status: DECODE_STATUSES[decoded.code], body: { error: decoded.code } } };
  }
  const namespace = personNamespace(env);
  const stub = namespace.get(namespace.idFromName(addressOf(decoded.account)));
  try {
    return { route: decoded.route, answer: await stub.serve(forObject(decoded)) };
  } catch (error) {
    // An object that threw is a failure (500); one the runtime couldn't reach or keep up can't serve (503), and either may be asked again.
    const remote = error instanceof Object && Reflect.get(error, "remote") === true;
    return { route: decoded.route, answer: remote ? { status: 500, body: { error: "internal" } } : { status: 503, body: { error: "unavailable" } } };
  }
}

export default {
  async fetch(request: Request, env: KeyReleaseEnv): Promise<Response> {
    const started = Date.now();
    const routed = await route(request, env);
    const code = typeof routed.answer.body.error === "string" ? routed.answer.body.error : undefined;
    logEvent("binding", { route: routed.route, status: routed.answer.status, code, ms: Date.now() - started });
    return json(routed.answer);
  },
} satisfies ExportedHandler<KeyReleaseEnv>;
