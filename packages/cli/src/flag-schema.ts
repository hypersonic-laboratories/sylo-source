// An action's flags as JSON Schema, and the check every schema shown to a model or provider passes (docs/specs/commands/v1.md, rules 32 and 33).
// Tool calling breaks on composition, literals and tuples in some providers, so the check allows a short list of plain keywords and nothing else.
import { type ActionDefinition, type FlagDefinition, shownFlags } from "./definition.ts";
import { codePointLength } from "./text.ts";

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/** The action's flags, `offset` included when it's paged, as one JSON Schema object. */
export function flagJsonSchema(definition: ActionDefinition): JsonObject {
  const flags = shownFlags(definition);
  const required = flags.filter((flag) => flag.type !== "boolean" && flag.required === true).map((flag) => flag.name);
  return {
    type: "object",
    properties: Object.fromEntries(flags.map((flag) => [flag.name, propertySchema(flag)])),
    ...(required.length === 0 ? {} : { required }),
    additionalProperties: false,
  };
}

function propertySchema(flag: FlagDefinition): JsonObject {
  const { type, ...constraints } = valueSchema(flag);
  if (flag.type !== "boolean" && flag.maxItems !== undefined) {
    return { type: "array", description: flag.description, items: { type, ...constraints }, minItems: 1, maxItems: flag.maxItems };
  }
  const fallback = flag.type === "boolean" ? false : flag.default;
  return { type, description: flag.description, ...constraints, ...(fallback === undefined ? {} : { default: fallback }) };
}

function valueSchema(flag: FlagDefinition): { readonly type: string } & JsonObject {
  if (flag.type === "boolean") {
    return { type: "boolean" };
  }
  if (flag.type === "integer") {
    return { type: "integer", ...(flag.min === undefined ? {} : { minimum: flag.min }), ...(flag.max === undefined ? {} : { maximum: flag.max }) };
  }
  if (flag.values !== undefined) {
    return { type: "string", enum: [...flag.values] };
  }
  return { type: "string", minLength: 1, ...(flag.maxLength === undefined ? {} : { maxLength: flag.maxLength }) };
}

// In reporting order: the first that applies anywhere in the document is the one reported.
export const FLAG_SCHEMA_ERROR_CODES = ["forbidden_keyword", "tuple", "type_union", "unsupported_keyword", "invalid_schema"] as const;
export type FlagSchemaErrorCode = (typeof FLAG_SCHEMA_ERROR_CODES)[number];

/** `path` points the author at the problem, written from the root `$`; it isn't part of the contract. */
export type FlagSchemaCheck = { readonly ok: true } | { readonly ok: false; readonly code: FlagSchemaErrorCode; readonly path: string };

type Place = "root" | "property" | "items";
type Members = Readonly<Record<string, unknown>>;

interface SchemaNode {
  readonly members: Members;
  readonly place: Place;
  readonly path: string;
}

interface Problem {
  readonly code: FlagSchemaErrorCode;
  readonly path: string;
}

const FORBIDDEN: ReadonlySet<string> = new Set(["anyOf", "oneOf", "allOf", "const", "not"]);

// Keyed by `type` through a Map, so a `type` such as "constructor" finds nothing rather than something on Object.prototype.
const ALLOWED: ReadonlyMap<Place, ReadonlyMap<string, ReadonlySet<string>>> = new Map([
  ["root", new Map([["object", new Set(["type", "description", "properties", "required", "additionalProperties"])]])],
  [
    "property",
    new Map([
      ["string", new Set(["type", "description", "enum", "minLength", "maxLength", "default"])],
      ["integer", new Set(["type", "description", "minimum", "maximum", "default"])],
      ["boolean", new Set(["type", "description", "default"])],
      ["array", new Set(["type", "description", "items", "minItems", "maxItems"])],
    ]),
  ],
  [
    "items",
    new Map([
      ["string", new Set(["type", "description", "enum", "minLength", "maxLength"])],
      ["integer", new Set(["type", "description", "minimum", "maximum"])],
    ]),
  ],
]);

export function checkFlagSchema(schema: unknown): FlagSchemaCheck {
  if (!isObject(schema)) {
    return { ok: false, code: "invalid_schema", path: "$" };
  }
  const problems = walk(schema).flatMap(nodeProblems);
  let first: Problem | undefined;
  for (const problem of problems) {
    if (first === undefined || FLAG_SCHEMA_ERROR_CODES.indexOf(problem.code) < FLAG_SCHEMA_ERROR_CODES.indexOf(first.code)) {
      first = problem;
    }
  }
  return first === undefined ? { ok: true } : { ok: false, ...first };
}

