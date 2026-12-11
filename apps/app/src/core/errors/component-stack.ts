// Where React says an error was thrown: the components from the one that threw up to the root, one `at Name (file:line:column)` line each. In a
// production build the names are minified and the positions point into the bundle, which the release's source map turns back into the real names, so the
// report can say which component (never what it held). A line is kept only if it is a name and a position, so no text can ride in it; at most
// 30 lines and 4 KB.

/** React's `componentStack` is the throwing component first; 30 frames reach the layout, the navigators and the root. */
export const MAX_COMPONENT_FRAMES = 30;
export const MAX_COMPONENT_BYTES = 4096;
/** What the error tracker shows the stack under. */
export const COMPONENT_STACK_NAME = "ReactComponentStack";

// a component's name as React writes it: `ContainerLayoutCoordinator`, `Foo.Provider`, `Memo(Bar)`'s inner name, `<anonymous>`
const NAME = "[\\w$.<>#/-]{1,200}";
// a bundle position: a URL or path (Hermes writes `address at index.android.bundle`), then line and column
const FILE = "(?:address at )?[\\w$.:/\\\\@~+%=<>?&\\-]{1,500}:\\d+:\\d+";
const V8_FRAME = new RegExp(`^\\s+at (?:${NAME}(?: \\(${FILE}\\))?|${FILE})$`);
// Safari and Firefox: `Name@file:line:column`
const AT_SIGN_FRAME = new RegExp(`^${NAME.replace("{1,200}", "{0,200}")}@${FILE}$`);

/** The frame lines of `componentStack` that are only a name and a position, newest first, capped; each as `    at Name (file:line:column)`. */
export function componentFrames(componentStack: string | null | undefined): string[] {
  if (typeof componentStack !== "string") {
    return [];
  }
  const frames: string[] = [];
  let bytes = 0;
  for (const line of componentStack.split("\n")) {
    const frame = frameOf(line);
    if (frame === undefined) {
      continue;
    }
    bytes += frame.length + 1;
    if (frames.length >= MAX_COMPONENT_FRAMES || bytes > MAX_COMPONENT_BYTES) {
      break;
    }
    frames.push(frame);
  }
  return frames;
}

/** The line as `    at Name (file:line:column)`, or undefined if it is anything else. */
function frameOf(line: string): string | undefined {
  if (V8_FRAME.test(line)) {
    return `    at ${line.trim().slice(3)}`;
  }
  return AT_SIGN_FRAME.test(line) ? `    at ${atSignToV8(line)}` : undefined;
}

function atSignToV8(line: string): string {
  const at = line.indexOf("@");
  const name = line.slice(0, at);
  const where = line.slice(at + 1);
  return name === "" ? where : `${name} (${where})`;
}

/** A stand-in error whose frames are the component stack's, for the error tracker to show (and its source map to read) as a cause of the one reported. */
export function componentStackError(componentStack: string | null | undefined): Error | undefined {
  const frames = componentFrames(componentStack);
  if (frames.length === 0) {
    return undefined;
  }
  const error = new Error();
  error.name = COMPONENT_STACK_NAME;
  error.stack = `${COMPONENT_STACK_NAME}\n${frames.join("\n")}`;
  return error;
}

/** The names of the first few components, as a code the app's log can hold (`Legend.List:Mepedia.Tab`). */
export function topComponents(componentStack: string | null | undefined, count = 3): string | undefined {
  const names = componentFrames(componentStack)
    .slice(0, count)
    .map((frame) => frame.replace(/^\s+at /, "").split(" (")[0] ?? "")
    .map((name) => name.replace(/[^A-Za-z0-9_.-]/g, ""))
    .filter((name) => name !== "");
  return names.length === 0 ? undefined : names.join(":").slice(0, 64);
}
