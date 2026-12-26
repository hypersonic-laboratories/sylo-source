// Every crypto instance the edge and the backend make knows which server it serves (crypto objects spec, rule 367): on a standalone server its own key's id,
// so an account made for another server, or for none, is refused there. This lists each place either half makes one, so a new place fails here until
// someone decides what its instance is made with; a place that takes its options from the helper must name it in the call itself.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MAKES = /SyloCrypto\.(?:instantiate|fromNative)\(/g;

type Why =
  /** Each call names the helper that adds the server where the place has one: the edge's `instanceOptions`, the backend's `coreOptions`. */
  | { readonly helper: RegExp }
  /** The options come from its caller, which builds them with the helper (the reason says where). */
  | { readonly passes: string }
  /** No server is the right answer here, by design (the reason says why). */
  | { readonly none: string };

/** Each source file that makes a crypto instance, how many it makes, and why each is made as it is. */
const PLACES: Readonly<Record<string, { readonly count: number; readonly why: Why }>> = {
  "apps/edge/src/sylo.ts": { count: 1, why: { helper: /instanceOptions\(/ } },
  "apps/edge/src/phone/call-object.ts": { count: 1, why: { helper: /instanceOptions\(/ } },
  "apps/edge/src/chat/chat-object.ts": { count: 1, why: { helper: /instanceOptions\(/ } },
  "apps/edge/src/sylo-keys.ts": { count: 1, why: { passes: "an account's keys: `sealedFor` (sylo.ts) gives them `instanceOptions`" } },
  "apps/edge/src/service-key.ts": { count: 1, why: { passes: "the service signer: its init carries the server `instanceOptions` gave its caller" } },
  "apps/edge/src/place.ts": { count: 1, why: { passes: "the place token's signer: `placeInstance` builds its options with `instanceOptions`" } },
  "apps/edge/src/services/standalone.ts": {
    count: 2,
    why: { passes: "the proof's own instance and the health check's, each made for the server's key id from the same configuration" },
  },
  "apps/edge/src/at-home/backend.ts": { count: 1, why: { none: "a home's own records: a home serves an account of Sylo's cloud, which names no server" } },
  "apps/edge/src/test-backend.ts": { count: 3, why: { none: "the edge tests' devices and backend" } },
  "apps/edge/src/files/test-files-world.ts": { count: 1, why: { none: "the files tests' world" } },
  "apps/edge/src/music/locked-world.ts": { count: 1, why: { none: "the Locked songs tests' world" } },
  "apps/edge/src/box/test-signin-code.ts": { count: 1, why: { none: "the box tests' sign-in codes" } },
  "apps/edge/src/test-peers.ts": { count: 1, why: { none: "the route tests' phone, the test build's vector dispatcher" } },
  "apps/edge/src/test-two-people.ts": { count: 1, why: { none: "the trace key of the tests of two people" } },
  "apps/edge/src/test-server.ts": { count: 1, why: { none: "the tests' server key, made as an image makes one" } },
  "apps/api/src/core-wasm.ts": { count: 1, why: { helper: /coreOptions\(/ } },
  "apps/api/src/service-key.ts": { count: 1, why: { none: "a key tool: it makes the edge's service key and checks no chain" } },
  "apps/api/src/server-key.ts": { count: 1, why: { none: "a key tool: it makes or reads a server's identity key and checks no chain" } },
  "apps/api/src/test/core.ts": { count: 1, why: { none: "the backend tests' instances" } },
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", "dist"].includes(entry.name)) {
      return [];
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sources(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

/** Each file that makes an instance, with the text of each call from its name to the end of its first line of arguments. */
function made(): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const path of [join(ROOT, "apps/edge/src"), join(ROOT, "apps/api/src")].flatMap(sources)) {
    const text = readFileSync(path, "utf8");
    const calls = [...text.matchAll(MAKES)].map((match) => text.slice(match.index, text.indexOf(");", match.index) + 2));
    if (calls.length > 0) {
      found[relative(ROOT, path).split(sep).join("/")] = calls;
    }
  }
  return found;
}

describe("the crypto instances the edge and the backend make", () => {
  const found = made();

  it("are made only in the places listed, each as many times as listed", () => {
    expect(
      Object.fromEntries(Object.entries(found).map(([file, calls]) => [file, calls.length])),
      "A place makes a crypto instance this list doesn't know of: decide what it is made with (its server on a standalone server) and list it.",
    ).toEqual(Object.fromEntries(Object.entries(PLACES).map(([file, place]) => [file, place.count])));
  });

  it("name the helper that adds the server in the call itself, wherever the list says they take it", () => {
    for (const [file, place] of Object.entries(PLACES)) {
      if ("helper" in place.why) {
        for (const call of found[file] ?? []) {
          expect(call, file).toMatch(place.why.helper);
        }
      }
    }
  });

  it("notice a call that builds its options another way", () => {
    expect('SyloCrypto.instantiate(cryptoModule, { environment: "local" });').not.toMatch(/instanceOptions\(/);
    expect("SyloCrypto.instantiate(cryptoModule, instanceOptions(environment, this.#services));").toMatch(/instanceOptions\(/);
  });
});
