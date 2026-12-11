// Reads source files for the guard tests (the app's tests have no Node types: the one call this makes, typed here).
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as {
  readFileSync(path: URL, encoding: "utf8"): string;
  readdirSync(path: URL): string[];
};

/** The text of the file at `path`, relative to the file that asks (pass `import.meta.url`). */
export function readSource(path: string, from: string): string {
  return fs.readFileSync(new URL(path, from), "utf8");
}

/** The names in the folder at `path`, relative to the file that asks. */
export function listSources(path: string, from: string): string[] {
  return fs.readdirSync(new URL(path, from));
}
