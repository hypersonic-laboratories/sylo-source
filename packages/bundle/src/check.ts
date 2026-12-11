// `checkBundle`: the bundle standard's one checker (docs/specs/bundle/v1.md). A bundle is a map of paths to bytes; the answer is the manifest and the
// normalized files with their hash, or every problem by path and rule number. A problem never carries file content.
import { viewProblems } from "./actions.ts";
import { checkGlyph, type GlyphState } from "./glyph.ts";
import { isGlyphId } from "./glyph-pack.ts";
import { AUTO_ACTIONS, MANIFEST_MAX, type Manifest, manifestSchema, ruleOfMember } from "./manifest.ts";
import { dayWarnings, formWarnings, trapProblems } from "./traps.ts";
import { MAX_ENTRIES, MAX_INFLATED } from "./zip.ts";

export interface Problem {
  readonly path: string;
  readonly rule: number;
  readonly message: string;
}
export type CheckResult =
  | {
      readonly ok: true;
      readonly manifest: Manifest;
      readonly files: Readonly<Record<string, Uint8Array>>;
      readonly hash: string;
      readonly glyphs: Readonly<Partial<Record<GlyphState, string>>>;
      /** What is allowed but worth a look (rule 38); never makes the bundle invalid. */
      readonly warnings: readonly Problem[];
    }
  | { readonly ok: false; readonly problems: readonly Problem[] };

const RESERVED_HEADINGS = ["Before you start", "Ask", "Done when", "Sources", "Better results", "Pitfalls"];
const CLOSING_HEADINGS = ["Ask", "Done when", "Sources", "Better results"];

function headingOrderProblem(headings: readonly string[]): string | undefined {
  if (headings[0] !== "Before you start") {
    return 'the first ## heading is "Before you start"';
  }
  let at = 1;
  while (at < headings.length && !RESERVED_HEADINGS.includes(headings[at] as string)) {
    at += 1;
  }
  if (at - 1 < 1) {
    return 'a job section (a ## heading of its own name) follows "Before you start"';
  }
  if (at - 1 > 6) {
    return "there are 1 to 6 job sections";
  }
  for (const name of CLOSING_HEADINGS) {
    if (headings[at] !== name) {
      return headings.includes(name) ? `the ## heading "${name}" is out of place` : `the ## heading "${name}" is missing`;
    }
    at += 1;
  }
  if (headings[at] === "Pitfalls") {
    at += 1;
  }
  return at < headings.length ? 'only "Pitfalls" may follow "Better results", and it comes last' : undefined;
}

/** Rule 45: why a SKILL.md breaks the skill layout, naming the heading expected (never the file's own text), or undefined when it holds. */
export function skillLayoutProblem(text: string, title: string): string | undefined {
  const lines = text.split("\n").map((line) => line.trimEnd());
  if (lines[0] !== `# ${title}`) {
    return "the first line is # and the manifest title";
  }
  if (lines[1] !== "") {
    return "a blank line follows the title";
  }
  if (lines[2] === undefined || lines[2] === "" || lines[2].startsWith("#")) {
    return "a purpose line follows the blank line, not blank and not a heading";
  }
  const headings: string[] = [];
  let fenced = false;
  for (const line of lines) {
    if (line.startsWith("```")) {
      fenced = !fenced;
    } else if (!fenced && line.startsWith("## ")) {
      headings.push(line.slice(3));
    }
  }
  return headingOrderProblem(headings);
}

