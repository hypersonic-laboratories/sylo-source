// Parses the shared test-vector files under docs/specs (format: docs/specs/README.md). Callers read the file themselves, so this
// runs anywhere tests do: Node reads it from disk, a Worker test imports it as text.

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const VERSION = /^[1-9][0-9]{0,8}\.(?:0|[1-9][0-9]{0,8})$/;
const HEX = /^(?:[0-9a-f]{2})*$/;
const INTEGER_LITERAL = /^(?:0|-?[1-9][0-9]*)$/;
const FILE_MEMBERS = ["$schema", "spec", "version", "cases"];
const CASE_MEMBERS = ["id", "description", "operation", "inputs", "expected", "error"];

/** A value in a case's inputs or outputs. Integers stay within plus or minus 2^53 - 1; bytes are written `{"hex": "..."}` in the file. */
export type VectorValue = null | boolean | number | string | Uint8Array | readonly VectorValue[] | VectorFields;

export interface VectorVersion {
  readonly major: number;
  readonly minor: number;
}

interface CaseCommon {
  readonly id: string;
  readonly description: string;
  readonly operation: string;
  readonly inputs: VectorFields;
}

/** A case whose operation must succeed with these outputs. */
export interface ExpectedCase extends CaseCommon {
  readonly expected: VectorFields;
}

/** A case whose operation must fail with this code from the spec's error table. */
export interface ErrorCase extends CaseCommon {
  readonly error: string;
}

export type VectorCase = ExpectedCase | ErrorCase;

export interface VectorFile {
  readonly spec: string;
  readonly version: VectorVersion;
  readonly cases: readonly VectorCase[];
}

/**
 * A claims file: `packages/vectors/coverage.json` holds every TypeScript runner's, wherever the runner lives; `crypto/vectors/coverage.json`
 * the Rust side's. `crypto/vectors/tests/coverage.rs` fails when a case of any vector file is claimed by no runner and isn't pending.
 */
export interface Coverage {
  readonly claims: readonly Claim[];
}

/** One runner's claim on one spec: the operations it runs, and, when it runs only some of their cases, which. */
export interface Claim {
  /** Names the code that runs the cases, such as `backend (apps/api)`, so the coverage table says where each case runs. */
  readonly runner: string;
  /** The runner's file, from the repository root. */
  readonly where: string;
  readonly spec: string;
  readonly operations: readonly string[];
  /** Case ids of those operations; every case of them when absent. */
  readonly cases?: readonly string[];
}

/** The ids of the cases of `file` that `runner` claims, for the runner's own test to compare with the cases it ran. */
export function claimedCases(coverage: Coverage, runner: string, file: VectorFile): string[] {
  const claims = coverage.claims.filter((claim) => claim.runner === runner && claim.spec === file.spec);
  const claimed = (vectorCase: VectorCase) =>
    claims.some((claim) => claim.operations.includes(vectorCase.operation) && (claim.cases === undefined || claim.cases.includes(vectorCase.id)));
  return file.cases.filter(claimed).map((vectorCase) => vectorCase.id);
}

/** The file breaks the format at `path`, written from the root `$`, for example `$.cases[2].inputs.key`. */
export class VectorFormatError extends Error {
  readonly path: string;

  constructor(path: string, problem: string) {
    super(`${path}: ${problem}`);
    this.name = "VectorFormatError";
    this.path = path;
  }
}

/** A check asked for a field that is missing or holds another type. */
export class VectorFieldError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VectorFieldError";
  }
}

/** Named values: a case's inputs or expected outputs, or a nested object. */
export class VectorFields {
  readonly #values: ReadonlyMap<string, VectorValue>;

  constructor(values: ReadonlyMap<string, VectorValue>) {
    this.#values = values;
  }

  names(): string[] {
    return [...this.#values.keys()].sort();
  }

  get(name: string): VectorValue {
    const value = this.#values.get(name);
    if (value === undefined) {
      throw new VectorFieldError(`field \`${name}\` is missing`);
    }
    return value;
  }

  bytes(name: string): Uint8Array {
    return this.#typed(name, "bytes", (value) => (value instanceof Uint8Array ? value : undefined));
  }

  text(name: string): string {
    return this.#typed(name, "text", (value) => (typeof value === "string" ? value : undefined));
  }

  integer(name: string): number {
    return this.#typed(name, "integer", (value) => (typeof value === "number" ? value : undefined));
  }

  boolean(name: string): boolean {
    return this.#typed(name, "boolean", (value) => (typeof value === "boolean" ? value : undefined));
  }

  object(name: string): VectorFields {
    return this.#typed(name, "object", (value) => (value instanceof VectorFields ? value : undefined));
  }

  array(name: string): readonly VectorValue[] {
    return this.#typed(name, "array", (value) => (Array.isArray(value) ? value : undefined));
  }

  #typed<T>(name: string, expected: string, project: (value: VectorValue) => T | undefined): T {
    const value = this.get(name);
    const typed = project(value);
    if (typed === undefined) {
      throw new VectorFieldError(`field \`${name}\` is ${kind(value)}, not ${expected}`);
    }
    return typed;
  }
}

