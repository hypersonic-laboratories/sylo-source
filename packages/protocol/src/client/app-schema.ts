// The JSON Schema an app may ask the AI to hold its answer to (the apps spec, rule 18): a small, closed subset, so the host checks it before anything is
// sent, the provider's strict mode accepts every schema an app can write, and the answer is checked here against the same text. Pure, so the Hub's build,
// an app's kit and the person's Sylo read one rule. Nothing here throws: a schema that breaks the subset, or an answer that breaks the schema, is a plain `false`.
import { utf8Length } from "./hub-app.ts";

/** The most levels of nodes a schema may have (the root is the first), nodes in all, bytes as `JSON.stringify` writes it, and nodes `checkAgainst` visits. */
export const MAX_SCHEMA_DEPTH = 5;
export const MAX_SCHEMA_NODES = 128;
export const MAX_SCHEMA_BYTES = 8192;
export const MAX_SCHEMA_VISITS = 100_000;
/** The most bytes the schema may weigh in the strict form a provider is sent (`toProviderSchema`): it lists every name again in `required`, and the model layer refuses a response format over 16000 characters. */
export const MAX_PROVIDER_SCHEMA_BYTES = 15_000;
/** The longest `description`, enum list and enum word, and the most properties, the most `maxItems` and the longest `maxLength` a node may name. */
export const MAX_SCHEMA_DESCRIPTION = 200;
export const MAX_SCHEMA_ENUM = 64;
export const MAX_SCHEMA_ENUM_WORD = 200;
export const MAX_SCHEMA_PROPERTIES = 32;
export const MAX_SCHEMA_ITEMS = 1000;
export const MAX_SCHEMA_STRING = 24_000;

const TYPES = ["string", "number", "integer", "boolean", "null", "array", "object"] as const;
type SchemaType = (typeof TYPES)[number];
const PROPERTY_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u;

/** One node of an app's schema, as read: a fresh plain object that shares nothing with what the app sent. */
export interface AppSchemaNode {
  readonly type: SchemaType | readonly [SchemaType, "null"];
  readonly description?: string;
  readonly enum?: readonly string[];
  readonly maxLength?: number;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly items?: AppSchemaNode;
  readonly maxItems?: number;
  /** In the order given. Every property is required and no other is allowed. */
  readonly properties?: readonly (readonly [string, AppSchemaNode])[];
}

type Building = { -readonly [K in keyof AppSchemaNode]: AppSchemaNode[K] };

export type SchemaRead = { readonly ok: true; readonly schema: AppSchemaNode } | { readonly ok: false; readonly problem: string };