// Nodes are the root, the values of any node's `properties` object, and any node's `items` object, whatever their parent's type.
function walk(root: Members): SchemaNode[] {
  const nodes: SchemaNode[] = [];
  const visit = (members: Members, place: Place, path: string): void => {
    nodes.push({ members, place, path });
    const properties = own(members, "properties");
    if (isObject(properties)) {
      for (const [name, value] of Object.entries(properties)) {
        if (isObject(value)) {
          visit(value, "property", `${path}.properties.${name}`);
        }
      }
    }
    const items = own(members, "items");
    if (isObject(items)) {
      visit(items, "items", `${path}.items`);
    }
  };
  visit(root, "root", "$");
  return nodes;
}

function nodeProblems(node: SchemaNode): Problem[] {
  const { members, place, path } = node;
  const problems: Problem[] = [];
  const add = (code: FlagSchemaErrorCode): void => {
    problems.push({ code, path });
  };
  const names = Object.keys(members);
  if (names.some((name) => FORBIDDEN.has(name))) {
    add("forbidden_keyword");
  }
  if (Object.hasOwn(members, "prefixItems") || Array.isArray(own(members, "items"))) {
    add("tuple");
  }
  const type = own(members, "type");
  if (Array.isArray(type)) {
    add("type_union");
  }
  const allowed = typeof type === "string" ? ALLOWED.get(place)?.get(type) : undefined;
  if (allowed === undefined || typeof type !== "string") {
    add("invalid_schema");
    return problems;
  }
  if (names.some((name) => !allowed.has(name))) {
    add("unsupported_keyword");
  }
  if (!isValidNode(members, type)) {
    add("invalid_schema");
  }
  return problems;
}

// Only members the node's type allows are looked at here; any other is already an unsupported keyword.
function isValidNode(members: Members, type: string): boolean {
  const description = own(members, "description");
  if (description !== undefined && typeof description !== "string") {
    return false;
  }
  switch (type) {
    case "object":
      return isValidRoot(members);
    case "string":
      return isValidString(members);
    case "integer":
      return isValidInteger(members);
    case "boolean": {
      const fallback = own(members, "default");
      return fallback === undefined || typeof fallback === "boolean";
    }
    default:
      return isValidArray(members);
  }
}

function isValidRoot(members: Members): boolean {
  const properties = own(members, "properties");
  if (!isObject(properties) || !Object.values(properties).every(isObject) || own(members, "additionalProperties") !== false) {
    return false;
  }
  const required = own(members, "required");
  if (required === undefined) {
    return true;
  }
  return (
    Array.isArray(required) &&
    new Set(required).size === required.length &&
    required.every((name: unknown) => typeof name === "string" && Object.hasOwn(properties, name))
  );
}

function isValidString(members: Members): boolean {
  const bounds = lengthBounds(members, "minLength", "maxLength");
  const choices = own(members, "enum");
  const isEnumValid =
    choices === undefined ||
    (Array.isArray(choices) &&
      choices.length >= 2 &&
      choices.every((choice: unknown) => typeof choice === "string") &&
      new Set(choices).size === choices.length);
  if (bounds === undefined || !isEnumValid) {
    return false;
  }
  const fallback = own(members, "default");
  if (fallback === undefined) {
    return true;
  }
  if (typeof fallback !== "string" || (Array.isArray(choices) && !choices.includes(fallback))) {
    return false;
  }
  const length = codePointLength(fallback);
  return length >= bounds.min && length <= bounds.max;
}

function isValidInteger(members: Members): boolean {
  const minimum = own(members, "minimum") ?? Number.MIN_SAFE_INTEGER;
  const maximum = own(members, "maximum") ?? Number.MAX_SAFE_INTEGER;
  if (!Number.isSafeInteger(minimum) || !Number.isSafeInteger(maximum) || typeof minimum !== "number" || typeof maximum !== "number" || minimum > maximum) {
    return false;
  }
  const fallback = own(members, "default");
  return fallback === undefined || (typeof fallback === "number" && Number.isSafeInteger(fallback) && fallback >= minimum && fallback <= maximum);
}

function isValidArray(members: Members): boolean {
  return isObject(own(members, "items")) && lengthBounds(members, "minItems", "maxItems") !== undefined;
}

function lengthBounds(members: Members, lower: string, upper: string): { readonly min: number; readonly max: number } | undefined {
  const min = own(members, lower) ?? 0;
  const max = own(members, upper) ?? Number.MAX_SAFE_INTEGER;
  if (typeof min !== "number" || typeof max !== "number" || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 0 || min > max) {
    return undefined;
  }
  return { min, max };
}

function own(members: Members, name: string): unknown {
  return Object.hasOwn(members, name) ? members[name] : undefined;
}

function isObject(value: unknown): value is Members {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
