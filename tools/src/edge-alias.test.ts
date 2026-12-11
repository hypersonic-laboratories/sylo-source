// Wrangler's bundler takes no `@sylo/source` export condition, so every `@sylo/<package>/<subpath>` the edge Worker reaches needs its own `alias` line in
// apps/edge/wrangler.jsonc; a missing one fails the deploy's esbuild step ("Could not resolve"). This walks the Worker's import graph from its entry
// through relative imports and aliased packages, so an import added three packages deep is caught the same as one in apps/edge/src.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const EDGE = fileURLToPath(new URL("../../apps/edge/", import.meta.url));

function config(): { main: string; alias: Record<string, string> } {
  const path = join(EDGE, "wrangler.jsonc");
  const parsed = ts.parseConfigFileTextToJson(path, readFileSync(path, "utf8"));
  if (parsed.error !== undefined) {
    throw new Error(ts.flattenDiagnosticMessageText(parsed.error.messageText, "\n"));
  }
  return parsed.config;
}

function specifiers(source: string): string[] {
  const found: string[] = [];
  // Type-only imports are erased before esbuild resolves anything.
  const code = source.replace(/\b(?:import|export)\s+type\s[^;]*?from\s*["'][^"']+["']/gs, "");
  const pattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\bexport\s+\*\s+from\s*)["']([^"']+)["']/g;
  for (const match of code.matchAll(pattern)) {
    found.push(match[1] as string);
  }
  return found;
}

function resolveRelative(from: string, specifier: string): string | undefined {
  const base = resolve(dirname(from), specifier);
  const stem = base.replace(/\.(?:js|jsx)$/, "");
  for (const candidate of [base, `${stem}.ts`, `${stem}.tsx`, join(base, "index.ts")]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return undefined;
}

function next(file: string, specifier: string, alias: Record<string, string>): { file?: string | undefined; missing?: string | undefined } {
  if (specifier.startsWith(".")) {
    return { file: resolveRelative(file, specifier) };
  }
  if (!specifier.startsWith("@sylo/") || specifier.endsWith(".wasm")) {
    return {};
  }
  const target = alias[specifier];
  return target === undefined ? { missing: specifier } : { file: resolve(EDGE, target) };
}

function unaliased(entry: string, alias: Record<string, string>): string[] {
  const seen = new Set<string>();
  const missing = new Map<string, string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file) || !/\.tsx?$/.test(file)) {
      continue;
    }
    seen.add(file);
    for (const specifier of specifiers(readFileSync(file, "utf8"))) {
      const step = next(file, specifier, alias);
      if (step.file !== undefined) {
        queue.push(step.file);
      }
      if (step.missing !== undefined) {
        missing.set(step.missing, file.slice(EDGE.length));
      }
    }
  }
  return [...missing].map(([specifier, file]) => `${specifier} (first seen in ${file})`);
}

describe("the edge Worker's @sylo imports and its wrangler aliases", () => {
  const { main, alias } = config();

  it("maps every alias to a file that exists", () => {
    for (const [name, target] of Object.entries(alias)) {
      expect(existsSync(resolve(EDGE, target)), `${name} -> ${target}`).toBe(true);
    }
  });

  it("has an alias for every @sylo/* import the Worker reaches", () => {
    expect(unaliased(resolve(EDGE, main), alias)).toEqual([]);
  });
});