const KEYWORDS: Readonly<Record<SchemaType, readonly string[]>> = {
  string: ["enum", "maxLength"],
  number: ["minimum", "maximum"],
  integer: ["minimum", "maximum"],
  boolean: [],
  null: [],
  array: ["items", "maxItems"],
  object: ["properties"],
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isType = (value: unknown): value is SchemaType => typeof value === "string" && (TYPES as readonly string[]).includes(value);
const whole = (value: unknown, least: number, most: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= least && value <= most;

interface Work {
  readonly source: unknown;
  readonly depth: number;
  readonly put: (node: AppSchemaNode) => void;
}

/**
 * An app's schema read against the subset: the root is an `object` or an `array`; a node holds `type` (one word, or `[T, "null"]` for a nullable `T`), an
 * optional `description` and only the keywords its type lists (`string`: `enum`, `maxLength`; `number` and `integer`: `minimum`, `maximum`; `array`: `items`,
 * `maxItems`; `object`: `properties`, every one required, no others); no `$ref`, `oneOf`, `anyOf`, `allOf`, `pattern`, `format`, `additionalProperties`,
 * `required` or `default`; at most 5 levels, 128 nodes and 8192 bytes. The answer is a copy: what the app sent is read once, here, and never again.
 */
export function readAppSchema(source: unknown): SchemaRead {
  try {
    return readRoot(source);
  } catch {
    // A getter or a proxy that throws is a schema that cannot be read.
    return { ok: false, problem: "the schema cannot be read" };
  }
}

function readRoot(source: unknown): SchemaRead {
  if (!isRecord(source) || (source.type !== "object" && source.type !== "array")) {
    return { ok: false, problem: "the schema's root is an object or an array" };
  }
  let nodes = 0;
  let root: AppSchemaNode | undefined;
  // Iterative and first in, first out (so properties keep their order), so a deep or cyclic schema is stopped by the counts and never by the stack.
  const queue: Work[] = [{ source, depth: 1, put: (node) => (root = node) }];
  for (let at = 0; at < queue.length; at += 1) {
    const next = queue[at] as Work;
    nodes += 1;
    if (nodes > MAX_SCHEMA_NODES) {
      return { ok: false, problem: `the schema has more than ${MAX_SCHEMA_NODES} nodes` };
    }
    if (next.depth > MAX_SCHEMA_DEPTH) {
      return { ok: false, problem: `the schema is deeper than ${MAX_SCHEMA_DEPTH}` };
    }
    const read = readNode(next.source, next.depth, queue);
    if (typeof read === "string") {
      return { ok: false, problem: read };
    }
    next.put(read);
  }
  if (root === undefined) {
    return { ok: false, problem: "the schema is empty" };
  }
  // The bytes are those of the schema as the app wrote it, once the walk has shown it is no loop.
  let written: string;
  try {
    written = JSON.stringify(source);
  } catch {
    return { ok: false, problem: "the schema is not JSON" };
  }
  if (utf8Length(written) > MAX_SCHEMA_BYTES) {
    return { ok: false, problem: `the schema is over ${MAX_SCHEMA_BYTES} bytes` };
  }
  if (utf8Length(JSON.stringify(toProviderSchema(root))) > MAX_PROVIDER_SCHEMA_BYTES) {
    return { ok: false, problem: "the schema is too large once every property is listed as required" };
  }
  return { ok: true, schema: root };
}

// One node read into a fresh object, its children queued to be read into theirs; or the first thing wrong with it. A node is built before its children exist, so
// it holds a mutable list its children are put into as they are read.
function readNode(source: unknown, depth: number, queue: Work[]): AppSchemaNode | string {
  if (!isRecord(source)) {
    return "a node is an object";
  }
  const kind = readType(source.type);
  if (kind === undefined) {
    return "a node's type is one of string, number, integer, boolean, null, array or object, or a list of that and null";
  }
  const base = Array.isArray(source.type) ? (source.type[0] as SchemaType) : (source.type as SchemaType);
  const allowed = ["type", "description", ...KEYWORDS[base]];
  for (const key of Object.keys(source)) {
    if (!allowed.includes(key)) {
      return `a ${base} node does not take ${key.length > 24 ? "that" : key}`;
    }
  }
  if (source.description !== undefined && (typeof source.description !== "string" || source.description.length > MAX_SCHEMA_DESCRIPTION)) {
    return `a description is text of at most ${MAX_SCHEMA_DESCRIPTION} characters`;
  }
  const node: Building = {
    type: kind,
    ...(source.description === undefined ? {} : { description: source.description }),
  };
  const problem = readKeywords(source, base, node, depth, queue);
  return problem ?? node;
}

function readType(type: unknown): SchemaType | readonly [SchemaType, "null"] | undefined {
  if (isType(type)) {
    return type;
  }
  if (Array.isArray(type) && type.length === 2 && isType(type[0]) && type[0] !== "null" && type[1] === "null") {
    return [type[0], "null"];
  }
  return undefined;
}

function readStringKeywords(source: Record<string, unknown>, node: Building): string | undefined {
  const words = source.enum;
  if (words !== undefined) {
    if (!isWordList(words)) {
      return `an enum is 1 to ${MAX_SCHEMA_ENUM} words of at most ${MAX_SCHEMA_ENUM_WORD} characters`;
    }
    node.enum = [...words];
  }
  if (source.maxLength !== undefined) {
    if (!whole(source.maxLength, 1, MAX_SCHEMA_STRING)) {
      return `maxLength is a whole number from 1 to ${MAX_SCHEMA_STRING}`;
    }
    node.maxLength = source.maxLength;
  }
  return undefined;
}

function isWordList(words: unknown): words is string[] {
  return (
    Array.isArray(words) &&
    words.length >= 1 &&
    words.length <= MAX_SCHEMA_ENUM &&
    words.every((word) => typeof word === "string" && word.length <= MAX_SCHEMA_ENUM_WORD)
  );
}

function readNumberKeywords(source: Record<string, unknown>, node: Building): string | undefined {
  for (const key of ["minimum", "maximum"] as const) {
    const bound = source[key];
    if (bound !== undefined) {
      if (typeof bound !== "number" || !Number.isFinite(bound)) {
        return `${key} is a number`;
      }
      node[key] = bound;
    }
  }
  return undefined;
}

function readArrayKeywords(source: Record<string, unknown>, node: Building, depth: number, queue: Work[]): string | undefined {
  if (source.items === undefined) {
    return "an array names its items";
  }
  if (source.maxItems !== undefined) {
    if (!whole(source.maxItems, 1, MAX_SCHEMA_ITEMS)) {
      return `maxItems is a whole number from 1 to ${MAX_SCHEMA_ITEMS}`;
    }
    node.maxItems = source.maxItems;
  }
  queue.push({ source: source.items, depth: depth + 1, put: (child) => (node.items = child) });
  return undefined;
}

function readObjectKeywords(source: Record<string, unknown>, node: Building, depth: number, queue: Work[]): string | undefined {
  const properties = source.properties;
  if (!isRecord(properties)) {
    return "an object names its properties";
  }
  const names = Object.keys(properties);
  if (names.length < 1 || names.length > MAX_SCHEMA_PROPERTIES || names.some((name) => !PROPERTY_NAME.test(name))) {
    return `an object has 1 to ${MAX_SCHEMA_PROPERTIES} properties named with letters, digits and underscores`;
  }
  const list: (readonly [string, AppSchemaNode])[] = [];
  node.properties = list;
  for (const name of names) {
    queue.push({ source: properties[name], depth: depth + 1, put: (child) => list.push([name, child]) });
  }
  return undefined;
}

function readKeywords(source: Record<string, unknown>, base: SchemaType, node: Building, depth: number, queue: Work[]): string | undefined {
  switch (base) {
    case "string":
      return readStringKeywords(source, node);
    case "number":
    case "integer":
      return readNumberKeywords(source, node);
    case "array":
      return readArrayKeywords(source, node, depth, queue);
    case "object":
      return readObjectKeywords(source, node, depth, queue);
    default:
      return undefined;
  }
}

// The types a node accepts, with `null` last when it is nullable.
const typesOf = (node: AppSchemaNode): readonly SchemaType[] => (typeof node.type === "string" ? [node.type] : node.type);
const nullable = (node: AppSchemaNode): boolean => typesOf(node).includes("null") && node.type !== "null";

/**
 * The schema in the strict form OpenAI and OpenRouter take (`response_format`): every object lists all its properties in `required` and forbids others.
 * That is the strict-mode subset, so a strict provider accepts every schema an app can write. A nullable string with an `enum` lists `null` in it too, as a
 * strict provider reads an enum before the type.
 */
export function toProviderSchema(schema: AppSchemaNode): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type: typeof schema.type === "string" ? schema.type : [...schema.type],
    ...(schema.description === undefined ? {} : { description: schema.description }),
  };
  if (schema.enum !== undefined) {
    out.enum = nullable(schema) ? [...schema.enum, null] : [...schema.enum];
  }
  if (schema.maxLength !== undefined) {
    out.maxLength = schema.maxLength;
  }
  if (schema.minimum !== undefined) {
    out.minimum = schema.minimum;
  }
  if (schema.maximum !== undefined) {
    out.maximum = schema.maximum;
  }
  if (schema.maxItems !== undefined) {
    out.maxItems = schema.maxItems;
  }
  if (schema.items !== undefined) {
    out.items = toProviderSchema(schema.items);
  }
  if (schema.properties !== undefined) {
    // `fromEntries` defines each name as an own property, so a name such as `__proto__` is a property and not a prototype.
    out.properties = Object.fromEntries(schema.properties.map(([name, child]) => [name, toProviderSchema(child)]));
    out.required = schema.properties.map(([name]) => name);
    out.additionalProperties = false;
  }
  return out;
}