/** The text with fenced blocks and inline code spans removed: HTML is judged only outside code, where a command's `<id>` placeholder is not markup. */
export function outsideCode(text: string): string {
  let fenced = false;
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    if (line.trimEnd().startsWith("```")) {
      fenced = !fenced;
    } else if (!fenced) {
      kept.push(line.replace(/`[^`\n]*`/g, ""));
    }
  }
  return kept.join("\n");
}

export const LIMITS = {
  view: 512 * 1024,
  viewTotal: 1024 * 1024,
  viewFiles: 48,
  icon: 256 * 1024,
  text: 16000,
  readme: 16000,
  references: 8,
  put: 128 * 1024,
  server: 256 * 1024,
  serverFiles: 16,
} as const;

const PATH = /^[A-Za-z0-9._/-]{1,100}$/;
const LAYOUT: readonly RegExp[] = [
  /^(?:sylo\.json|icon\.(?:webp|png)|README\.md|SKILL\.md|SOUL\.md)$/,
  /^view\/.+[^/]$/,
  /^server\/.+[^/]$/,
  /^glyph\/[^/]+\.svg$/,
  /^references\/[^/]+\.md$/,
];
const SERVER_ENTRY = "server/index.js";
const VIEW_EXTENSION = /\.(?:html|js|css|json|svg|webp|png)$/;
const HIDDEN = /(?![‌‍])\p{Cf}|\p{Zl}|\p{Zp}/u;

/** The paths the layout names; anything else in a bundle is ignored. */
export function inLayout(path: string): boolean {
  return LAYOUT.some((pattern) => pattern.test(path));
}

function utf8(bytes: Uint8Array): string | undefined {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

/** The weight in hundredths of a token the client protocol's personality rule gives a code point (packages/protocol/src/tokens.ts). */
function weight(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x30 && code <= 0x39) {
    return 100;
  }
  if (code < 0x80) {
    return 35;
  }
  if (code < 0x800) {
    return 200;
  }
  return code < 0x10000 ? 300 : 400;
}

/** Whether a text is a soul's personality (client protocol rule 615). */
export function personalityProblem(text: string): string | undefined {
  if (text.trim() === "") {
    return "empty";
  }
  if (!text.isWellFormed() || /[^\P{Cc}\n]/u.test(text) || HIDDEN.test(text) || text.trim() !== text) {
    return "has a character or white space a personality cannot hold";
  }
  const points = [...text];
  if (points.length > 800) {
    return "is longer than 800 code points";
  }
  return Math.ceil(points.reduce((sum, char) => sum + weight(char), 0) / 100) > 280 ? "is longer than 280 estimated tokens" : undefined;
}

/** PNG and WebP sizes from their headers; undefined when the bytes are neither. */
export function pictureSize(bytes: Uint8Array): { width: number; height: number; format: "png" | "webp" } | undefined {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number): string => String.fromCharCode(...bytes.subarray(at, at + 4));
  const b = (at: number): number => bytes[at] ?? 0;
  if (bytes.length >= 24 && v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a && tag(12) === "IHDR") {
    return { width: v.getUint32(16), height: v.getUint32(20), format: "png" };
  }
  if (bytes.length >= 30 && tag(0) === "RIFF" && tag(8) === "WEBP") {
    const kind = tag(12);
    if (kind === "VP8X") {
      return { width: 1 + (b(24) | (b(25) << 8) | (b(26) << 16)), height: 1 + (b(27) | (b(28) << 8) | (b(29) << 16)), format: "webp" };
    }
    if (kind === "VP8 " && b(23) === 0x9d && b(24) === 0x01 && b(25) === 0x2a) {
      return { width: v.getUint16(26, true) & 0x3fff, height: v.getUint16(28, true) & 0x3fff, format: "webp" };
    }
    if (kind === "VP8L" && b(20) === 0x2f) {
      const bits = v.getUint32(21, true);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1, format: "webp" };
    }
  }
  return undefined;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const subtle = (globalThis as unknown as { crypto: { subtle: { digest(name: string, data: Uint8Array): Promise<ArrayBuffer> } } }).crypto.subtle;
  return [...new Uint8Array(await subtle.digest("SHA-256", data))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The hash of a normalized bundle: SHA-256 over its entries sorted by path, each as `path`, NUL, length, NUL, bytes. */
export async function bundleHash(files: Readonly<Record<string, Uint8Array>>): Promise<string> {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  for (const path of Object.keys(files).sort()) {
    const bytes = files[path] as Uint8Array;
    parts.push(encoder.encode(`${path}\0${bytes.length}\0`), bytes);
  }
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return sha256Hex(all);
}

type AppPart = Extract<Manifest, { kind: "app" }>["app"];

const addTo =
  (out: Problem[]) =>
  (path: string, rule: number, message: string): void => {
    out.push({ path, rule, message });
  };

/** Rules 40 and 41: the server code and its schedule. */
function serverCodeProblems(server: NonNullable<AppPart["server"]>, layout: readonly string[], files: Readonly<Record<string, Uint8Array>>): Problem[] {
  const out: Problem[] = [];
  const add = addTo(out);
  const code = layout.filter((path) => path.startsWith("server/"));
  if (files[SERVER_ENTRY] === undefined) {
    add(SERVER_ENTRY, 40, `${SERVER_ENTRY} is missing`);
  }
  if (code.length > LIMITS.serverFiles) {
    add("server", 40, `${code.length} files in server/, at most ${LIMITS.serverFiles}`);
  }
  if (code.reduce((sum, path) => sum + (files[path] as Uint8Array).length, 0) > LIMITS.server) {
    add("server", 40, `server/ is more than ${LIMITS.server} bytes`);
  }
  for (const path of code) {
    if (!path.endsWith(".js") || utf8(files[path] as Uint8Array) === undefined) {
      add(path, 40, "server files are UTF-8 .js modules");
    }
  }
  if (new Set(server.functions).size !== server.functions.length) {
    add("sylo.json#app.server.functions", 40, "a function is named once");
  }
  server.schedule?.forEach((entry, position) => {
    const times = "at" in entry ? entry.at : [];
    if (!server.functions.includes(entry.run)) {
      add(`sylo.json#app.server.schedule.${position}.run`, 41, `"${entry.run}" is not in server.functions`);
    }
    if (new Set(times).size !== times.length) {
      add(`sylo.json#app.server.schedule.${position}.at`, 41, "a time is named once");
    }
  });
  return out;
}

