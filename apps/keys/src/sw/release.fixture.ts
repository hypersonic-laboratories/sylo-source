// Test doubles for the service worker's tests: Cache Storage in memory, and a server whose files a test changes and signs releases of.

import { type Deployment, manifestBytes, sha256Hex, signedMessage } from "../release/manifest.ts";
import type { SigningKey } from "../release/sign.ts";

export const subtle = globalThis.crypto.subtle;
export const LOCAL: Deployment = { environment: "local", keyPage: "http://localhost:8790", app: "http://localhost:8091" };
export const HEADERS = { "Content-Security-Policy": "default-src 'none'", "X-Content-Type-Options": "nosniff" };
export const text = (value: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(value);

/** Cache Storage in memory, as the service worker has it. `entries(name)` is what a script on the origin could write into it. */
export function memoryCaches(): CacheStorage & { entries(name: string): Map<string, Uint8Array<ArrayBuffer>> } {
  const stores = new Map<string, Map<string, Uint8Array<ArrayBuffer>>>();
  const entries = (name: string): Map<string, Uint8Array<ArrayBuffer>> => {
    const found = stores.get(name) ?? new Map<string, Uint8Array<ArrayBuffer>>();
    stores.set(name, found);
    return found;
  };
  const cache = (name: string): Cache =>
    ({
      match: async (path: string) => {
        const bytes = entries(name).get(path);
        return bytes === undefined ? undefined : new Response(bytes.slice());
      },
      put: async (path: string, response: Response) => {
        entries(name).set(path, new Uint8Array(await response.arrayBuffer()));
      },
    }) as unknown as Cache;
  return {
    keys: async () => [...stores.keys()],
    open: async (name: string) => {
      entries(name);
      return cache(name);
    },
    delete: async (name: string) => stores.delete(name),
    entries,
  } as unknown as CacheStorage & { entries(name: string): Map<string, Uint8Array<ArrayBuffer>> };
}

/** A server; each release has its own script and module names, as real builds do. */
export function server() {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  const requests: string[] = [];
  const release = async (seq: number, tag: string, key: SigningKey): Promise<{ readonly script: string; readonly core: string }> => {
    const hex16 = (await sha256Hex(subtle, text(tag))).slice(0, 16);
    const script = `/page.${hex16}.js`;
    const core = `/core.${hex16}.wasm`;
    files.set("/", text(`page ${tag}`));
    files.set(script, text(`script ${tag}`));
    files.set(core, text(`core ${tag}`));
    files.set("/sw.js", text("sw"));
    const list: { path: string; sha256: string }[] = [];
    for (const path of ["/", script, core, "/sw.js"]) {
      list.push({ path, sha256: await sha256Hex(subtle, files.get(path) as Uint8Array<ArrayBuffer>) });
    }
    const bytes = manifestBytes({ v: 1, ...LOCAL, seq, files: list });
    files.set("/manifest.json", new Uint8Array(bytes));
    files.set("/manifest.sig", text(JSON.stringify({ generation: key.generation, signature: key.signature(signedMessage(bytes)) })));
    return { script, core };
  };
  const fetch = async (path: string): Promise<Response> => {
    requests.push(path);
    const bytes = files.get(path);
    return bytes === undefined ? new Response("Not found", { status: 404 }) : new Response(bytes.slice());
  };
  return { files, requests, release, fetch };
}
