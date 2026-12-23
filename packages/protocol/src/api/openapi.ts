// Builds the backend API's OpenAPI 3.1 document from the route schemas, so it can't drift from what the backend and its callers check. The
// document describes; the spec (docs/specs/backend-api/v1.md) and its vectors decide, since JSON Schema can't hold every rule (a refinement drops).
import * as z from "zod";
import { API_VERSION, errorBodySchema, errorStatuses, failureStatuses, headerLimits, pathParamSchema, type Route, responseSchemas, routes } from "./routes.ts";

type JsonObject = Record<string, unknown>;

const REF = "$ref";
const OCTETS = { "application/octet-stream": { schema: { type: "string", contentMediaType: "application/octet-stream" } } };
const BASE64URL = "^[A-Za-z0-9_-]*$";
const VERSION_HEADER = { "Sylo-Api-Version": { description: "The major.minor this backend implements (rule 7)", schema: { type: "string" } } };
const READS_USED_HEADER = {
  "Sylo-Reads-Used": { description: "For a service caller: the root intent's reads used after serving (rule 50)", schema: { type: "integer" } },
};

// The service headers rule 11 names, apart from Sylo-Signature, which the security scheme carries. A host request carries all but Sylo-Key
// (rule 157).
const KEY_HEADER = header("Sylo-Key", "The name of the service key that signed it", { type: "string", pattern: "^[A-Za-z0-9_-]{1,64}$" });
const BODY_DIGEST = header(
  "Sylo-Body-Digest",
  "Base64url of the SHA-256 of the body, as the signature covers it, so the signature is checked before the body is read",
  { type: "string", minLength: 43, maxLength: 43, pattern: BASE64URL },
);
const SIGNED_HEADERS: readonly ((only: string) => JsonObject)[] = [
  (only) =>
    header("Sylo-Account", "Base64url of the account id the request acts for", { type: "string", minLength: 43, maxLength: 43, pattern: BASE64URL }, only),
  (only) => header("Sylo-Time", "The time it was signed, in milliseconds, decimal", { type: "string", pattern: "^(?:0|[1-9][0-9]{0,15})$" }, only),
  (only) =>
    header("Sylo-Nonce", "Base64url of 16 random bytes, new for every request", { type: "string", minLength: 22, maxLength: 22, pattern: BASE64URL }, only),
];
// The move statement a computer taking a Sylo in sends with its host requests before the head naming it is stored (rule 160).
const MOVE_HEADER = header(
  "Sylo-Move",
  "Base64url of the move statement the person signed for this computer, before the head naming it as the home is stored",
  encodedBytes(headerLimits.move),
  "Host requests only (rule 160)",
);
const INTENT_HEADER = header("Sylo-Intent", "Base64url of a registered intent's id, needed here (rule 26); app requests never send it", {
  type: "string",
  minLength: 43,
  maxLength: 43,
  pattern: BASE64URL,
});
// The activation's headers (rule 82), sent with Sylo-Intent; the Rust core checks what they hold (rule 83).
const ACTIVATION_HEADERS: readonly JsonObject[] = [
  header("Sylo-Activation", "Base64url of the activation key object of the activation making the request", encodedBytes(headerLimits.activation)),
  header("Sylo-Activation-Request", "Base64url of an activation request for this request", encodedBytes(headerLimits.activationRequest)),
  header("Sylo-Receipt", "Under a routine, task or renewal intent only: base64url of the receipt binding its activation", encodedBytes(headerLimits.receipt)),
];
const PROOF_HEADER = {
  name: "Sylo-Proof",
  in: "header",
  required: false,
  description: "Base64url of a request proof by a device the bundle lists, needed here (rules 85 and 86). App requests only.",
  schema: encodedBytes(headerLimits.proof),
};

export function buildOpenApi(): JsonObject {
  const paths: Record<string, JsonObject> = {};
  for (const route of routes) {
    paths[route.path] = { ...paths[route.path], [route.method.toLowerCase()]: operation(route) };
  }
  return {
    openapi: "3.1.0",
    jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
    info: {
      title: "Sylo backend API",
      version: API_VERSION,
      description:
        "Generated from @sylo/protocol/api/routes. The spec, docs/specs/backend-api/v1.md, is the contract: it orders the checks and holds the rules " +
        "JSON Schema can't express. Callers ignore response members they don't know. The edge Worker's own routes (rules 90 to 94 and 141) aren't here.",
    },
    paths,
    components: {
      securitySchemes: {
        app: { type: "http", scheme: "bearer", description: "An app's session token (rules 18 and 19)." },
        service: {
          type: "apiKey",
          in: "header",
          name: "Sylo-Signature",
          description:
            "Ed25519 by the edge's service key, made and checked by the Rust core, over the signed string of rule 12, with the Sylo-Key, Sylo-Account, " +
            "Sylo-Time and Sylo-Nonce headers (rules 11 to 17).",
        },
        keyrelease: {
          type: "apiKey",
          in: "header",
          name: "Sylo-Signature",
          description:
            "Ed25519 by a service key of the key-release Worker's, which the backend's key list marks as its own, over the signed string of rule 12 " +
            "with an empty intent line; it reads deposits and the bundle only (rules 14 and 104).",
        },
        review: {
          type: "apiKey",
          in: "header",
          name: "Sylo-Signature",
          description:
            "Ed25519 by a service key of the review page's, which the backend's key list marks as its own, over the signed string of rule 12 " +
            "with an empty intent line and the zero account in Sylo-Account; it calls the review routes only (rules 14 and 180).",
        },
        slack: {
          type: "apiKey",
          in: "header",
          name: "Sylo-Signature",
          description:
            "Ed25519 by a service key of the Slack gateway's, which the backend's key list marks as its own, over the signed string of rule 12 " +
            "with an empty intent line and the zero account in Sylo-Account; it calls the Slack routes only (rules 14 and 216).",
        },
        host: {
          type: "apiKey",
          in: "header",
          name: "Sylo-Host-Proof",
          description:
            "A request proof by the background key of the home device the newest head names, the person's Sylo on their own computer, with the " +
            "Sylo-Account, Sylo-Time and Sylo-Nonce headers; bound to that device, or to the device a move statement names (rules 157 to 160).",
        },
      },
      schemas: {
        error: {
          ...schemaOf(errorBodySchema, "output"),
          ...extension("error-statuses", errorStatuses),
          ...extension("failure-statuses", failureStatuses),
        },
      },
    },
  };
}

