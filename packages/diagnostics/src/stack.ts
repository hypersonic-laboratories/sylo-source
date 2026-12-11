// Frames from a V8 stack, which Workers, Node and Hermes all write: `    at name (file:line:column)` or `    at file:line:column`, the newest
// first. The Sentry SDKs keep their own parsers private, so a client that's built by hand takes this one.

/** A frame as error events carry it, the field names Sentry's. */
export interface StackFrame {
  function?: string;
  filename?: string;
  abs_path?: string;
  lineno?: number;
  colno?: number;
  in_app?: boolean;
}

/** Sentry keeps a stack's newest 50 frames. */
const MAX_FRAMES = 50;
const FRAME = /^\s*at (.+)$/;
// A named frame ends with its location in parentheses; the name runs to the first " (", so a path may hold one ("/srv/my app (copy)/…").
const NAMED = /^(.+?) \((.+)\)$/;
const POSITION = /^(.+):(\d+):(\d+)$/;
// Eval, `native` and `index N` locations carry no file position, so those frames are skipped; an eval's names the code that called eval.
const EVAL = /^eval at /;
const ALIAS = / \[as [^\]]+\]$/;
const LIBRARY = /[\\/]node_modules[\\/]/;

/** The frames of `stack`, oldest first as Sentry orders them, after skipping its first lines and dropping its newest `framesToPop` frames. */
export function parseStack(stack: string, skipFirstLines = 0, framesToPop = 0): StackFrame[] {
  const frames: StackFrame[] = [];
  for (const line of stack.split("\n").slice(skipFirstLines)) {
    const frame = parseFrame(line);
    if (frame !== undefined) {
      frames.push(frame);
    }
  }
  return frames.slice(framesToPop, framesToPop + MAX_FRAMES).reverse();
}

function parseFrame(line: string): StackFrame | undefined {
  const [, rest = ""] = line.match(FRAME) ?? [];
  // An anonymous frame's location is the whole line after `at`, and ends with a column, never a parenthesis.
  const [, name, named] = (rest.endsWith(")") ? rest.match(NAMED) : undefined) ?? [];
  const location = named ?? rest;
  const position = EVAL.test(location) ? undefined : location.match(POSITION);
  if (position === undefined || position === null) {
    return undefined;
  }
  const [, file = "", lineno = "", colno = ""] = position;
  const fn = name?.replace(ALIAS, "");
  return {
    ...(fn === undefined || fn === "" ? {} : { function: fn }),
    filename: file,
    abs_path: file,
    lineno: Number(lineno),
    colno: Number(colno),
    in_app: !LIBRARY.test(file) && !file.startsWith("node:"),
  };
}