/** The value's type, as the format names it. */
export function kind(value: VectorValue): string {
  if (value === null) {
    return "null";
  }
  if (value instanceof Uint8Array) {
    return "bytes";
  }
  if (value instanceof VectorFields) {
    return "object";
  }
  if (Array.isArray(value)) {
    return "array";
  }
  if (typeof value === "boolean") {
    return "boolean";
  }
  return typeof value === "number" ? "integer" : "text";
}

/**
 * The vector files written in parts, by `<spec>/v<major>`, and how many parts each has. Part 1 is `v<major>.vectors.json`, part n is
 * `v<major>.part<n>.vectors.json`; a file is read as its parts' cases joined in that order (docs/specs/README.md, "Vector files").
 */
export const VECTOR_FILE_PARTS: Readonly<Record<string, number>> = { "crypto-objects/v1": 3 };

/** Where the vector file for a spec's major version lives, relative to the repository root: its first part, when it has parts. */
export function vectorFilePath(spec: string, major: number): string {
  if (!KEBAB.test(spec) || !Number.isSafeInteger(major) || major < 1) {
    throw new RangeError(`no vector file for spec \`${spec}\` major version ${major}`);
  }
  return `docs/specs/${spec}/v${major}.vectors.json`;
}

/** Every part of the vector file for a spec's major version, in order, relative to the repository root; one path for a file in one part. */
export function vectorFilePaths(spec: string, major: number): string[] {
  const first = vectorFilePath(spec, major);
  const parts = VECTOR_FILE_PARTS[`${spec}/v${major}`] ?? 1;
  return [first, ...Array.from({ length: parts - 1 }, (_, index) => `docs/specs/${spec}/v${major}.part${index + 2}.vectors.json`)];
}

/**
 * Checks a vector file's text and returns its cases; `spec` and `major` are what the caller expects the file to hold. A file written in parts
 * is given as its parts' texts in order: each is checked as a file, they hold one version, and a case id is unique across all of them.
 */
export function parseVectorFile(text: string | readonly string[], spec: string, major: number): VectorFile {
  if (typeof text !== "string") {
    return joinParts(text, spec, major);
  }
  const file = members(parseJson(text), "$", FILE_MEMBERS);
  const schema = file.get("$schema");
  if (schema !== undefined) {
    textAt(schema, "$.$schema");
  }
  const name = formed(required(file, "$", "spec"), "$.spec", "a kebab-case name", KEBAB);
  if (name !== spec) {
    throw new VectorFormatError("$.spec", `should be \`${spec}\``);
  }
  const versionText = textAt(required(file, "$", "version"), "$.version");
  if (!VERSION.test(versionText)) {
    throw new VectorFormatError("$.version", "should be major.minor, from 1.0");
  }
  const [majorText, minorText] = versionText.split(".");
  const version = { major: Number(majorText), minor: Number(minorText) };
  if (version.major !== major) {
    throw new VectorFormatError("$.version", `should be major version ${major}`);
  }
  const cases = required(file, "$", "cases");
  if (!Array.isArray(cases)) {
    throw new VectorFormatError("$.cases", "should be an array");
  }
  if (cases.length === 0) {
    throw new VectorFormatError("$.cases", "no cases");
  }
  const ids = new Set<string>();
  return { spec: name, version, cases: cases.map((item: unknown, index) => parseCase(item, `$.cases[${index}]`, ids)) };
}

function joinParts(texts: readonly string[], spec: string, major: number): VectorFile {
  if (texts.length === 0) {
    throw new VectorFormatError("$", "no parts");
  }
  const parts = texts.map((text) => parseVectorFile(text, spec, major));
  const [first] = parts as [VectorFile, ...VectorFile[]];
  const ids = new Set<string>();
  parts.forEach((part, index) => {
    if (part.version.major !== first.version.major || part.version.minor !== first.version.minor) {
      throw new VectorFormatError("$.version", `part ${index + 1} holds another version than part 1`);
    }
    part.cases.forEach((vectorCase, at) => {
      if (ids.has(vectorCase.id)) {
        throw new VectorFormatError(`$.cases[${at}].id`, `part ${index + 1} repeats a case id an earlier part has`);
      }
      ids.add(vectorCase.id);
    });
  });
  return { spec: first.spec, version: first.version, cases: parts.flatMap((part) => part.cases) };
}

interface ParseContext {
  readonly source?: string;
}