function operation(route: Route): JsonObject {
  const parameters: JsonObject[] = [
    ...pathParams(route.path).map((param) => ({ name: param, in: "path", required: true, schema: schemaOf(pathParamSchema(param), "input") })),
    ...Object.entries(route.query).map(([key, schema]) => ({
      name: key,
      in: "query",
      required: route.requiredQuery.includes(key),
      schema: schemaOf(schema, "output"),
    })),
    ...signedHeaders(route),
    ...(route.intent === "needed" ? [INTENT_HEADER, ...ACTIVATION_HEADERS] : []),
    ...(route.proof ? [PROOF_HEADER] : []),
  ];
  const response = responseSchemas[route.name];
  const answer = response === "bytes" ? OCTETS : { "application/json": { schema: schemaOf(response, "output") } };
  const refused = { content: { "application/json": { schema: { [REF]: "#/components/schemas/error" } } }, headers: VERSION_HEADER };
  const statuses = [...new Set([...Object.values(errorStatuses), ...Object.values(failureStatuses)])].sort((a, b) => a - b);
  return {
    operationId: route.name,
    summary: route.summary,
    // A joiner's request carries no credential (rule 127): an empty requirement.
    security: route.callers.map((caller) => (caller === "joiner" ? {} : { [caller]: [] })),
    ...(parameters.length > 0 ? { parameters } : {}),
    ...requestBody(route),
    responses: {
      200: { description: "Accepted", content: answer, headers: response === "bytes" ? { ...VERSION_HEADER, ...READS_USED_HEADER } : VERSION_HEADER },
      ...Object.fromEntries(
        statuses.map((status) => [status, { description: "Refused, or failed: the spec's error table gives each code's status", ...refused }]),
      ),
    },
    ...extension("callers", route.callers),
    ...extension("intent", route.intent),
    ...extension("needs-account", route.needsAccount),
    ...extension("proof", route.proof),
    ...(route.presence ? extension("presence", true) : {}),
    ...extension("body-limit", route.bodyLimit),
  };
}

function requestBody(route: Route): JsonObject {
  if (route.body === undefined) {
    return {};
  }
  const schema = route.joinerBody === undefined || route.body === "bytes" ? route.body : z.union([route.body, route.joinerBody]);
  const content = schema === "bytes" ? OCTETS : { "application/json": { schema: schemaOf(schema, "input") } };
  return { requestBody: { required: true, content } };
}

function header(name: string, description: string, schema: JsonObject, only = "Service requests only (rule 11)"): JsonObject {
  return { name, in: "header", required: false, description: `${description}. ${only}.`, schema };
}

function callersNote(service: boolean, host: boolean): string {
  if (!host) {
    return "Service requests only (rule 11)";
  }
  return service ? "Service and host requests only (rules 11 and 157)" : "Host requests only (rule 157)";
}

/** The routes a host request makes under a move statement (rule 160). */
const MOVED: ReadonlySet<string> = new Set(["get_bundle", "get_blob", "list_records", "get_record", "get_changes"]);

// The headers a route's signed callers carry: a service request's (rule 11), a host request's (rule 157), and the move statement on the routes
// a host request makes under one (rule 160).
function signedHeaders(route: Route): JsonObject[] {
  const service =
    route.callers.includes("service") || route.callers.includes("keyrelease") || route.callers.includes("review") || route.callers.includes("slack");
  const host = route.callers.includes("host");
  if (!service && !host) {
    return [];
  }
  const only = callersNote(service, host);
  return [...(service ? [KEY_HEADER, BODY_DIGEST] : []), ...SIGNED_HEADERS.map((made) => made(only)), ...(host && MOVED.has(route.name) ? [MOVE_HEADER] : [])];
}

function encodedBytes(limit: number): JsonObject {
  return { type: "string", minLength: 2, maxLength: Math.ceil((limit * 4) / 3), pattern: BASE64URL };
}

function pathParams(path: string): string[] {
  return [...path.matchAll(/\{([a-z]+)\}/g)].map((match) => match[1] ?? "");
}

function schemaOf(schema: z.ZodType, io: "input" | "output"): JsonObject {
  const generated: JsonObject = z.toJSONSchema(schema, { target: "draft-2020-12", io, unrepresentable: "any" });
  return Object.fromEntries(Object.entries(generated).filter(([key]) => key !== "$schema"));
}

// Specification extensions carry what OpenAPI has no field for; their names aren't identifiers, so they're built here.
function extension(name: string, value: unknown): JsonObject {
  return { [`x-sylo-${name}`]: value };
}