const codePoints = (text: string): number => {
  let count = 0;
  for (const _char of text) {
    count += 1;
  }
  return count;
};

// Whether `value` is a JSON value of one of the node's types and meets every bound it names; the children are for the caller to visit.
function holds(node: AppSchemaNode, value: unknown): boolean {
  if (value === null) {
    return typesOf(node).includes("null");
  }
  const type = typesOf(node)[0];
  switch (type) {
    case "string":
      return (
        typeof value === "string" &&
        (node.enum === undefined || node.enum.includes(value)) &&
        (node.maxLength === undefined || codePoints(value) <= node.maxLength)
      );
    case "number":
    case "integer":
      return (
        typeof value === "number" &&
        Number.isFinite(value) &&
        (type === "number" || Number.isInteger(value)) &&
        (node.minimum === undefined || value >= node.minimum) &&
        (node.maximum === undefined || value <= node.maximum)
      );
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value) && (node.maxItems === undefined || value.length <= node.maxItems);
    case "object": {
      if (!isRecord(value) || node.properties === undefined) {
        return false;
      }
      // Own keys of the parsed value, never read through the prototype: `__proto__` and `constructor` are names like any other.
      const keys = Object.keys(value);
      return keys.length === node.properties.length && node.properties.every(([name]) => Object.hasOwn(value, name));
    }
    default:
      return false;
  }
}

// The children of a value that `holds` accepted, each with the node it is to meet.
function pushChildren(stack: [AppSchemaNode, unknown][], node: AppSchemaNode, each: unknown): void {
  if (node.items !== undefined && Array.isArray(each)) {
    for (const item of each as unknown[]) {
      stack.push([node.items, item]);
    }
  } else if (node.properties !== undefined && isRecord(each)) {
    for (const [name, child] of node.properties) {
      stack.push([child, Object.getOwnPropertyDescriptor(each, name)?.value]);
    }
  }
}

/**
 * Whether `value` is an answer to `schema`: every bound holds, every property is there and none is extra. Never throws, and visits at most `MAX_SCHEMA_VISITS`
 * values (iteratively, so a deep answer cannot overflow the stack) before it says no.
 */
export function checkAgainst(schema: AppSchemaNode, value: unknown): boolean {
  const stack: [AppSchemaNode, unknown][] = [[schema, value]];
  let visits = 0;
  try {
    for (let next = stack.pop(); next !== undefined; next = stack.pop()) {
      const [node, each] = next;
      visits += 1;
      if (visits > MAX_SCHEMA_VISITS || !holds(node, each)) {
        return false;
      }
      pushChildren(stack, node, each);
    }
  } catch {
    return false;
  }
  return true;
}
