// Whether every value one JSON Schema accepts, another accepts too, for the store-compat tests: a request body the shipped app sends must still be accepted
// (the shipped schema inside the current one), and a response the backend now sends must still be read by the shipped app (the current schema inside the shipped
// one). It reads the part of JSON Schema that zod's `toJSONSchema` writes for the wire (types, enums, constants, nested members and what they require, closed objects,
// arrays, unions, and the bounds, patterns and formats of strings and numbers), and where it cannot tell that one schema fits inside the other, it says so: the
// answer is a list of problems, each with the path to it, and an empty one means it fits.

/** A JSON Schema as zod writes it; only what the comparison reads is named. */
export interface Schema {
  // biome-ignore lint/style/useNamingConvention: a JSON Schema keyword
  readonly $ref?: string;
  // biome-ignore lint/style/useNamingConvention: a JSON Schema keyword
  readonly $defs?: { readonly [name: string]: Schema };
  readonly type?: string | readonly string[];
  readonly enum?: readonly unknown[];
  readonly const?: unknown;
  readonly properties?: { readonly [name: string]: Schema };
  readonly required?: readonly string[];
  readonly additionalProperties?: Schema | boolean;
  readonly items?: Schema | boolean;
  readonly prefixItems?: readonly Schema[];
  readonly anyOf?: readonly Schema[];
  readonly oneOf?: readonly Schema[];
  readonly allOf?: readonly Schema[];
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly pattern?: string;
  readonly format?: string;
  readonly minimum?: number;
  readonly maximum?: number;
  readonly exclusiveMinimum?: number;
  readonly exclusiveMaximum?: number;
  readonly multipleOf?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly uniqueItems?: boolean;
  readonly minProperties?: number;
}

type Node = Schema | boolean;

const MAX_DEPTH = 40;
const INFINITY = Number.POSITIVE_INFINITY;

/** The two roots a `$ref` is looked up in, and where problems go. */
interface Context {
  readonly innerRoot: Schema;
  readonly outerRoot: Schema;
  readonly problems: string[];
}

/** The problems with `inner` not fitting inside `outer`: each is "<path>: <what differs>"; none means every value `inner` accepts, `outer` accepts. */
export function notWithin(inner: Schema, outer: Schema): string[] {
  const context: Context = { innerRoot: inner, outerRoot: outer, problems: [] };
  within(context, inner, outer, "$", 0);
  return context.problems;
}

function say(context: Context, path: string, what: string): void {
  context.problems.push(`${path}: ${what}`);
}

