// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity: a line parser, an expression parser and a graph walk each keep one cursor in one closure; split, the cursor would be passed through every piece.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The repository root, read from where this file sits (tools/src/ci). */
export const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

// ---- the registry ----

/** One way a stage must be started: the event, its inputs and variables, and the outputs the jobs it needs would have produced. */
export interface Trigger {
  event: string;
  inputs?: Record<string, string | boolean>;
  vars?: Record<string, string>;
  /** `github.*` fields beyond event_name (ref, base_ref, ...), as dotted paths: `"event.workflow_run.head_branch": "main"`. */
  github?: Record<string, string | boolean>;
  /** Outputs of the jobs this one needs, as `<job>.<output>`. */
  outputs?: Record<string, string>;
  /** Jobs of the workflow that fail in this scenario, so what follows them is judged. */
  failed?: string[];
  /** `run` (the default): the stage's jobs must start. `skip`: the jobs named in `jobs` must not. */
  expect?: "run" | "skip";
  /** `<workflow file>:<job>`: the stage's jobs this scenario is about, all of them when empty. */
  jobs?: string[];
}

export interface Stage {
  id: string;
  /** `<workflow file>:<job>` for each job of the stage, or `beast:<script>` for a job that runs outside GitHub Actions. */
  where: string[];
  runner: string;
  triggers: Trigger[];
  secrets: string[];
  environment: string | null;
  credentials: string[];
  toolchains: string[];
  minFreeDiskGb: number;
  needsAqua: boolean;
  canary: { mode: "none" | "wiring" | "dry-run" | "self-test" | "rehearsal"; cadence: "3h" | "daily" | "none" };
  ownedPaths: string[];
}

export function loadStages(): Stage[] {
  const parsed: { stages: Stage[] } = JSON.parse(readFileSync(join(ROOT, "tools/ci/pipeline/stages.json"), "utf8"));
  return parsed.stages;
}

/** Every `<file>:<job>` a workflow in .github/workflows defines. */
export function allJobs(): string[] {
  const out: string[] = [];
  for (const file of readdirSync(join(ROOT, ".github/workflows")).sort()) {
    if (!file.endsWith(".yml")) {
      continue;
    }
    for (const id of Object.keys(jobsOf(readWorkflow(file)))) {
      out.push(`${file}:${id}`);
    }
  }
  return out;
}

// ---- a YAML subset: what the workflows use (block maps and lists, plain, quoted and folded or literal scalars, one-line flow lists) ----

export type Yaml = string | number | boolean | null | Yaml[] | { [key: string]: Yaml };
type Obj = { [key: string]: Yaml };

interface Line {
  indent: number;
  text: string;
}

