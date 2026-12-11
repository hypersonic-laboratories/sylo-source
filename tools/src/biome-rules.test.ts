import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const biome = createRequire(import.meta.url).resolve("@biomejs/biome/bin/biome");

const MODULE_STATE = "Module scope is shared";
const GLOBAL_OBJECT = "and so is the global object";
const CRYPTO_INSTANCE = "One SyloCrypto instance per Durable Object";
const CRYPTO_IMPORT = "Import SyloCrypto from @sylo/crypto by its own name";
const WASM_IMPORT = 'import wasm from "@sylo/crypto/sylo_crypto.wasm";\n\n';
const CRYPTO_IMPORTS = 'import { SyloCrypto } from "@sylo/crypto";\nimport wasm from "@sylo/crypto/sylo_crypto.wasm";\n\n';
const MATH_RANDOM = "Math.random() is predictable";
const BIGINT = "No BigInt";
const APPS_DOOR = "Reach an app only through the registry or the record";

interface Diagnostic {
  readonly category: string;
  readonly message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function diagnosticsByFile(report: unknown): Map<string, Diagnostic[]> {
  const byFile = new Map<string, Diagnostic[]>();
  const list = isRecord(report) && Array.isArray(report.diagnostics) ? report.diagnostics : [];
  for (const item of list) {
    const location: unknown = isRecord(item) ? item.location : undefined;
    const path = isRecord(location) && typeof location.path === "string" ? location.path.replaceAll("\\", "/") : "";
    const category = isRecord(item) && typeof item.category === "string" ? item.category : "";
    const message = isRecord(item) && typeof item.message === "string" ? item.message : "";
    byFile.set(path, [...(byFile.get(path) ?? []), { category, message }]);
  }
  return byFile;
}

// Lints files laid out as in the repo, under a copy of the repo's own Biome config and plugins.
function lint(files: Readonly<Record<string, string>>): Map<string, Diagnostic[]> {
  const dir = mkdtempSync(join(tmpdir(), "sylo-biome-"));
  try {
    cpSync(join(repoRoot, "biome.json"), join(dir, "biome.json"));
    cpSync(join(repoRoot, "tools/biome"), join(dir, "tools/biome"), { recursive: true });
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), text);
    }
    const args = [biome, "lint", "--reporter=json", "--vcs-enabled=false", "--max-diagnostics=none", ...Object.keys(files)];
    const run = spawnSync(process.execPath, args, { cwd: dir, encoding: "utf8" });
    return diagnosticsByFile(JSON.parse(run.stdout));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Each planted file must draw every message listed for it.