function resolve(node: Node, root: Schema): Node {
  let current = node;
  for (let hops = 0; hops < MAX_DEPTH && typeof current === "object" && current.$ref !== undefined; hops += 1) {
    const found = current.$ref === "#" ? root : root.$defs?.[current.$ref.replace(/^#\/\$defs\//, "")];
    if (found === undefined) {
      return current;
    }
    current = found;
  }
  return current;
}

function isEmpty(schema: Schema): boolean {
  return Object.keys(schema).every((key) => key === "$schema" || key === "$defs");
}

function within(context: Context, innerNode: Node, outerNode: Node, path: string, depth: number): void {
  if (depth > MAX_DEPTH) {
    return;
  }
  const inner = resolve(innerNode, context.innerRoot);
  const outer = resolve(outerNode, context.outerRoot);
  if (outer === true || inner === false || (typeof outer === "object" && isEmpty(outer))) {
    return;
  }
  if (outer === false) {
    say(context, path, "nothing is accepted any more");
    return;
  }
  const a = inner === true ? {} : inner;
  if (splitInner(context, a, outer, path, depth) || intoOuterParts(context, a, outer, path, depth)) {
    return;
  }
  plain(context, a, outer, path);
  members(context, a, outer, path, depth);
}

/** An inner schema that is several forms (a union, an intersection, `string | null`) fits when each form does. */
function splitInner(context: Context, a: Schema, outer: Schema, path: string, depth: number): boolean {
  const branches = [...(a.anyOf ?? []), ...(a.oneOf ?? [])];
  if (branches.length > 0) {
    for (const [index, branch] of branches.entries()) {
      within(context, branch, outer, `${path}|${index}`, depth + 1);
    }
    return true;
  }
  if (a.allOf !== undefined) {
    // A value in all of them is in each: it fits when the parts together fit, which is what zod's `.and()` and `.extend()` write (members added up).
    within(context, mergeAll(a), outer, path, depth + 1);
    return true;
  }
  if (Array.isArray(a.type) && a.type.length > 1) {
    for (const kind of a.type) {
      within(context, { ...a, type: kind }, outer, `${path}<${kind}>`, depth + 1);
    }
    return true;
  }
  return false;
}

/** An outer schema that is an intersection takes the inner one when every part does; a union, when some branch does. */
function intoOuterParts(context: Context, a: Schema, b: Schema, path: string, depth: number): boolean {
  if (b.allOf !== undefined) {
    for (const part of b.allOf) {
      within(context, a, part, path, depth + 1);
    }
    return true;
  }
  const branches = [...(b.anyOf ?? []), ...(b.oneOf ?? [])];
  if (branches.length === 0) {
    return false;
  }
  const fits = branches.some((branch) => {
    const trial: Context = { ...context, problems: [] };
    within(trial, a, branch, path, depth + 1);
    return trial.problems.length === 0;
  });
  if (!fits) {
    say(context, path, `fits none of the ${branches.length} forms it is now allowed to take`);
  }
  return true;
}

function plain(context: Context, a: Schema, b: Schema, path: string): void {
  kinds(context, a, b, path);
  values(context, a, b, path);
  // What bounds a kind is compared only when the inner schema can be that kind: a text that became a number has said so already.
  const can = typesOf(a);
  const could = (...names: string[]): boolean => can.length === 0 || can.some((kind) => names.includes(kind));
  if (could("string")) {
    strings(context, a, b, path);
  }
  if (could("number", "integer")) {
    numbers(context, a, b, path);
  }
  if (could("array")) {
    arrays(context, a, b, path);
  }
}

function members(context: Context, a: Schema, b: Schema, path: string, depth: number): void {
  const can = typesOf(a);
  if (can.length === 0 || can.includes("array")) {
    items(context, a, b, path, depth);
  }
  if (can.length === 0 || can.includes("object")) {
    objects(context, a, b, path, depth);
  }
}

function listOf(type: string | readonly string[]): readonly string[] {
  return typeof type === "string" ? [type] : type;
}

function kindOf(value: unknown): string {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  return typeof value === "number" && Number.isInteger(value) ? "integer" : typeof value;
}

/** The kinds of value a schema accepts: its `type`, or those of the constants it names; none when it does not say. */
function typesOf(schema: Schema): string[] {
  if (schema.type !== undefined) {
    return [...listOf(schema.type)];
  }
  const given = schema.const !== undefined ? [schema.const] : schema.enum;
  if (given !== undefined) {
    return [...new Set(given.map(kindOf))];
  }
  if (schema.properties !== undefined || schema.required !== undefined) {
    return ["object"];
  }
  return schema.items !== undefined || schema.prefixItems !== undefined ? ["array"] : [];
}

function kinds(context: Context, a: Schema, b: Schema, path: string): void {
  if (b.type === undefined) {
    return;
  }
  const was = typesOf(a);
  const now = new Set(listOf(b.type));
  if (was.length === 0) {
    say(context, path, `any kind of value used to be accepted, now only ${[...now].join(" or ")}`);
    return;
  }
  const lost = was.filter((kind) => !now.has(kind) && !(kind === "integer" && now.has("number")));
  if (lost.length > 0) {
    say(context, path, `${lost.join(" or ")} is no longer a kind it takes (${[...now].join(" or ")})`);
  }
}

function values(context: Context, a: Schema, b: Schema, path: string): void {
  const allowed = b.const !== undefined ? [b.const] : b.enum;
  if (allowed === undefined) {
    return;
  }
  const given = a.const !== undefined ? [a.const] : a.enum;
  if (given === undefined) {
    say(context, path, `any value used to be accepted, now only ${JSON.stringify(allowed)}`);
    return;
  }
  const lost = given.filter((value) => !allowed.some((each) => JSON.stringify(each) === JSON.stringify(value)));
  if (lost.length > 0) {
    say(context, path, `${JSON.stringify(lost)} not among ${JSON.stringify(allowed)}`);
  }
}

function strings(context: Context, a: Schema, b: Schema, path: string): void {
  if (b.maxLength !== undefined && (a.maxLength ?? INFINITY) > b.maxLength) {
    say(context, path, `longest text ${a.maxLength ?? "unbounded"} > ${b.maxLength}`);
  }
  if (b.minLength !== undefined && (a.minLength ?? 0) < b.minLength) {
    say(context, path, `shortest text ${a.minLength ?? 0} < ${b.minLength}`);
  }
  if (b.pattern !== undefined && a.pattern !== b.pattern) {
    say(context, path, `pattern ${a.pattern ?? "(none)"} vs ${b.pattern}`);
  }
  if (b.format !== undefined && a.format !== b.format) {
    say(context, path, `format ${a.format ?? "(none)"} vs ${b.format}`);
  }
}

function low(s: Schema): number {
  return Math.max(s.minimum ?? -INFINITY, s.exclusiveMinimum ?? -INFINITY);
}

function high(s: Schema): number {
  return Math.min(s.maximum ?? INFINITY, s.exclusiveMaximum ?? INFINITY);
}

function numbers(context: Context, a: Schema, b: Schema, path: string): void {
  if (low(a) < low(b)) {
    say(context, path, `smallest number ${low(a)} < ${low(b)}`);
  }
  if (high(a) > high(b)) {
    say(context, path, `largest number ${high(a)} > ${high(b)}`);
  }
  if (b.multipleOf !== undefined && a.multipleOf !== b.multipleOf) {
    say(context, path, `multipleOf ${a.multipleOf ?? "(none)"} vs ${b.multipleOf}`);
  }
}

function arrays(context: Context, a: Schema, b: Schema, path: string): void {
  if (b.maxItems !== undefined && (a.maxItems ?? INFINITY) > b.maxItems) {
    say(context, path, `most items ${a.maxItems ?? "unbounded"} > ${b.maxItems}`);
  }
  if (b.minItems !== undefined && (a.minItems ?? 0) < b.minItems) {
    say(context, path, `fewest items ${a.minItems ?? 0} < ${b.minItems}`);
  }
  if (b.uniqueItems === true && a.uniqueItems !== true) {
    say(context, path, "items must now be unique");
  }
}

function items(context: Context, a: Schema, b: Schema, path: string, depth: number): void {
  if (b.items !== undefined && b.items !== false) {
    within(context, a.items ?? {}, b.items, `${path}[]`, depth + 1);
  }
  for (const [index, item] of (b.prefixItems ?? []).entries()) {
    within(context, a.prefixItems?.[index] ?? {}, item, `${path}[${index}]`, depth + 1);
  }
}

/** Where a member the inner object may carry goes in the outer one: its own entry, the outer's catch-all, or nowhere (a closed object refuses it). */
function slotFor(b: Schema, name: string): Node | undefined {
  const named = b.properties?.[name];
  if (named !== undefined) {
    return named;
  }
  if (b.additionalProperties === false) {
    return undefined;
  }
  return b.additionalProperties === undefined ? true : b.additionalProperties;
}

function objects(context: Context, a: Schema, b: Schema, path: string, depth: number): void {
  if (b.properties === undefined && b.required === undefined && b.additionalProperties === undefined) {
    return;
  }
  for (const [name, member] of Object.entries(a.properties ?? {})) {
    const slot = slotFor(b, name);
    if (slot === undefined) {
      say(context, `${path}.${name}`, "a member that is no longer taken (the object is closed)");
    } else {
      within(context, member, slot, `${path}.${name}`, depth + 1);
    }
  }
  for (const name of b.required ?? []) {
    if (!(a.required ?? []).includes(name)) {
      say(context, `${path}.${name}`, "now required, and was optional or absent");
    }
  }
}

/** An intersection's members folded into one schema, their members and what they require added together (zod's `.and()` and `.extend()` write these). */
function mergeAll(schema: Schema): Schema {
  const { allOf = [], ...rest } = schema;
  const properties: { [name: string]: Schema } = { ...(rest.properties ?? {}) };
  const required = new Set(rest.required ?? []);
  let merged: Schema = { ...rest };
  for (const part of allOf) {
    Object.assign(properties, part.properties ?? {});
    for (const name of part.required ?? []) {
      required.add(name);
    }
    merged = { ...part, ...merged };
  }
  return { ...merged, properties, required: [...required] };
}
