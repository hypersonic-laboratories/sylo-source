import { readFileSync } from "node:fs";

const EXACT_VERSION = /^\d+\.\d+\.\d+$/;

export interface NodePin {
  readonly nvmrc: string;
  readonly engines: string | undefined;
}

export function readNodePin(repoRoot: URL): NodePin {
  const nvmrc = readFileSync(new URL(".nvmrc", repoRoot), "utf8").trim();
  const manifest: unknown = JSON.parse(readFileSync(new URL("package.json", repoRoot), "utf8"));
  return { nvmrc, engines: enginesNode(manifest) };
}

function enginesNode(manifest: unknown): string | undefined {
  if (typeof manifest !== "object" || manifest === null || !("engines" in manifest)) {
    return undefined;
  }
  const { engines } = manifest;
  if (typeof engines !== "object" || engines === null || !("node" in engines)) {
    return undefined;
  }
  return typeof engines.node === "string" ? engines.node : undefined;
}

// `.nvmrc` names one exact version, which fnm and CI install; `engines.node` accepts that version up to the next major.
export function nodePinProblems(pin: NodePin): string[] {
  if (!EXACT_VERSION.test(pin.nvmrc)) {
    return [`.nvmrc should hold an exact version like 26.10.0, not "${pin.nvmrc}"`];
  }
  const expected = `>=${pin.nvmrc} <${Number.parseInt(pin.nvmrc, 10) + 1}`;
  if (pin.engines === expected) {
    return [];
  }
  return [`engines.node should be "${expected}" to match .nvmrc, not "${pin.engines ?? "(missing)"}"`];
}