const planted: Record<string, { readonly text: string; readonly category: string; readonly message?: string | readonly string[] }> = {
  // An app's folder is reached only through the registry and the record.
  "apps/app/src/features/nav-bad.ts": {
    text: 'import { RemoteScreen } from "@/apps/remote/RemoteScreen";\n\nexport const screen = RemoteScreen;\n',
    category: "plugin",
    message: APPS_DOOR,
  },
  "apps/app/src/features/nav-folder.ts": { text: 'export { RemoteScreen } from "@/apps/remote";\n', category: "plugin", message: APPS_DOOR },
  "apps/app/src/features/nav-places.ts": {
    text: 'import { entriesOf } from "@/apps/places";\n\nexport const read = entriesOf;\n',
    category: "plugin",
    message: APPS_DOOR,
  },
  "apps/app/src/features/nav-require.ts": {
    text: 'export function load(): unknown {\n  return require("@/apps/remote/RemoteScreen");\n}\n',
    category: "plugin",
    message: APPS_DOOR,
  },
  "apps/app/src/features/nav-lazy.ts": {
    text: 'export async function load(): Promise<unknown> {\n  return await import("@/apps/remote/RemoteScreen");\n}\n',
    category: "plugin",
    message: APPS_DOOR,
  },
  "apps/app/src/apps/hub/from-remote.ts": {
    text: 'import { thing } from "@/apps/remote/thing";\n\nexport const other = thing;\n',
    category: "plugin",
    message: APPS_DOOR,
  },
  "apps/app/src/apps/hub/from-itself.ts": {
    text: 'import { thing } from "@/apps/hub/thing";\n\nexport const own = thing;\n',
    category: "plugin",
    message: APPS_DOOR,
  },
  "apps/edge/src/let-binding.ts": {
    text: "let count = 0;\nexport function bump(): number {\n  count += 1;\n  return count;\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/var-binding.ts": {
    text: "var count = 0;\nexport function bump(): number {\n  count += 1;\n  return count;\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/exported-let.ts": {
    text: 'export let current = "";\nexport function set(value: string): void {\n  current = value;\n}\n',
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/map.ts": {
    text: "const sessions = new Map<string, string>();\nexport function remember(id: string, key: string): void {\n  sessions.set(id, key);\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/array.ts": {
    text: "const seen: string[] = [];\nexport function see(id: string): void {\n  seen.push(id);\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/object.ts": {
    text: "const cache: Record<string, string> = {};\nexport function put(id: string, value: string): void {\n  cache[id] = value;\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/satisfies.ts": {
    text: [
      "const totals = { messages: 0 } satisfies Record<string, number>;",
      "export function count(): number {",
      "  totals.messages += 1;",
      "  return totals.messages;",
      "}",
      "",
    ].join("\n"),
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/static-field.ts": { text: "export class Room {\n  static rooms = 0;\n}\n", category: "plugin", message: MODULE_STATE },
  "apps/edge/src/static-map.ts": {
    text: "export class Room {\n  static readonly byId = new Map<string, Room>();\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/global.ts": {
    text: "export function remember(key: string): void {\n  globalThis.lastKey = key;\n}\n",
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/keyrelease/src/state.ts": {
    text: "let released = 0;\nexport function release(): number {\n  released += 1;\n  return released;\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/crypto-module.ts": {
    text: `${CRYPTO_IMPORTS}const crypto = SyloCrypto.instantiate(wasm);\n\nexport function current(): SyloCrypto {\n  return crypto;\n}\n`,
    category: "plugin",
    message: CRYPTO_INSTANCE,
  },
  "apps/edge/src/crypto-options.ts": {
    text: `${CRYPTO_IMPORTS}export const shared = Object.freeze({ crypto: SyloCrypto.instantiate(wasm, { production: true }) });\n`,
    category: "plugin",
    message: CRYPTO_INSTANCE,
  },
  "apps/keyrelease/src/crypto-static.ts": {
    text: `${CRYPTO_IMPORTS}export class Release {\n  static readonly crypto = SyloCrypto.instantiate(wasm);\n}\n`,
    category: "plugin",
    message: CRYPTO_INSTANCE,
  },
  "apps/keyrelease/src/crypto-static-block.ts": {
    text: `${CRYPTO_IMPORTS}export class Release {\n  static crypto: SyloCrypto | undefined;\n  static {\n    Release.crypto = SyloCrypto.instantiate(wasm);\n  }\n}\n`,
    category: "plugin",
    message: CRYPTO_INSTANCE,
  },
  // Spellings the one-instance rule can't read, each of which made an instance at module scope unflagged.
  "apps/edge/src/crypto-renamed.ts": {
    text: `import { SyloCrypto as Crypto } from "@sylo/crypto";\n${WASM_IMPORT}export const crypto = Crypto.instantiate(wasm);\n`,
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/edge/src/crypto-namespace.ts": {
    text: `import * as sylo from "@sylo/crypto";\n${WASM_IMPORT}export const crypto = sylo.SyloCrypto.instantiate(wasm);\n`,
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/keyrelease/src/crypto-destructured.ts": {
    text: `${CRYPTO_IMPORTS}const { instantiate } = SyloCrypto;\nexport const crypto = instantiate(wasm);\n`,
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/edge/src/crypto-held.ts": {
    text: `${CRYPTO_IMPORTS}const Crypto = SyloCrypto;\nexport const crypto = Crypto.instantiate(wasm);\n`,
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/edge/src/crypto-optional-call.ts": {
    text: `${CRYPTO_IMPORTS}export const crypto = SyloCrypto.instantiate?.(wasm);\n`,
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/edge/src/crypto-dynamic.ts": {
    text: `${WASM_IMPORT}const sylo = await import("@sylo/crypto");\nexport const crypto = sylo.SyloCrypto.instantiate(wasm);\n`,
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/edge/src/crypto-reexport.ts": { text: 'export { SyloCrypto as Crypto } from "@sylo/crypto";\n', category: "plugin", message: CRYPTO_IMPORT },
  "apps/edge/src/object-create.ts": {
    text: `${CRYPTO_IMPORTS}const holder: { crypto?: SyloCrypto } = Object.create(null);\nexport function get(): SyloCrypto {\n  holder.crypto ??= SyloCrypto.instantiate(wasm);\n  return holder.crypto;\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/reflect-set.ts": {
    text: `${CRYPTO_IMPORTS}export function init(): void {\n  Reflect.set(globalThis, "crypto", SyloCrypto.instantiate(wasm));\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/keyrelease/src/define-property.ts": {
    // biome-ignore lint/security/noSecrets: a line of code in a fixture, which only looks random to the check.
    text: 'export function remember(key: string): void {\n  Object.defineProperty(globalThis, "lastKey", { value: key });\n}\n',
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/assign-global.ts": {
    text: "export function remember(key: string): void {\n  Object.assign(globalThis, { lastKey: key });\n}\n",
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  // The package by another way in, each eager at module scope and lazy in a function.
  "apps/edge/src/import-default.ts": {
    text: `import Crypto from "@sylo/crypto";\n${WASM_IMPORT}export const crypto = Crypto.SyloCrypto.instantiate(wasm);\n`,
    category: "plugin",
    message: [CRYPTO_IMPORT, MODULE_STATE],
  },
  "apps/edge/src/import-combined.ts": {
    text: 'import wasm, { SyloCrypto } from "@sylo/crypto";\n\nexport class Room {\n  readonly crypto = SyloCrypto.instantiate(wasm);\n}\n',
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/edge/src/export-all.ts": { text: 'export * from "@sylo/crypto";\n', category: "plugin", message: CRYPTO_IMPORT },
  "apps/edge/src/import-template.ts": {
    text: `${WASM_IMPORT}const { SyloCrypto: S } = await import(\`@sylo/crypto\`);\nexport const crypto = S.instantiate(wasm);\n`,
    category: "plugin",
    message: [CRYPTO_IMPORT, MODULE_STATE],
  },
  "apps/edge/src/import-concatenated.ts": {
    text: `${WASM_IMPORT}const sylo = await import("@sylo/" + "crypto");\nexport const crypto = sylo.SyloCrypto.instantiate(wasm);\n`,
    category: "plugin",
    message: [CRYPTO_IMPORT, MODULE_STATE],
  },
  "apps/edge/src/import-named.ts": {
    text: `${WASM_IMPORT}const name = "@sylo/crypto";\nconst sylo = await import(name);\nexport const crypto = sylo.SyloCrypto.instantiate(wasm);\n`,
    category: "plugin",
    message: [CRYPTO_IMPORT, MODULE_STATE],
  },
  "apps/edge/src/import-path.ts": {
    text: `${WASM_IMPORT}import { SyloCrypto as S } from "../../../crypto/wasm/ts/index.ts";\n\nexport const crypto = S.instantiate(wasm);\n`,
    category: "plugin",
    message: [CRYPTO_IMPORT, MODULE_STATE],
  },
  "apps/edge/src/import-reexported.ts": {
    text: `${WASM_IMPORT}import { S } from "../lib/reexport.ts";\n\nexport const crypto = S.instantiate(wasm);\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/lib/reexport.ts": { text: 'export { SyloCrypto as S } from "@sylo/crypto";\n', category: "plugin", message: CRYPTO_IMPORT },
  "apps/edge/src/import-require.ts": {
    text: `${WASM_IMPORT}import { createRequire } from "node:module";\n\nconst sylo = createRequire(import.meta.url)("@sylo/crypto");\nexport const crypto = sylo.SyloCrypto.instantiate(wasm);\n`,
    category: "plugin",
    message: [CRYPTO_IMPORT, MODULE_STATE],
  },
  "apps/keyrelease/src/lazy-import-concatenated.ts": {
    text: 'export async function load(): Promise<unknown> {\n  return await import("@sylo/" + "crypto");\n}\n',
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/keyrelease/src/lazy-require.ts": {
    text: 'import { createRequire } from "node:module";\n\nexport function load(): unknown {\n  return createRequire(import.meta.url)("@sylo/crypto");\n}\n',
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/keyrelease/src/lazy-require-template.ts": {
    text: 'import { createRequire } from "node:module";\n\nexport function load(): unknown {\n  return createRequire(import.meta.url)(`@sylo/crypto`);\n}\n',
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/keyrelease/src/lazy-path.ts": {
    text: `${WASM_IMPORT}import { SyloCrypto as S } from "../../../crypto/wasm/ts/index.ts";\n\nexport class Release {\n  readonly crypto = S.instantiate(wasm);\n}\n`,
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  // SyloCrypto held, or an instance passed on, at module scope.
  "apps/edge/src/crypto-bound.ts": {
    text: `${CRYPTO_IMPORTS}const make = SyloCrypto.instantiate.bind(SyloCrypto);\nexport const crypto = make(wasm);\n`,
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/edge/src/crypto-in-array.ts": {
    text: `${CRYPTO_IMPORTS}export const crypto = [SyloCrypto.instantiate][0](wasm);\n`,
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/edge/src/crypto-call.ts": {
    text: `${CRYPTO_IMPORTS}export const crypto = SyloCrypto.instantiate.call(SyloCrypto, wasm);\n`,
    category: "plugin",
    message: CRYPTO_IMPORT,
  },
  "apps/edge/src/crypto-kept.ts": {
    text: `${CRYPTO_IMPORTS}function keep(value: unknown): unknown {\n  return value;\n}\nexport const held = keep(SyloCrypto.instantiate(wasm));\n`,
    category: "plugin",
    message: [CRYPTO_INSTANCE, MODULE_STATE],
  },
  // Holders made at module scope and filled later, in any spelling.
  "apps/edge/src/let-cache.ts": {
    text: `${CRYPTO_IMPORTS}let cache: unknown;\nexport function get(): unknown {\n  cache ??= SyloCrypto.instantiate(wasm);\n  return cache;\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/null-prototype.ts": { text: "export const holder = Object.create(null);\n", category: "plugin", message: MODULE_STATE },
  "apps/edge/src/array-cast.ts": {
    text: `${CRYPTO_IMPORTS}const box = [] as unknown[];\nexport function get(): unknown {\n  box[0] ??= SyloCrypto.instantiate(wasm);\n  return box[0];\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/object-parenthesized.ts": {
    text: `${CRYPTO_IMPORTS}const box = ({}) as { c?: unknown };\nexport function get(): unknown {\n  box.c ??= SyloCrypto.instantiate(wasm);\n  return box.c;\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/object-create-cast.ts": {
    text: `${CRYPTO_IMPORTS}const box = Object.create(null, {}) as { c?: unknown };\nexport function get(): unknown {\n  box.c ??= SyloCrypto.instantiate(wasm);\n  return box.c;\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/new-object.ts": {
    text: `${CRYPTO_IMPORTS}const box: { c?: unknown } = new Object();\nexport function get(): unknown {\n  box.c ??= SyloCrypto.instantiate(wasm);\n  return box.c;\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/class-instance.ts": {
    text: `${CRYPTO_IMPORTS}class Box {\n  c: unknown;\n}\nconst box = new Box();\nexport function get(): unknown {\n  box.c ??= SyloCrypto.instantiate(wasm);\n  return box.c;\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/from-entries.ts": {
    text: `${CRYPTO_IMPORTS}const box: { c?: unknown } = Object.fromEntries([]);\nexport function get(): unknown {\n  box.c ??= SyloCrypto.instantiate(wasm);\n  return box.c;\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/factory.ts": {
    text: `${CRYPTO_IMPORTS}function make(): { c?: unknown } {\n  return {};\n}\nconst box = make();\nexport function get(): unknown {\n  box.c ??= SyloCrypto.instantiate(wasm);\n  return box.c;\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/array-from.ts": {
    text: `${CRYPTO_IMPORTS}const box: unknown[] = Array.from([]);\nexport function get(): unknown {\n  box[0] ??= SyloCrypto.instantiate(wasm);\n  return box[0];\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/function-property.ts": {
    text: `${CRYPTO_IMPORTS}export function get(): unknown {\n  get.c ??= SyloCrypto.instantiate(wasm);\n  return get.c;\n}\nget.c = undefined as unknown;\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/type-assertion.ts": {
    text: `${CRYPTO_IMPORTS}const box = <unknown[]>[];\nexport function get(): unknown {\n  box[0] ??= SyloCrypto.instantiate(wasm);\n  return box[0];\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/non-null.ts": {
    text: "const box = [] as string[];\nconst held = box!;\nexport function see(id: string): void {\n  held.push(id);\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/spread.ts": {
    text: "const BASE = Object.freeze({ messages: 100 });\nexport const limits = { ...BASE };\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/frozen-map.ts": {
    text: "const map = Object.freeze(new Map<string, string>());\nexport function put(id: string, key: string): void {\n  map.set(id, key);\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/frozen-call.ts": {
    text: "function make(): { seen: string[] } {\n  return { seen: [] };\n}\nconst box = Object.freeze(make());\nexport function see(id: string): void {\n  box.seen.push(id);\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/frozen-outside-only.ts": {
    text: "const box = Object.freeze({ seen: [] as string[] });\nexport function see(id: string): void {\n  box.seen.push(id);\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/weak-ref.ts": {
    text: "const ref = new WeakRef({});\nexport function get(): object | undefined {\n  return ref.deref();\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/global-regex.ts": {
    text: "const WORDS = /\\w+/g;\nexport function first(text: string): string | undefined {\n  return WORDS.exec(text)?.[0];\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/tagged-template.ts": {
    text: "function tag(parts: TemplateStringsArray): string[] {\n  return [...parts];\n}\nexport const parts = tag`a`;\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/top-level-call.ts": { text: 'import { register } from "./lib.ts";\n\nregister("room");\n', category: "plugin", message: MODULE_STATE },
  "apps/edge/src/top-level-loop.ts": {
    text: 'import { register } from "./lib.ts";\n\nconst KINDS = ["text"] as const;\nfor (const kind of KINDS) {\n  register(kind);\n}\n',
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/default-export-field.ts": {
    text: "export default {\n  count: 0,\n  fetch(): Response {\n    return new Response();\n  },\n};\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/default-export-shorthand.ts": {
    text: "const count = 0;\nexport default {\n  count,\n  fetch(): Response {\n    return new Response();\n  },\n};\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/default-export-spread.ts": {
    text: "const BASE = Object.freeze({ count: 0 });\nexport default {\n  ...BASE,\n  fetch(): Response {\n    return new Response();\n  },\n};\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/default-export-empty.ts": { text: "export default {};\n", category: "plugin", message: MODULE_STATE },
  "apps/edge/src/top-level-increment.ts": { text: 'import { stats } from "./lib.ts";\n\nstats.loads++;\n', category: "plugin", message: MODULE_STATE },
  "apps/edge/src/top-level-pre-increment.ts": { text: 'import { stats } from "./lib.ts";\n\n++stats.loads;\n', category: "plugin", message: MODULE_STATE },
  "apps/edge/src/methods-holder.ts": {
    text: "export const handler = {\n  run(): string[] {\n    return [];\n  },\n};\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/import-at-module-scope.ts": {
    text: 'const lib = await import("./lib.ts");\nexport const room = lib.room;\n',
    category: "plugin",
    message: MODULE_STATE,
  },
  // Static members.
  "apps/edge/src/static-private.ts": {
    text: `${CRYPTO_IMPORTS}export class Room {\n  static #crypto: unknown;\n  get(): unknown {\n    Room.#crypto ??= SyloCrypto.instantiate(wasm);\n    return Room.#crypto;\n  }\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/static-array-cast.ts": {
    text: `${CRYPTO_IMPORTS}export class Room {\n  static readonly box = [] as unknown[];\n  get(): unknown {\n    Room.box[0] ??= SyloCrypto.instantiate(wasm);\n    return Room.box[0];\n  }\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/static-instance.ts": {
    text: `${CRYPTO_IMPORTS}class Box {\n  c: unknown;\n}\nexport class Room {\n  static readonly box = new Box();\n  get(): unknown {\n    Room.box.c ??= SyloCrypto.instantiate(wasm);\n    return Room.box.c;\n  }\n}\n`,
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/static-block.ts": {
    text: "export class Room {\n  static readonly box: { c?: unknown };\n  static {\n    Room.box = {};\n  }\n}\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  "apps/edge/src/class-expression-static.ts": {
    text: "export const Room = class {\n  static readonly byId = new Map<string, string>();\n};\n",
    category: "plugin",
    message: MODULE_STATE,
  },
  // The global object, reached otherwise than as globalThis.name.
  "apps/edge/src/global-cast.ts": {
    text: `${CRYPTO_IMPORTS}export function get(): unknown {\n  (globalThis as Record<string, unknown>).c = SyloCrypto.instantiate(wasm);\n  return 1;\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/global-nullish.ts": {
    text: `${CRYPTO_IMPORTS}declare global {\n  var c: unknown;\n}\nexport function get(): unknown {\n  globalThis.c ??= SyloCrypto.instantiate(wasm);\n  return globalThis.c;\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/global-plain.ts": {
    text: `${CRYPTO_IMPORTS}declare global {\n  var c: unknown;\n}\nexport function get(): unknown {\n  globalThis.c = SyloCrypto.instantiate(wasm);\n  return globalThis.c;\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/self-reflect.ts": {
    text: `${CRYPTO_IMPORTS}export function get(): unknown {\n  Reflect.set(self, "c", SyloCrypto.instantiate(wasm));\n  return Reflect.get(self, "c");\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/global-alias.ts": {
    text: `${CRYPTO_IMPORTS}const g: Record<string, unknown> = globalThis;\nexport function get(): unknown {\n  g.c ??= SyloCrypto.instantiate(wasm);\n  return g.c;\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/global-destructured.ts": { text: "export const { crypto } = globalThis;\n", category: "plugin", message: GLOBAL_OBJECT },
  "apps/edge/src/global-passed.ts": {
    text: "function keep(value: unknown): unknown {\n  return value;\n}\nexport const held = keep(globalThis);\n",
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/global-assign-crypto.ts": {
    text: `${CRYPTO_IMPORTS}export function get(): unknown {\n  Object.assign(globalThis, { c: SyloCrypto.instantiate(wasm) });\n  return 1;\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/self-define.ts": {
    text: `${CRYPTO_IMPORTS}export function get(): unknown {\n  Object.defineProperty(self, "c", { value: SyloCrypto.instantiate(wasm) });\n  return 1;\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/global-define-crypto.ts": {
    text: `${CRYPTO_IMPORTS}export function get(): unknown {\n  Object.defineProperty(globalThis, "c", { value: SyloCrypto.instantiate(wasm) });\n  return 1;\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/global-reflect-crypto.ts": {
    text: `${CRYPTO_IMPORTS}export function get(): unknown {\n  Reflect.set(globalThis, "c", SyloCrypto.instantiate(wasm));\n  return 1;\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/global-parenthesized.ts": {
    text: `${CRYPTO_IMPORTS}export function get(): unknown {\n  Object.assign((globalThis), { c: SyloCrypto.instantiate(wasm) });\n  return 1;\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/edge/src/global-index-cast.ts": {
    text: `${CRYPTO_IMPORTS}export function get(): unknown {\n  (globalThis as any)["c"] = SyloCrypto.instantiate(wasm);\n  return 1;\n}\n`,
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/keyrelease/src/reflect-define.ts": {
    // biome-ignore lint/security/noSecrets: a line of code in a fixture, which only looks random to the check.
    text: 'export function remember(key: string): void {\n  Reflect.defineProperty(globalThis, "lastKey", { value: key });\n}\n',
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/keyrelease/src/define-properties.ts": {
    text: "export function remember(key: string): void {\n  Object.defineProperties(globalThis, { lastKey: { value: key } });\n}\n",
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/keyrelease/src/global-index.ts": {
    text: 'export function remember(name: string, key: string): void {\n  globalThis[name as "lastKey"] = key;\n}\n',
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/keyrelease/src/global-deep-write.ts": {
    text: "export function mark(): void {\n  globalThis.crypto.marked = true;\n}\n",
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "apps/keyrelease/src/global-deep-index.ts": {
    text: 'export function mark(name: string): void {\n  globalThis.crypto[name as "marked"] = true;\n}\n',
    category: "plugin",
    message: GLOBAL_OBJECT,
  },
  "packages/loop/src/workers-import.ts": {
    text: 'import { DurableObject } from "cloudflare:workers";\n\nexport class Room extends DurableObject {}\n',
    category: "lint/style/noRestrictedImports",
  },
  "packages/loop/src/types-import.ts": {
    text: [
      'import type { Fetcher } from "@cloudflare/workers-types";',
      "",
      "export function call(service: Fetcher): Promise<Response> {",
      '  return service.fetch("https://example.com/");',
      "}",
      "",
    ].join("\n"),
    category: "lint/style/noRestrictedImports",
  },
  "packages/loop/src/binding.ts": {
    text: "export function storage(state: DurableObjectState): unknown {\n  return state.storage;\n}\n",
    category: "lint/style/noRestrictedTypes",
  },
  "packages/loop/src/rewriter.ts": {
    text: "export function rewriter(): unknown {\n  return new HTMLRewriter();\n}\n",
    category: "lint/style/noRestrictedGlobals",
  },
  "packages/loop/src/cache.ts": { text: "export function cache(): unknown {\n  return caches.default;\n}\n", category: "lint/style/noRestrictedGlobals" },
  "packages/loop/src/room.test.ts": {
    text: 'import { env } from "cloudflare:test";\nimport { expect, it } from "vitest";\n\nit("has bindings", () => {\n  expect(env).toBeDefined();\n});\n',
    category: "lint/style/noRestrictedImports",
  },
  "packages/loop/src/random.ts": {
    text: "export function pick<T>(items: readonly T[]): T | undefined {\n  return items[Math.floor(Math.random() * items.length)];\n}\n",
    category: "plugin",
    message: MATH_RANDOM,
  },
  "packages/loop/src/bigint-literal.ts": { text: "export const big = 10n;\n", category: "plugin", message: BIGINT },
  "packages/loop/src/bigint-call.ts": { text: "export const big = BigInt(10);\n", category: "plugin", message: BIGINT },
};

const clean: Record<string, string> = {
  "apps/edge/src/room.ts": [
    'import { DurableObject } from "cloudflare:workers";',
    "",
    "const LIMITS = Object.freeze({ messages: 100 });",
    'const KINDS = ["text", "card"] as const;',
    "const encoder = new TextEncoder();",
    "",
    "export class Room extends DurableObject {",
    '  static readonly LABEL = "room";',
    "  private count = 0;",
    "",
    "  bump(): number {",
    "    let next = this.count + 1;",
    "    next = Math.min(next, LIMITS.messages);",
    "    this.count = next;",
    "    return next;",
    "  }",
    "}",
    "",
    "export function isKind(value: string): boolean {",
    "  return KINDS.some((kind) => kind === value);",
    "}",
    "",
    "export function encode(text: string): Uint8Array {",
    "  const parts: string[] = [];",
    "  parts.push(text);",
    '  return encoder.encode(parts.join(""));',
    "}",
    "",
  ].join("\n"),
  // The doors into the apps, the routes that mount an app's screen, an app's own files, and tests.
  "apps/app/src/features/nav-ok.ts": [
    'import { APPS } from "@/apps/registry";',
    'import { useAppsRecord } from "@/apps/record";',
    "",
    "export const shown = [APPS, useAppsRecord];",
    "",
  ].join("\n"),
  "apps/app/src/app/remote.tsx": 'import { RemoteScreen } from "@/apps/remote/RemoteScreen";\n\nexport default RemoteScreen;\n',
  "apps/app/src/apps/remote/RemoteScreen.ts": [
    'import { list } from "./list";',
    'import { useAppsRecord } from "@/apps/record";',
    'import { Button } from "@/ui/Button";',
    "",
    "export const RemoteScreen = [list, useAppsRecord, Button];",
    "",
  ].join("\n"),
  "apps/app/src/features/nav-bad.test.ts": 'import { RemoteScreen } from "@/apps/remote/RemoteScreen";\n\nexport const screen = RemoteScreen;\n',
  // Each app declares the package its fixtures import, as the real ones do.
  "apps/edge/package.json": '{ "name": "@sylo/edge", "private": true, "dependencies": { "@sylo/crypto": "workspace:*" } }\n',
  "apps/keyrelease/package.json": '{ "name": "@sylo/keyrelease", "private": true, "dependencies": { "@sylo/crypto": "workspace:*" } }\n',
  "apps/api/package.json": '{ "name": "@sylo/api", "private": true, "dependencies": { "@sylo/crypto": "workspace:*" } }\n',
  "apps/edge/src/crypto-room.ts": [
    CRYPTO_IMPORTS.trimEnd(),
    'import { DurableObject } from "cloudflare:workers";',
    "",
    "export const instantiate = (module: WebAssembly.Module): SyloCrypto => SyloCrypto.instantiate(module);",
    "",
    "export class Room extends DurableObject {",
    "  readonly crypto = SyloCrypto.instantiate(wasm);",
    "  readonly production: SyloCrypto;",
    "",
    "  constructor(ctx: DurableObjectState, env: unknown) {",
    "    super(ctx, env);",
    "    this.production = SyloCrypto.instantiate(wasm, { production: true });",
    "  }",
    "",
    "  fresh(): SyloCrypto {",
    "    return SyloCrypto.instantiate(wasm);",
    "  }",
    "}",
    "",
  ].join("\n"),
  "apps/edge/src/crypto.test.ts": `${CRYPTO_IMPORTS}export const crypto = SyloCrypto.instantiate(wasm);\n`,
  "apps/api/src/crypto.ts": `${CRYPTO_IMPORTS}export const crypto = SyloCrypto.instantiate(wasm);\n`,
  "apps/api/src/crypto-namespace.ts": 'import * as sylo from "@sylo/crypto";\n\nexport const crypto = sylo;\n',
  "apps/edge/src/crypto-types.ts": [
    'import type { SyloCrypto } from "@sylo/crypto";',
    'import { SyloCryptoError } from "@sylo/crypto";',
    "",
    "export function failed(error: unknown, crypto: SyloCrypto): boolean {",
    "  return error instanceof SyloCryptoError && crypto.testInputs;",
    "}",
    "",
    "export const EMPTY = Object.freeze(Object.create(null));",
    "",
    "export function holder(): Record<string, string> {",
    "  const fields = Object.create(null);",
    '  Reflect.set(fields, "kind", "holder");',
    "  return fields;",
    "}",
    "",
  ].join("\n"),
  // What module scope may hold: constants, frozen or `as const` data, functions, classes and objects of methods, and reads of the global object.
  "apps/edge/src/constants.ts": [
    'const HEAD = "head";',
    "export const SLICE_MS = 13 * 60_000;",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the fixture's own template literal.
    "export const LINE = `${HEAD}-${SLICE_MS}`;",
    "export const TOKEN = /^[A-Za-z0-9_-]{32,256}$/i;",
    'export const KINDS = Object.freeze(["text", "card"] as const);',
    'export const NESTED = [["text"], { kind: "card" }] as const;',
    'export const ROUTING = Object.freeze({ zdr: true, nested: Object.freeze({ deny: "all" }), list: Object.freeze([1, 2]) });',
    "export const BODY = JSON.stringify({ error: { code: 402, metadata: {} } });",
    "export const CLOCK = Object.freeze({ now: () => Date.now() });",
    "export const handler = Object.freeze({",
    "  run(): string[] {",
    "    return [];",
    "  },",
    "});",
    "export const uuid = (): string => globalThis.crypto.randomUUID();",
    "export const cacheStorage = (): CacheStorage => self.caches;",
    "export async function load(): Promise<unknown> {",
    '  return await import("./room.ts");',
    "}",
    "export function list(items: string[] = []): string[] {",
    "  return items;",
    "}",
    "export class Limits {",
    "  static readonly DEFAULTS = Object.freeze({ messages: 100 });",
    "  static readonly EMPTY: { c?: unknown } = Object.freeze({}) as { c?: unknown };",
    "  readonly messages = Limits.DEFAULTS.messages;",
    "  readonly seen: string[] = [];",
    "  readonly strict: boolean;",
    "",
    "  constructor(options: { strict?: boolean } = {}) {",
    "    this.strict = options.strict === true;",
    "  }",
    "",
    "  kinds(extra: string[] = []): string[] {",
    "    return [...this.seen, ...extra];",
    "  }",
    "}",
    "",
  ].join("\n"),
  "apps/edge/src/crypto-field.ts": `${CRYPTO_IMPORTS}export class Room {\n  readonly crypto = SyloCrypto.instantiate(wasm);\n}\n`,
  // The Worker's handler: the default export's object of methods.
  "apps/edge/src/main.ts": [
    "export default {",
    "  fetch(): Response {",
    '    return new Response("ok", { headers: { "content-type": "text/plain" } });',
    "  },",
    "};",
    "",
  ].join("\n"),
  "apps/edge/src/room.test.ts": "let calls = 0;\nexport function count(): number {\n  calls += 1;\n  return calls;\n}\n",
  "apps/api/src/state.ts": "let calls = 0;\nexport function count(): number {\n  calls += 1;\n  return calls;\n}\n",
  "packages/loop/src/store.ts": [
    "export interface KeyValue {",
    "  get(key: string): Promise<string | undefined>;",
    "}",
    "",
    "export async function greeting(store: KeyValue): Promise<string> {",
    '  return (await store.get("greeting")) ?? "hello";',
    "}",
    "",
    "export function newId(): string {",
    "  return crypto.randomUUID();",
    "}",
    "",
  ].join("\n"),
};

describe("Biome rules", () => {
  let results = new Map<string, Diagnostic[]>();

  beforeAll(() => {
    results = lint({ ...Object.fromEntries(Object.entries(planted).map(([path, { text }]) => [path, text])), ...clean });
  }, 30_000);

  it("report only on the fixture files", () => {
    const expected = new Set([...Object.keys(planted), ...Object.keys(clean)]);
    expect([...results.keys()].filter((path) => !expected.has(path))).toEqual([]);
  });

  it.each(Object.entries(planted))("fail on the planted violation in %s", (path, { category, message }) => {
    for (const expected of [message ?? ""].flat()) {
      const found = (results.get(path) ?? []).filter((d) => d.category === category && d.message.includes(expected));
      expect(found, `${expected}: ${JSON.stringify(results.get(path))}`).not.toHaveLength(0);
    }
  });

  it.each(Object.keys(clean))("pass the clean file %s", (path) => {
    expect(results.get(path) ?? []).toEqual([]);
  });
});