/** Whether the screen shows data of its own or from outside: any capability, or a `kv` or `db` read, or a `sylo.call` that is not a `ui.*` one (a calculator reads nothing). */
function screenReadsData(app: AppPart, sources: Readonly<Record<string, string>>): boolean {
  return app.capabilities.length > 0 || Object.values(sources).some((source) => /\bkv\.(?:get|list)\b|\bdb\.|sylo\.call\(\s*["'`](?!ui\.)/u.test(source));
}

/** Rules 40 to 43: server code needs its member, a schedule needs `background`, and a key is sent only where the net capability reaches. */
function serverProblems(app: AppPart, layout: readonly string[], files: Readonly<Record<string, Uint8Array>>): Problem[] {
  const out: Problem[] = [];
  const add = addTo(out);
  const { server, secrets = [] } = app;
  const background = app.capabilities.some((entry) => entry.api === "background");
  if (server === undefined) {
    if (layout.some((path) => path.startsWith("server/"))) {
      add("server", 40, "server/ files need a server member in sylo.json");
    }
  } else {
    out.push(...serverCodeProblems(server, layout, files));
  }
  if (background !== (server?.schedule?.length ?? 0) > 0) {
    add("sylo.json#app.capabilities", 43, "background goes with a server schedule and a schedule needs background");
  }
  const net = app.capabilities.find((entry) => entry.api === "net")?.origins ?? [];
  if (new Set(secrets.map((entry) => entry.name)).size !== secrets.length) {
    add("sylo.json#app.secrets", 42, "a key is named once");
  }
  secrets.forEach((entry, position) => {
    if (entry.origins.some((origin) => !net.includes(origin))) {
      add(`sylo.json#app.secrets.${position}.origins`, 42, "a key is sent only to origins the net capability lists");
    }
  });
  if (secrets.length > 0 && net.length === 0) {
    add("sylo.json#app.secrets", 42, "keys need the net capability");
  }
  return out;
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: each kind's rules are listed in order so the spec and the code read side by side
export async function checkBundle(given: Readonly<Record<string, Uint8Array>>): Promise<CheckResult> {
  const problems: Problem[] = [];
  const problem = (path: string, rule: number, message: string): void => {
    problems.push({ path, rule, message });
  };
  const paths = Object.keys(given);
  for (const path of paths) {
    if (!PATH.test(path) || path.split("/").some((part) => part === "" || part === "." || part === "..")) {
      problem(path.replace(/[^\x20-\x7e]/g, "?").slice(0, 80), 1, "a path is 1 to 100 of A-Z a-z 0-9 . _ - / with no empty, . or .. part");
    }
  }
  const layout = paths.filter((path) => PATH.test(path) && inLayout(path));
  const files: Record<string, Uint8Array> = {};
  for (const path of layout) {
    files[path] = given[path] as Uint8Array;
  }
  if (layout.length > MAX_ENTRIES) {
    problem("", 2, `${layout.length} files, at most ${MAX_ENTRIES}`);
  }
  if (layout.reduce((sum, path) => sum + (files[path] as Uint8Array).length, 0) > MAX_INFLATED) {
    problem("", 3, `more than ${MAX_INFLATED} bytes`);
  }

  const manifestBytes = files["sylo.json"];
  let manifest: Manifest | undefined;
  if (manifestBytes === undefined) {
    problem("sylo.json", 4, "sylo.json is missing");
  } else if (manifestBytes.length > MANIFEST_MAX) {
    problem("sylo.json", 4, `sylo.json is more than ${MANIFEST_MAX} bytes`);
  } else {
    const source = utf8(manifestBytes);
    let parsed: unknown;
    try {
      parsed = source === undefined ? undefined : JSON.parse(source);
    } catch {
      parsed = undefined;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      problem("sylo.json", 4, "sylo.json is a UTF-8 JSON object");
    } else {
      const result = manifestSchema.safeParse(parsed);
      if (result.success) {
        manifest = result.data;
      } else {
        for (const issue of result.error.issues) {
          problem(`sylo.json#${issue.path.join(".")}`, ruleOfMember(issue.path), issue.message);
        }
      }
    }
  }

  const out: Record<string, Uint8Array> = { ...files };
  const glyphs: Partial<Record<GlyphState, string>> = {};
  const warnings: Problem[] = [];

  const readme = files["README.md"];
  if (readme !== undefined) {
    const text = utf8(readme);
    if (text === undefined || !text.isWellFormed() || [...text].length > LIMITS.readme) {
      problem("README.md", 23, `README.md is UTF-8 text of at most ${LIMITS.readme} code points`);
    }
  }
  for (const icon of ["icon.webp", "icon.png"] as const) {
    const bytes = files[icon];
    if (bytes === undefined) {
      continue;
    }
    const size = pictureSize(bytes);
    if (bytes.length > LIMITS.icon) {
      problem(icon, 22, `the icon is more than ${LIMITS.icon} bytes`);
    } else if (size === undefined || size.format !== (icon.endsWith("png") ? "png" : "webp")) {
      problem(icon, 22, "the icon is not a picture of its extension's format");
    } else if (size.width !== size.height || size.width < 256 || size.width > 512) {
      problem(icon, 22, "the icon is square, 256 to 512 pixels");
    }
  }
  if (files["icon.webp"] !== undefined && files["icon.png"] !== undefined) {
    problem("icon.png", 22, "one icon: icon.webp or icon.png, not both");
  }

  if (manifest?.kind === "app" || (manifest === undefined && files["view/index.html"] !== undefined)) {
    const view = layout.filter((path) => path.startsWith("view/"));
    const index = files["view/index.html"];
    if (index === undefined) {
      problem("view/index.html", 16, "view/index.html is missing");
    } else if (index.length > LIMITS.view) {
      problem("view/index.html", 16, `view/index.html is more than ${LIMITS.view} bytes`);
    } else if (utf8(index) === undefined) {
      problem("view/index.html", 16, "view/index.html is UTF-8");
    }
    if (view.length > LIMITS.viewFiles) {
      problem("view", 16, `${view.length} files in view/, at most ${LIMITS.viewFiles}`);
    }
    if (view.reduce((sum, path) => sum + (files[path] as Uint8Array).length, 0) > LIMITS.viewTotal) {
      problem("view", 16, `view/ is more than ${LIMITS.viewTotal} bytes`);
    }
    for (const path of view) {
      if (!VIEW_EXTENSION.test(path)) {
        problem(path, 16, "view files are .html .js .css .json .svg .webp or .png");
      }
    }
    if (manifest?.kind === "app") {
      const apis = manifest.app.capabilities.map((capability) => capability.api);
      if (new Set(apis).size !== apis.length) {
        problem("sylo.json#app.capabilities", 12, "a capability is named once");
      }
      manifest.app.capabilities.forEach((entry, position) => {
        if (entry.api === "net" && entry.origins === undefined) {
          problem(`sylo.json#app.capabilities.${position}.origins`, 13, "net lists the origins it reaches");
        } else if (entry.api !== "net" && entry.origins !== undefined) {
          problem(`sylo.json#app.capabilities.${position}.origins`, 13, "only net lists origins");
        }
      });
      for (const name of Object.keys(manifest.app.actions)) {
        if ((AUTO_ACTIONS as readonly string[]).includes(name)) {
          problem(`sylo.json#app.actions.${name}`, 35, `"${name}" is a generated table action; a custom action takes another name`);
        }
      }
      for (const found of serverProblems(manifest.app, layout, files)) {
        problem(found.path, found.rule, found.message);
      }
      const sources: Record<string, string> = {};
      for (const path of view.filter((name) => /\.(?:html|js)$/.test(name))) {
        const source = utf8(files[path] as Uint8Array);
        if (source !== undefined) {
          sources[path] = source;
        }
      }
      for (const found of viewProblems(sources, manifest.app)) {
        problem(found.path, found.rule, found.message);
      }
      for (const found of trapProblems(sources)) {
        problem(found.path, found.rule, found.message);
      }
      warnings.push(...dayWarnings(sources), ...formWarnings(sources));
      if (Object.keys(manifest.app.tables).length === 0 && Object.keys(manifest.app.actions).length === 0) {
        if (screenReadsData(manifest.app, sources)) {
          problem(
            "sylo.json#app.actions",
            38,
            "the screen shows data but the app has no read action, so Sylo cannot see it: declare an action (for example `read`) that returns what the screen shows",
          );
        } else {
          warnings.push({ path: "sylo.json#app.actions", rule: 38, message: "the app has no table and no action, so Sylo can do nothing in it" });
        }
      }
      const named = manifest.app.glyph;
      if (named !== undefined && !isGlyphId(named)) {
        problem("sylo.json#app.glyph", 47, `"${named}" is not a glyph of the pack: sylo bundle glyphs <words> finds one`);
      }
      if (named === undefined && files["glyph/idle.svg"] !== undefined) {
        warnings.push({
          path: "sylo.json#app.glyph",
          rule: 47,
          message: "the app draws no glyph of its own in the bar: name one of the pack in app.glyph (sylo bundle glyphs finds it)",
        });
      }
      for (const state of ["idle", "selected", "inactive"] as const) {
        const path = `glyph/${state}.svg`;
        const bytes = files[path];
        if (bytes === undefined) {
          if (state !== "inactive" && manifest.app.glyph === undefined) {
            problem(path, 17, `${path} is missing: name a glyph of the pack in app.glyph (sylo bundle glyphs finds one)`);
          }
          continue;
        }
        const source = utf8(bytes);
        if (source === undefined) {
          problem(path, 18, "a glyph is UTF-8 text");
          continue;
        }
        const result = checkGlyph(source, state);
        if (result.ok) {
          glyphs[state] = result.svg;
          out[path] = new TextEncoder().encode(result.svg);
        } else {
          for (const found of result.problems) {
            problem(path, found.rule, found.message);
          }
        }
      }
    }
  }

  if (manifest?.kind === "skill") {
    const body = files["SKILL.md"];
    const text = body === undefined ? undefined : utf8(body);
    if (text === undefined) {
      problem("SKILL.md", 25, "SKILL.md is missing or not UTF-8");
    } else if (text.trim() === "" || [...text].length > LIMITS.text || !text.isWellFormed()) {
      problem("SKILL.md", 25, `SKILL.md is 1 to ${LIMITS.text} code points`);
    } else if (/^---\s*$/m.test(text.split("\n", 1)[0] ?? "") || /<\/?[a-zA-Z][^>]*>/.test(outsideCode(text))) {
      problem("SKILL.md", 25, "SKILL.md has no front matter and no HTML");
    } else {
      const why = skillLayoutProblem(text, manifest.title);
      if (why !== undefined) {
        problem("SKILL.md", 45, `SKILL.md layout: ${why}`);
      }
    }
    const refs = layout.filter((path) => path.startsWith("references/"));
    if (refs.length > LIMITS.references) {
      problem("references", 26, `${refs.length} references, at most ${LIMITS.references}`);
    }
    for (const path of refs) {
      const ref = utf8(files[path] as Uint8Array);
      if (ref === undefined || ref.trim() === "" || [...ref].length > LIMITS.text || /<\/?[a-zA-Z][^>]*>/.test(outsideCode(ref))) {
        problem(path, 26, `a reference is Markdown of 1 to ${LIMITS.text} code points with no HTML`);
      }
    }
  }

  if (manifest?.kind === "soul") {
    const body = files["SOUL.md"];
    const text = body === undefined ? undefined : utf8(body);
    if (text === undefined) {
      problem("SOUL.md", 28, "SOUL.md is missing or not UTF-8");
    } else {
      const why = personalityProblem(text);
      if (why !== undefined) {
        problem("SOUL.md", 28, `SOUL.md ${why}`);
      }
    }
  }

  if (problems.length > 0 || manifest === undefined) {
    return { ok: false, problems };
  }
  const normalized = Object.fromEntries(Object.entries(out).filter(([path]) => inLayout(path)));
  return { ok: true, manifest, files: normalized, hash: await bundleHash(normalized), glyphs, warnings };
}
