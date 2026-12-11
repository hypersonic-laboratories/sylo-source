// Bundles for the tests of the submission checks: the bundle standard's own templates, changed a little at a time.

import { TEMPLATES } from "@sylo/bundle/templates";

const encoder = new TextEncoder();

/** The gate classes of the few commands the tests use; any other command is unknown to this catalogue, as one the real catalogue lacks would be. */
const GATES: Readonly<Record<string, string>> = { "note add": "write", "note list": "read", "app delete-everything": "consequential" };
export const gateOf = (command: string): string | undefined => GATES[command];

export type Files = Record<string, Uint8Array>;
/** A manifest as the tests change it: loose on purpose, so a test can break a field the schema would not let it write. */
// biome-ignore lint/suspicious/noExplicitAny: a draft manifest the test shapes freely; the checker is what reads it strictly.
export type Draft = Record<string, any>;

/** The template of a kind as bytes, its manifest changed by `change`, and `extra` files added (text). */
export function bundle(kind: "app" | "skill" | "soul", change: (manifest: Draft) => void = () => undefined, extra: Record<string, string> = {}): Files {
  const files: Files = {};
  for (const [path, text] of Object.entries(TEMPLATES[kind])) {
    files[path] = encoder.encode(text);
  }
  const manifest = JSON.parse(TEMPLATES[kind]["sylo.json"] as string) as Draft;
  change(manifest);
  files["sylo.json"] = encoder.encode(JSON.stringify(manifest));
  for (const [path, text] of Object.entries(extra)) {
    files[path] = encoder.encode(text);
  }
  return files;
}

/** An app that asks for the network (`https://example.com`) and has a server file with `code`. */
export function appWithServer(code: string, change: (manifest: Draft) => void = () => undefined): Files {
  return bundle(
    "app",
    (manifest) => {
      manifest.app.capabilities = [{ api: "net", why: "to read a page", origins: ["https://example.com"] }];
      manifest.app.server = { entry: "server/index.js", functions: ["run"] };
      change(manifest);
    },
    { "server/index.js": code },
  );
}
