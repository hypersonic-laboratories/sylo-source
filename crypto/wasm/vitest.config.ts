import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cloudflareTest } from "@cloudflare/vitest-pool-workers";
import ts from "typescript";
import { defineConfig } from "vitest/config";

/** A module of this package for a Worker that runs it as written, its TypeScript types stripped: workerd runs JavaScript only. */
function stripped(path: string): { readonly type: "ESModule"; readonly path: string; readonly contents: string } {
  const source = readFileSync(new URL(path, import.meta.url), "utf8");
  const compilerOptions = { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true };
  return { type: "ESModule", path: fileURLToPath(new URL(path, import.meta.url)), contents: ts.transpileModule(source, { compilerOptions }).outputText };
}

// A Worker beside the tests' that makes an instance at its global scope (test/workers/global-scope.ts): the tests' own modules load inside
// a handler, where workerd allows what global scope doesn't.
const globalScope = {
  name: "global-scope",
  compatibilityDate: "2026-08-15",
  modulesRoot: fileURLToPath(new URL(".", import.meta.url)),
  modules: [
    stripped("test/workers/global-scope.ts"),
    stripped("ts/index.ts"),
    stripped("ts/runtime.ts"),
    stripped("ts/tape.ts"),
    { type: "CompiledWasm" as const, path: fileURLToPath(new URL("dist/wasm/sylo_crypto.wasm", import.meta.url)) },
  ],
};

// The same cases in both runtimes: the module as Node runs it for the backend and the terminal client, and as workerd runs it for the edge,
// your Sylo's object and the key-release Worker. Both need the built .wasm files (`pnpm build:wasm`).
export default defineConfig({
  resolve: { conditions: ["@sylo/source"] },
  ssr: { resolve: { conditions: ["@sylo/source"] } },
  test: {
    projects: [
      { extends: true, test: { name: "crypto (node)", environment: "node", include: ["test/node/**/*.test.ts", "ts/**/*.test.ts"] } },
      {
        extends: true,
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./test/workers/wrangler.jsonc" },
            miniflare: { serviceBindings: { GLOBAL_SCOPE: globalScope.name }, workers: [globalScope] },
          }),
        ],
        test: { name: "crypto (workerd)", include: ["test/workers/**/*.test.ts"] },
      },
    ],
  },
});