// The reviver sees each number's source text, so 1.0, 1e2, -0 and unsafe integers are refused, as the Rust loader does, not rounded.
// It also refuses lone surrogates, which JSON.parse accepts and serde_json doesn't. Text that isn't JSON throws a SyntaxError.
function parseJson(text: string): unknown {
  return JSON.parse(text, (key: string, value: unknown, context?: ParseContext): unknown => {
    if (!key.isWellFormed() || (typeof value === "string" && !value.isWellFormed())) {
      throw new VectorFormatError("$", `text near member \`${key}\` isn't well-formed Unicode`);
    }
    if (typeof value === "number") {
      const source = context?.source;
      if (source === undefined) {
        throw new VectorFormatError("$", "this runtime's JSON.parse doesn't give number sources, so integers can't be checked");
      }
      if (!INTEGER_LITERAL.test(source) || !Number.isSafeInteger(value)) {
        throw new VectorFormatError("$", `numbers must be integer literals within plus or minus 2^53 - 1, not ${source}`);
      }
    }
    return value;
  });
}

function parseCase(json: unknown, path: string, ids: Set<string>): VectorCase {
  const caseMembers = members(json, path, CASE_MEMBERS);
  const id = formed(required(caseMembers, path, "id"), `${path}.id`, "a kebab-case id", KEBAB);
  if (ids.has(id)) {
    throw new VectorFormatError(`${path}.id`, "another case has this id");
  }
  ids.add(id);
  const description = textAt(required(caseMembers, path, "description"), `${path}.description`);
  if (description === "") {
    throw new VectorFormatError(`${path}.description`, "should be a sentence");
  }
  const operation = formed(required(caseMembers, path, "operation"), `${path}.operation`, "a snake_case name", SNAKE);
  const inputs = toFields(required(caseMembers, path, "inputs"), `${path}.inputs`);
  const expected = caseMembers.get("expected");
  const error = caseMembers.get("error");
  if (expected !== undefined && error === undefined) {
    return { id, description, operation, inputs, expected: toFields(expected, `${path}.expected`) };
  }
  if (expected === undefined && error !== undefined) {
    return { id, description, operation, inputs, error: formed(error, `${path}.error`, "a snake_case error code", SNAKE) };
  }
  throw new VectorFormatError(path, "needs exactly one of `expected` and `error`");
}

function isObject(json: unknown): json is Record<string, unknown> {
  return typeof json === "object" && json !== null && !Array.isArray(json);
}

function members(json: unknown, path: string, allowed: readonly string[]): ReadonlyMap<string, unknown> {
  if (!isObject(json)) {
    throw new VectorFormatError(path, "should be an object");
  }
  const found = new Map(Object.entries(json));
  const unknown = [...found.keys()].find((name) => !allowed.includes(name));
  if (unknown !== undefined) {
    throw new VectorFormatError(`${path}.${unknown}`, "not a member the format defines");
  }
  return found;
}

function required(found: ReadonlyMap<string, unknown>, path: string, name: string): unknown {
  const member = found.get(name);
  if (member === undefined) {
    throw new VectorFormatError(`${path}.${name}`, "missing");
  }
  return member;
}

function textAt(json: unknown, path: string): string {
  if (typeof json !== "string") {
    throw new VectorFormatError(path, "should be text");
  }
  return json;
}

function formed(json: unknown, path: string, form: string, pattern: RegExp): string {
  const text = textAt(json, path);
  if (!pattern.test(text)) {
    throw new VectorFormatError(path, `should be ${form}`);
  }
  return text;
}

function toFields(json: unknown, path: string): VectorFields {
  if (!isObject(json)) {
    throw new VectorFormatError(path, "should be an object");
  }
  return new VectorFields(new Map(Object.entries(json).map(([name, member]) => [name, toValue(member, `${path}.${name}`)])));
}

function toValue(json: unknown, path: string): VectorValue {
  if (json === null || typeof json === "boolean" || typeof json === "number" || typeof json === "string") {
    return json;
  }
  if (Array.isArray(json)) {
    return json.map((item: unknown, index) => toValue(item, `${path}[${index}]`));
  }
  if (isObject(json)) {
    const names = Object.keys(json);
    return names.length === 1 && names[0] === "hex" ? toBytes(json.hex, `${path}.hex`) : toFields(json, path);
  }
  throw new VectorFormatError(path, "isn't a JSON value");
}

function toBytes(json: unknown, path: string): Uint8Array {
  const hex = textAt(json, path);
  if (!HEX.test(hex)) {
    throw new VectorFormatError(path, "should be lowercase hex of even length");
  }
  return Uint8Array.from({ length: hex.length / 2 }, (_, index) => Number.parseInt(hex.slice(2 * index, 2 * index + 2), 16));
}
