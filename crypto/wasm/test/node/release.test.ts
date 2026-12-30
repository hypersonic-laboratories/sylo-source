// What the release modules leave out, read from their bytes: the vector dispatcher, and with it the card store's two test-only operations,
// which hand back a request holding the card and take the card's number (the crypto objects spec, rule 161). The test build has all three.
// And what the two release modules differ by: the key page's module has the calls a key page makes with a web device's talk handle and its store
// of chats, and the Workers' module has none of them, and nothing else is in one and not the other.

import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { type CompiledModule, wasm } from "../../ts/runtime.ts";
import { readTape, type TapeMap, withTape } from "../../ts/tape.ts";
import { WEB_CHATS, WEB_TALK } from "../shared/boundary.ts";
import { type Watched, watched } from "../shared/instance.ts";

const encoder = new TextEncoder();
const module = (name: string): Uint8Array => readFileSync(new URL(`../../dist/wasm/${name}`, import.meta.url));
const compiled = (name: string): Promise<CompiledModule> => wasm.compile(module(name));

function holds(bytes: Uint8Array, text: string): boolean {
  return Buffer.from(bytes).includes(encoder.encode(text));
}

test("neither release module holds a test-only operation, while the test build holds each", () => {
  const vectors = module("sylo_crypto_vectors.wasm");
  for (const release of [module("sylo_crypto.wasm"), module("sylo_crypto_key_page.wasm")]) {
    for (const name of ["vectors.run", "card_request", "card_answer"]) {
      expect(holds(release, name), name).toBe(false);
      expect(holds(vectors, name), name).toBe(true);
    }
  }
});

test("the Workers' release module holds no name of a key page's chats' calls, while the key page's module and the test build hold each", () => {
  const workers = module("sylo_crypto.wasm");
  const keyPage = module("sylo_crypto_key_page.wasm");
  const vectors = module("sylo_crypto_vectors.wasm");
  for (const name of [...WEB_TALK, ...WEB_CHATS]) {
    // The dispatcher matches a store of chats' calls by their whole names, and a key page's talk calls by the names WEB_TALK lists (ops.rs).
    expect(holds(workers, name), name).toBe(false);
    expect(holds(keyPage, name), name).toBe(true);
    expect(holds(vectors, name), name).toBe(true);
  }
});

/** Every operation name a source of the module writes as a literal (`family.action`), as the match arms that serve them do (ops.rs's tests
 * read them the same way). */
function operationNames(): Set<string> {
  const sources = new URL("../../src/", import.meta.url);
  const files = ["ops.rs", ...readdirSync(new URL("ops/", sources)).map((file) => `ops/${file}`)];
  const names = new Set<string>();
  for (const file of files) {
    const parts = readFileSync(new URL(file, sources), "utf8").split('"');
    for (let at = 1; at < parts.length; at += 2) {
      if (/^[a-z_]+\.[a-z_]+$/.test(parts[at] ?? "")) {
        names.add(parts[at] ?? "");
      }
    }
  }
  return names;
}

/** Whether the instance has no operation `name`: what the dispatcher answers a name it doesn't serve, whatever the arguments. */
function lacks(w: Watched, name: string): boolean {
  const { status, value } = withTape([name, {} as TapeMap], 1 << 20, (tape) => {
    const pointer = w.raw.input(tape.length) >>> 0;
    new Uint8Array(w.raw.memory.buffer, pointer, tape.length).set(tape);
    const answered = w.raw.call();
    return { status: answered, value: readTape(new Uint8Array(w.raw.memory.buffer, w.raw.output() >>> 0, w.raw.outputLength() >>> 0).slice()) };
  });
  return status === 2 && value === `no operation \`${name}\``;
}

test("the two release modules differ by exactly the key page's chats' calls: every other operation is in both or in neither", async () => {
  const names = operationNames();
  expect(names.size, "the sources were read").toBeGreaterThan(250);
  const workers = watched(await compiled("sylo_crypto.wasm"), { environment: "staging" });
  const keyPage = watched(await compiled("sylo_crypto_key_page.wasm"), { environment: "staging" });
  const onlyKeyPage: string[] = [];
  const onlyWorkers: string[] = [];
  for (const name of [...names].sort()) {
    const [inWorkers, inKeyPage] = [!lacks(workers, name), !lacks(keyPage, name)];
    if (inKeyPage && !inWorkers) {
      onlyKeyPage.push(name);
    } else if (inWorkers && !inKeyPage) {
      onlyWorkers.push(name);
    }
  }
  expect(onlyKeyPage).toEqual([...WEB_TALK, ...WEB_CHATS].sort());
  expect(onlyWorkers).toEqual([]);
});
