// The phone vars in apps/edge/wrangler.jsonc's staging environments, read and written as text so its comments and layout stay. Staging is two
// environments of one Worker, `staging` and `staging-keyrelease` (the second adds the key-release binding and nothing else), so every var is
// written into both and read back from both; they must agree.

/** The environments of the staging Worker, in the order wrangler.jsonc lists them. */
export const STAGING_ENVIRONMENTS = ["staging", "staging-keyrelease"] as const;

/** The vars the setup writes beside `CALLS`, in the order it writes them. */
export const CALL_VARS = ["TELNYX_CONNECTION_ID", "TELNYX_ASSISTANT_ID", "CALL_EDGE_ORIGIN", "CALL_NUMBERS"] as const;
export type CallVar = (typeof CALL_VARS)[number];
export type CallVars = Readonly<Record<CallVar, string>>;

/** The vars an environment holds that the setup reads: `CALLS` and the four above, each as written, or absent. */
export type HeldVars = Readonly<Partial<Record<CallVar | "CALLS", string>>>;

export class VarsError extends Error {
  override readonly name = "VarsError";
}

/** Where the token starting at `at` ends (the index after it): a string past its closing quote, a line comment past its line, else one character. */
function skipToken(text: string, at: number): number {
  if (text[at] === '"') {
    let end = at + 1;
    while (end < text.length && text[end] !== '"') {
      end += text[end] === "\\" ? 2 : 1;
    }
    return end + 1;
  }
  if (text.startsWith("//", at)) {
    const end = text.indexOf("\n", at);
    return end === -1 ? text.length : end;
  }
  return at + 1;
}

/** Where a `{` opened at `open` closes, skipping strings and comments; -1 if it never does. */
function closing(text: string, open: number): number {
  let depth = 0;
  for (let at = open; at < text.length; at = skipToken(text, at)) {
    if (text[at] === "{") {
      depth += 1;
    } else if (text[at] === "}") {
      depth -= 1;
      if (depth === 0) {
        return at;
      }
    }
  }
  return -1;
}

/** The span of an object member's `{...}` that starts after `from`: the key's line and the braces. */
function member(text: string, key: string, from: number, until: number): { readonly open: number; readonly close: number } {
  const found = text.slice(from, until).match(new RegExp(`\\n\\s*"${key}":\\s*\\{`, "u"));
  if (found?.index === undefined) {
    throw new VarsError(`apps/edge/wrangler.jsonc has no "${key}" where the staging Worker's is expected`);
  }
  const open = from + found.index + found[0].length - 1;
  const close = closing(text, open);
  if (close === -1 || close > until) {
    throw new VarsError(`apps/edge/wrangler.jsonc's "${key}" doesn't close`);
  }
  return { open, close };
}

/** The `vars` object of a staging environment: where its braces are. */
function varsOf(text: string, environment: (typeof STAGING_ENVIRONMENTS)[number]): { readonly open: number; readonly close: number } {
  const envs = member(text, "env", 0, text.length);
  const block = member(text, environment, envs.open, envs.close);
  return member(text, "vars", block.open, block.close);
}

const ENTRY = (name: string): RegExp => new RegExp(`^([ \\t]*)"${name}":[ \\t]*"([^"\\\\]*)"(,?)[ \\t]*$`, "mu");

/** What one environment holds of the phone vars. */
function heldIn(text: string, environment: (typeof STAGING_ENVIRONMENTS)[number]): HeldVars {
  const { open, close } = varsOf(text, environment);
  const block = text.slice(open, close);
  const held: Partial<Record<CallVar | "CALLS", string>> = {};
  for (const name of ["CALLS", ...CALL_VARS] as const) {
    const value = block.match(ENTRY(name))?.[2];
    if (value !== undefined) {
      held[name] = value;
    }
  }
  return held;
}

/** The phone vars of each staging environment, as written. */
export function readStagingVars(text: string): Readonly<Record<(typeof STAGING_ENVIRONMENTS)[number], HeldVars>> {
  return { staging: heldIn(text, "staging"), "staging-keyrelease": heldIn(text, "staging-keyrelease") };
}

/** A value fit to sit in a JSON string as it is: the ids, the origin and the pool are plain ASCII with no quote or backslash. */
const PLAIN = /^[\x20-\x7e]*$/u;

/**
 * `text` with the four vars set in both staging environments: a var already there takes the new value in place; a new one goes after `CALLS`
 * (or, without it, after `SYLO_ENV`), at its indentation. `CALLS` itself is never touched: turning calls on is its own change.
 */
export function withStagingVars(text: string, vars: CallVars): string {
  for (const name of CALL_VARS) {
    if (!PLAIN.test(vars[name]) || vars[name].includes('"') || vars[name].includes("\\")) {
      throw new VarsError(`${name} isn't a plain value`);
    }
  }
  let next = text;
  for (const environment of STAGING_ENVIRONMENTS) {
    for (const name of [...CALL_VARS].reverse()) {
      const { open, close } = varsOf(next, environment);
      const block = next.slice(open, close);
      const entry = `"${name}": "${vars[name]}"`;
      const held = block.match(ENTRY(name));
      if (held?.index !== undefined) {
        const start = open + held.index;
        next = `${next.slice(0, start)}${held[1]}${entry}${held[3]}${next.slice(start + held[0].length)}`;
        continue;
      }
      const anchor = block.match(ENTRY("CALLS")) ?? block.match(ENTRY("SYLO_ENV"));
      if (anchor?.index === undefined) {
        throw new VarsError(`the ${environment} environment's vars have neither CALLS nor SYLO_ENV to write after`);
      }
      const after = open + anchor.index + anchor[0].length;
      next = `${next.slice(0, after)}\n${anchor[1] ?? ""}${entry},${next.slice(after)}`;
    }
  }
  return next;
}