export function parseYaml(source: string): Yaml {
  const raw = source.split("\n");
  let at = 0;
  const indentOf = (line: string): number => line.length - line.trimStart().length;
  const skippable = (line: string): boolean => line.trim() === "" || line.trim().startsWith("#");
  const peek = (): Line | undefined => {
    while (at < raw.length && skippable(raw[at] ?? "")) {
      at++;
    }
    const line = raw[at];
    return line === undefined ? undefined : { indent: indentOf(line), text: line.trim() };
  };

  /** A block scalar's body: the following lines indented more than its parent, blank lines kept. */
  const blockScalar = (parentIndent: number, style: string): string => {
    const body: string[] = [];
    while (at < raw.length) {
      const line = raw[at] ?? "";
      if (line.trim() !== "" && indentOf(line) <= parentIndent) {
        break;
      }
      body.push(line);
      at++;
    }
    const base = Math.min(...body.filter((line) => line.trim() !== "").map(indentOf));
    const lines = body.map((line) => line.slice(Math.min(base, line.length)));
    while (lines.at(-1)?.trim() === "") {
      lines.pop();
    }
    return style.startsWith(">") ? lines.join(" ").replace(/ +/g, " ") : lines.join("\n");
  };

  const scalar = (text: string): Yaml => {
    const trimmed = text.trim();
    if (trimmed === "") {
      return null;
    }
    if (/^"(.*)"$/.test(trimmed) || /^'(.*)'$/.test(trimmed)) {
      return trimmed.slice(1, -1);
    }
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const inner = trimmed.slice(1, -1).trim();
      return inner === "" ? [] : inner.split(",").map((part) => scalar(part));
    }
    if (trimmed === "true" || trimmed === "false") {
      return trimmed === "true";
    }
    return trimmed;
  };

  /** A value that starts after `key:` on a line of `indent`: inline, a block scalar, or the nested block on the following lines. */
  const valueAfter = (rest: string, indent: number): Yaml => {
    const head = rest.replace(/\s+#.*$/, "");
    if (/^[|>][+-]?$/.test(head)) {
      return blockScalar(indent, head);
    }
    if (head === "") {
      const next = peek();
      if (next !== undefined && (next.indent > indent || (next.indent === indent && next.text.startsWith("- ")))) {
        return block(next.indent);
      }
      return null;
    }
    // A plain scalar may continue on deeper-indented lines, which join it with a space.
    let text = /^["']/.test(head) ? head : rest;
    while (at < raw.length) {
      const line = raw[at] ?? "";
      if (skippable(line) || indentOf(line) <= indent) {
        break;
      }
      text += ` ${line.trim()}`;
      at++;
    }
    return scalar(/^["']/.test(text) ? text : text.replace(/\s+#.*$/, ""));
  };

  const block = (indent: number): Yaml => {
    const first = peek();
    if (first === undefined) {
      return null;
    }
    if (first.text.startsWith("- ") || first.text === "-") {
      const list: Yaml[] = [];
      for (let line = peek(); line !== undefined && line.indent === indent && (line.text.startsWith("- ") || line.text === "-"); line = peek()) {
        const rest = line.text.slice(1).trimStart();
        const inner = indent + (line.text.length - rest.length);
        // The item's first line is read as a line of its own at the deeper indent, so a map item continues on the lines below.
        raw[at] = `${" ".repeat(inner)}${rest}`;
        if (rest === "") {
          at++;
          list.push(null);
        } else if (/^(?:"[^"]*"|'[^']*'|[^\s"'{[][^:]*?):(?:\s|$)/.test(rest)) {
          list.push(block(inner));
        } else {
          at++;
          list.push(scalar(rest));
        }
      }
      return list;
    }
    const map: Obj = {};
    for (let line = peek(); line !== undefined && line.indent === indent && !line.text.startsWith("- "); line = peek()) {
      const match = line.text.match(/^("[^"]*"|'[^']*'|[^\s"'][^:]*?):(?:\s+(.*))?$/);
      if (match === null) {
        throw new Error(`YAML line not understood: ${line.text}`);
      }
      at++;
      const key = (match[1] ?? "").replace(/^["']|["']$/g, "");
      map[key] = valueAfter(match[2] ?? "", indent);
    }
    return map;
  };

  const root = peek();
  return root === undefined ? null : block(root.indent);
}

export function readWorkflow(file: string): Obj {
  const text = readFileSync(join(ROOT, ".github/workflows", file), "utf8");
  const parsed = parseYaml(text);
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${file} is not a mapping`);
  }
  // `on:` is a key like any other here (the parser has no YAML 1.1 booleans).
  return parsed;
}

export const asObj = (value: Yaml | undefined): Obj => (value !== null && typeof value === "object" && !Array.isArray(value) ? value : {});
export const asList = (value: Yaml | undefined): Yaml[] => (Array.isArray(value) ? value : []);
export function asStr(value: Yaml | undefined): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  return typeof value === "string" ? value : String(value);
}

export const jobsOf = (workflow: Obj): Record<string, Obj> => Object.fromEntries(Object.entries(asObj(workflow.jobs)).map(([id, job]) => [id, asObj(job)]));

export function needsOf(job: Obj): string[] {
  const needs = job.needs;
  if (Array.isArray(needs)) {
    return needs.map(String);
  }
  return typeof needs === "string" ? [needs] : [];
}

/** The events a workflow declares, with the inputs of `workflow_dispatch` and `workflow_call` and the secrets of the latter. */
export function triggersOf(workflow: Obj): Record<string, Obj> {
  const on = workflow.on;
  if (typeof on === "string") {
    return { [on]: {} };
  }
  if (Array.isArray(on)) {
    return Object.fromEntries(on.map((event) => [String(event), {}]));
  }
  return Object.fromEntries(Object.entries(asObj(on)).map(([event, body]) => [event, asObj(body)]));
}

// ---- GitHub's expression language, enough for `if:` ----

type Value = string | number | boolean | null | Value[] | { [key: string]: Value };

/** The text of `${{ ... }}` when a value is one expression, else the value itself (a bare `if:` is an expression already). */
export function expressionOf(raw: string): string {
  const trimmed = raw.trim();
  const wrapped = trimmed.match(/^\$\{\{([\s\S]*)\}\}$/);
  return (wrapped?.[1] ?? trimmed).trim();
}

const STATUS_FUNCTIONS = /\b(success|failure|always|cancelled)\s*\(/;
export const hasStatusFunction = (expression: string): boolean => STATUS_FUNCTIONS.test(expression);

function truthy(value: Value): boolean {
  return !(value === null || value === false || value === 0 || value === "" || Number.isNaN(value));
}

function toNumber(value: Value): number {
  if (value === null) {
    return 0;
  }
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string") {
    return value.trim() === "" ? 0 : Number(value);
  }
  return Number.NaN;
}

/** `==` as GitHub defines it: strings compare without case, any other mix of types compares as numbers. */
function equal(a: Value, b: Value): boolean {
  if (typeof a === "string" && typeof b === "string") {
    return a.toLowerCase() === b.toLowerCase();
  }
  if (a === null && b === null) {
    return true;
  }
  if (typeof a === "object" && a !== null) {
    return a === b;
  }
  return toNumber(a) === toNumber(b);
}

export interface EvalContext {
  /** The contexts: github, inputs, vars, needs, env, ... */
  contexts: Record<string, Value>;
  /** The state of the jobs this one needs, for success(), failure() and cancelled(). */
  needsAllSucceeded: boolean;
  needsAnyFailed: boolean;
}

export function evaluate(expression: string, context: EvalContext): Value {
  const list: string[] = [];
  const pattern = /^\s*('(?:[^']|'')*'|[A-Za-z_][\w.-]*|\d+(?:\.\d+)?|\|\||&&|==|!=|[!(),])/;
  let position = 0;
  while (expression.slice(position).trim() !== "") {
    const found = expression.slice(position).match(pattern);
    if (found === null) {
      throw new Error(`Expression not understood: ${expression}`);
    }
    list.push(found[1] ?? "");
    position += found[0].length;
  }
  let at = 0;
  const next = (): string | undefined => list[at++];
  const look = (): string | undefined => list[at];

  const lookup = (path: string): Value => {
    let current: Value | undefined = context.contexts;
    for (const part of path.split(".")) {
      if (current === null || typeof current !== "object" || Array.isArray(current)) {
        return null;
      }
      current = (current as { [key: string]: Value })[part];
      if (current === undefined) {
        return null;
      }
    }
    return current;
  };

  const call = (name: string, args: Value[]): Value => {
    switch (name.toLowerCase()) {
      case "success":
        return context.needsAllSucceeded;
      case "failure":
        return context.needsAnyFailed;
      case "always":
        return true;
      case "cancelled":
        return false;
      case "startswith":
        return String(args[0] ?? "")
          .toLowerCase()
          .startsWith(String(args[1] ?? "").toLowerCase());
      case "endswith":
        return String(args[0] ?? "")
          .toLowerCase()
          .endsWith(String(args[1] ?? "").toLowerCase());
      case "contains":
        return Array.isArray(args[0])
          ? args[0].some((item) => equal(item, args[1] ?? null))
          : String(args[0] ?? "")
              .toLowerCase()
              .includes(String(args[1] ?? "").toLowerCase());
      case "fromjson":
        return typeof args[0] === "string" ? (JSON.parse(args[0]) as Value) : (args[0] ?? null);
      case "tojson":
        return JSON.stringify(args[0] ?? null);
      default:
        throw new Error(`Function ${name} is not supported in a condition`);
    }
  };

  const primary = (): Value => {
    const token = next();
    if (token === undefined) {
      throw new Error(`Expression ends early: ${expression}`);
    }
    if (token === "(") {
      const inner = or();
      next();
      return inner;
    }
    if (token === "!") {
      return !truthy(primary());
    }
    if (token.startsWith("'")) {
      return token.slice(1, -1).replace(/''/g, "'");
    }
    if (/^\d/.test(token)) {
      return Number(token);
    }
    if (look() === "(") {
      next();
      const args: Value[] = [];
      while (look() !== ")") {
        args.push(or());
        if (look() === ",") {
          next();
        }
      }
      next();
      return call(token, args);
    }
    if (token === "true" || token === "false") {
      return token === "true";
    }
    if (token === "null") {
      return null;
    }
    return lookup(token);
  };
  const comparison = (): Value => {
    let left = primary();
    while (look() === "==" || look() === "!=") {
      const op = next();
      const right = primary();
      left = op === "==" ? equal(left, right) : !equal(left, right);
    }
    return left;
  };
  const and = (): Value => {
    let left = comparison();
    while (look() === "&&") {
      next();
      const right = comparison();
      left = truthy(left) ? right : left;
    }
    return left;
  };
  const or = (): Value => {
    let left = and();
    while (look() === "||") {
      next();
      const right = and();
      left = truthy(left) ? left : right;
    }
    return left;
  };
  const result = or();
  if (at !== list.length) {
    throw new Error(`Expression has trailing tokens: ${expression}`);
  }
  return result;
}

// ---- running a workflow's job graph for one trigger ----

export type JobResult = "success" | "skipped" | "failure";

function nested(flat: Record<string, string | boolean>): { [key: string]: Value } {
  const root: { [key: string]: Value } = {};
  for (const [path, value] of Object.entries(flat)) {
    const parts = path.split(".");
    let cursor = root;
    for (const part of parts.slice(0, -1)) {
      const existing = cursor[part];
      const child: { [key: string]: Value } = typeof existing === "object" && existing !== null && !Array.isArray(existing) ? existing : {};
      cursor[part] = child;
      cursor = child;
    }
    cursor[parts.at(-1) ?? path] = value;
  }
  return root;
}

/**
 * Which jobs of a workflow run for a trigger, assuming each job that runs succeeds. A job whose `needs` did not all succeed is skipped unless its
 * condition names a status function (cancelled(), always(), ...), which is GitHub's own rule: without one, `success() &&` is implied.
 */
export function runWorkflow(workflow: Obj, trigger: Trigger): Record<string, JobResult> {
  const jobs = jobsOf(workflow);
  const github = nested({ ...trigger.github });
  const results: Record<string, JobResult> = {};
  const outputsOf = (job: string): { [key: string]: Value } => {
    const found: { [key: string]: Value } = {};
    for (const [path, value] of Object.entries(trigger.outputs ?? {})) {
      if (path.startsWith(`${job}.`)) {
        found[path.slice(job.length + 1)] = value;
      }
    }
    return found;
  };
  const ancestors = (id: string): string[] => {
    const seen = new Set<string>();
    const visit = (job: string): void => {
      for (const need of needsOf(jobs[job] ?? {})) {
        if (!seen.has(need)) {
          seen.add(need);
          visit(need);
        }
      }
    };
    visit(id);
    return [...seen];
  };
  const run = (id: string): JobResult => {
    const known = results[id];
    if (known !== undefined) {
      return known;
    }
    const job = jobs[id] ?? {};
    const needs = needsOf(job);
    const states = needs.map(run);
    const needsContext: { [key: string]: Value } = {};
    for (const [index, need] of needs.entries()) {
      needsContext[need] = { result: states[index] ?? "skipped", outputs: outputsOf(need) };
    }
    const condition = asStr(job.if);
    const expression = condition === undefined ? "" : expressionOf(condition);
    // GitHub's implicit success() reads every ancestor in the chain, not just the jobs named in `needs`: a skipped grandparent skips a job below it.
    const allSucceeded = ancestors(id).every((ancestor) => run(ancestor) === "success");
    const anyFailed = states.includes("failure");
    let result: JobResult = "success";
    if (!allSucceeded && !hasStatusFunction(expression)) {
      result = "skipped";
    } else if (expression !== "") {
      const contexts: { [key: string]: Value } = {
        github: { event_name: trigger.event, ref: "refs/heads/main", ...github },
        inputs: { ...trigger.inputs },
        vars: { ...trigger.vars },
        needs: needsContext,
      };
      result = truthy(evaluate(expression, { contexts, needsAllSucceeded: allSucceeded, needsAnyFailed: anyFailed })) ? "success" : "skipped";
    }
    // A job that runs and is named in `failed` ends in failure, which its dependants see.
    if (result === "success" && trigger.failed?.includes(id)) {
      result = "failure";
    }
    results[id] = result;
    return result;
  };
  for (const id of Object.keys(jobs)) {
    run(id);
  }
  return results;
}

// ---- secrets and tokens ----

/** Every `secrets.NAME` a job's own text reads, GITHUB_TOKEN apart (it is never passed). */
export function secretsUsed(value: Yaml): string[] {
  const found = new Set<string>();
  const walk = (node: Yaml): void => {
    if (typeof node === "string") {
      for (const match of node.matchAll(/\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/g)) {
        if (match[1] !== "GITHUB_TOKEN") {
          found.add(match[1] ?? "");
        }
      }
    } else if (Array.isArray(node)) {
      node.forEach(walk);
    } else if (node !== null && typeof node === "object") {
      Object.values(node).forEach(walk);
    }
  };
  walk(value);
  return [...found].sort();
}

/** A `uses: ./.github/workflows/<file>` job: the callee's file name, else undefined. */
export const calleeOf = (job: Obj): string | undefined => asStr(job.uses)?.match(/^\.\/\.github\/workflows\/([\w.-]+\.yml)$/)?.[1];

/** The text of a step that opens a pull request, with the token it runs under; GITHUB_TOKEN-made pull requests start no workflow. */
export interface PrOpener {
  where: string;
  token: string;
}

const OPENS_PR = /\bgh\s+pr\s+create\b|\bgh\s+api\b[^\n]*\/pulls\b(?![^\n]*\bGET\b)/;
const GITHUB_TOKEN_REF = /\bgithub\.token\b|\bsecrets\.GITHUB_TOKEN\b/;

/** The steps of every workflow that open a pull request, each with the `GH_TOKEN` its step (else job, else workflow) sets. */
export function workflowPrOpeners(file: string, workflow: Obj): PrOpener[] {
  const found: PrOpener[] = [];
  for (const [id, job] of Object.entries(jobsOf(workflow))) {
    for (const [index, step] of asList(job.steps).entries()) {
      const body = asObj(step);
      const run = asStr(body.run) ?? "";
      if (!OPENS_PR.test(run)) {
        continue;
      }
      const inline = run.match(/\bGH_TOKEN=("[^"]*"|'[^']*'|\S+)\s+gh\s+(?:pr|api)\b/)?.[1];
      const token = inline ?? asStr(asObj(body.env).GH_TOKEN) ?? asStr(asObj(job.env).GH_TOKEN) ?? asStr(asObj(workflow.env).GH_TOKEN) ?? "";
      found.push({ where: `${file}:${id}#${index + 1}`, token });
    }
  }
  return found;
}

/** A token is the Actions token when it is `github.token`, or when no token is set at all (the step could only run under the default). */
export const isActionsToken = (token: string): boolean => token === "" || GITHUB_TOKEN_REF.test(token);

/** Shell scripts and node scripts of the pipeline that open a pull request, each with whether it sets GH_TOKEN from something other than GITHUB_TOKEN. */
export function scriptPrOpeners(paths: readonly string[]): PrOpener[] {
  const found: PrOpener[] = [];
  for (const path of paths) {
    const text = readFileSync(join(ROOT, path), "utf8");
    if (!OPENS_PR.test(text)) {
      continue;
    }
    const set = text.match(/GH_TOKEN[=:]\s*"?\$?\{?([A-Z_]+)/)?.[1] ?? "";
    found.push({ where: path, token: set === "GITHUB_TOKEN" || set === "" ? "" : set });
  }
  return found;
}

// ---- canary safety ----

const SUBMITS =
  /\b(?:wrangler\s+deploy|altool\s+--upload|eas\s+submit|edits\.commit|edits\.update|gh\s+release\s+(?:create|upload)|npm\s+publish|aws\s+s3\s+(?:cp|sync)|upload-testflight|cws\s+publish|railway\s+up)\b|\b(?:publish|submit)\b/i;

/** The steps of a workflow that submit, publish, upload or deploy (by name or script), each with whether its `if` excludes a canary run. */
export function canarySubmitters(file: string, workflow: Obj): { where: string; guarded: boolean }[] {
  const found: { where: string; guarded: boolean }[] = [];
  for (const [id, job] of Object.entries(jobsOf(workflow))) {
    const jobGuard =
      /\bcanary\b/.test(asStr(job.if) ?? "") &&
      /!\s*(?:inputs|github\.event\.inputs)\.canary|canary\s*!=\s*(?:true|'true')|canary\s*==\s*(?:false|'false')/.test(asStr(job.if) ?? "");
    for (const [index, step] of asList(job.steps).entries()) {
      const body = asObj(step);
      const text = [asStr(body.name), asStr(body.run), asStr(body.uses)].join("\n");
      const dryRun =
        /--dry-run|--validate-app|--bundle-only/.test(asStr(body.run) ?? "") && !/wrangler\s+deploy(?![^\n]*--dry-run)/.test(asStr(body.run) ?? "");
      if (!SUBMITS.test(text) || dryRun) {
        continue;
      }
      const stepIf = asStr(body.if) ?? "";
      const guarded = jobGuard || /!\s*(?:inputs|github\.event\.inputs)\.canary|canary\s*!=\s*(?:true|'true')|canary\s*==\s*(?:false|'false')/.test(stepIf);
      found.push({ where: `${file}:${id}#${index + 1}`, guarded });
    }
  }
  return found;
}

/** Whether a workflow takes a `canary` input at all, on any trigger. */
export function declaresCanary(workflow: Obj): boolean {
  return Object.values(triggersOf(workflow)).some((body) => "canary" in asObj(body.inputs));
}
