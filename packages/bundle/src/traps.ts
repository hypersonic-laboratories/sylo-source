// What a made app's screen must not call, because the app's frame (an opaque origin, no modals, no location, no storage) refuses it silently on the web (rule 46).
// Judged on the text of the screen's scripts with comments removed; a false positive is acceptable for an app Sylo makes, which is rewritten from the message.

export interface TrapProblem {
  readonly path: string;
  readonly rule: number;
  readonly message: string;
}

const TRAPS: readonly { readonly pattern: RegExp; readonly name: string; readonly instead: string }[] = [
  {
    pattern: /(?<![\w$.])(?:window\s*\.\s*)?(?:prompt|alert|confirm)\s*\(/u,
    name: "prompt(), alert() or confirm()",
    instead: "a text box or buttons in the page and `sylo.kv.set` to keep the answer",
  },
  { pattern: /\bwindow\s*\.\s*open\s*\(/u, name: "window.open", instead: "stay in the one screen" },
  { pattern: /\b(?:localStorage|sessionStorage)\b/u, name: "localStorage or sessionStorage", instead: "`sylo.kv`" },
  { pattern: /\bindexedDB\b/u, name: "indexedDB", instead: "`sylo.db` or `sylo.kv`" },
  { pattern: /\bdocument\s*\.\s*cookie\b/u, name: "document.cookie", instead: "`sylo.kv`" },
  {
    pattern: /\bnavigator\s*\.\s*geolocation\b/u,
    name: "navigator.geolocation",
    instead: "a city text box (search towns by name) and `sylo.kv` to keep the place",
  },
];

/** The text with block comments and line comments removed (a `//` after `:` or a quote is a web address, not a comment). */
export function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/(^|[^:"'`\\])\/\/.*$/gmu, "$1");
}

/** The script text of each view file: a `.js` file whole, an `.html` file's `<script>` bodies only (prose or markup that names `prompt (` is not a call). */
export function scriptText(path: string, source: string): string {
  if (!path.endsWith(".html")) {
    return source;
  }
  return [...source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/giu)].map((match) => match[1] ?? "").join("\n");
}

export function trapProblems(sources: Readonly<Record<string, string>>): TrapProblem[] {
  return Object.entries(sources).flatMap(([path, source]) => {
    const text = withoutComments(scriptText(path, source));
    const found = TRAPS.filter((trap) => trap.pattern.test(text)).map((trap) => ({ name: trap.name, instead: trap.instead }));
    return found.map((trap) => ({
      path,
      rule: 46,
      message: `the screen uses ${trap.name}, which the app's frame refuses (nothing happens on the web); use ${trap.instead}`,
    }));
  });
}

/** A form's submit is cancelled by the frame (it goes nowhere), so a form whose script does not handle `submit` does nothing: a warning, never a refusal. */
export function formWarnings(sources: Readonly<Record<string, string>>): TrapProblem[] {
  return Object.entries(sources)
    .filter(([path, source]) => {
      if (!path.endsWith(".html")) {
        return false;
      }
      const markup = source.replace(/<!--[\s\S]*?-->/gu, " ").replace(/<script\b[\s\S]*?<\/script>/giu, " ");
      const handled = /\bonsubmit\b|\baddEventListener\s*\(\s*["'`]submit["'`]/iu.test(markup + withoutComments(scriptText(path, source)));
      return /<form\b/iu.test(markup) && !handled;
    })
    .map(([path]) => ({
      path,
      rule: 46,
      message: "the screen has a <form> but no submit handler: a form goes nowhere here, so handle `submit` in script (or use a button's onclick)",
    }));
}

/** A stored day taken from the browser's clock in UTC is the wrong day for the person after their evening: `sylo.context().today` is the one day. */
export function dayWarnings(sources: Readonly<Record<string, string>>): TrapProblem[] {
  return Object.entries(sources)
    .filter(([path, source]) => /toISOString\s*\(\s*\)\s*\.\s*(?:slice|substring|split)\b|toDateString\s*\(/u.test(withoutComments(scriptText(path, source))))
    .map(([path]) => ({
      path,
      rule: 46,
      message: "a day taken from toISOString() or toDateString() is not the person's day; store `today` from `await sylo.context()`",
    }));
}
