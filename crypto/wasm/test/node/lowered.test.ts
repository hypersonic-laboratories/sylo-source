// The package as a bundler that lowers private names to own properties makes it: Expo's web preset (Babel's private fields in loose mode)
// turns `#busy` into an own writable `__private_N_busy`. Here every private name becomes an own field the same way, and the copy must work.

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterAll, expect, test } from "vitest";
import { loadModule } from "../../ts/node.ts";

const T0 = 1_790_000_000_000;
const dir = mkdtempSync(join(tmpdir(), "sylo-crypto-lowered-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Writes the package's file `name` as JavaScript, each private name an ordinary field or method, and its imports of its siblings as `.js`. */
function lower(name: string): void {
  const source = readFileSync(new URL(`../../ts/${name}.ts`, import.meta.url), "utf8")
    .replace(/#([A-Za-z_]\w*)/g, "__private_$1")
    .replace(/from "\.\/(\w+)\.ts"/g, 'from "./$1.js"');
  const compilerOptions = { target: ts.ScriptTarget.ES2024, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true };
  writeFileSync(join(dir, `${name}.js`), ts.transpileModule(source, { compilerOptions }).outputText);
}

test("with its private names lowered to own properties, every call still works, and no member can be added", async () => {
  for (const name of ["index", "runtime", "tape"]) {
    lower(name);
  }
  const { SyloCrypto, SyloCryptoError } = (await import(pathToFileURL(join(dir, "index.js")).href)) as typeof import("../../ts/index.ts");
  const crypto = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
  // The lowering took: the state a call writes is an own property, writable, which a frozen instance would refuse on the first call.
  expect(Object.getOwnPropertyDescriptor(crypto, "__private_busy")).toMatchObject({ writable: true });

  const device = crypto.createDevDevice();
  const genesis = device.genesis({ at: T0, epochs: [{ scope: "core", epoch: 1, from: T0 }] });
  if (!genesis.ok) {
    throw new Error(`refused: ${genesis.code}`);
  }
  const opened = crypto.openChain({ heads: [genesis.head], pinned: null });
  if (!opened.ok) {
    throw new Error(`refused: ${opened.code}`);
  }
  expect(opened.chain.last().seq).toBe(0);
  expect(opened.chain.bytes()).toBeGreaterThan(0);
  const activation = crypto.createActivation();
  expect(crypto.decodeObject("activation-key", activation.keyObject)).toMatchObject({ ok: true, id: activation.id });
  const key = crypto.importServiceKey(new Uint8Array(32).fill(3));
  expect(key.publicKey()).toHaveLength(32);

  for (const held of [crypto, device, opened.chain, activation, key]) {
    expect(Object.isSealed(held)).toBe(true);
    expect(() => Object.defineProperty(held, "added", { value: 1 })).toThrow(TypeError);
  }
  key.drop();
  expect(() => key.publicKey()).toThrow(new SyloCryptoError("this handle was dropped"));
  crypto.dropAll();
});
