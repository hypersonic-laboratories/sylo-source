// For tests only: the crypto core as a phone's native binary has it, with the calls only a full device makes (a line statement, a card, a rotation, the
// talk keys), from the core's test build. The package refuses that build for production and for anyone who doesn't say it takes test inputs, and
// it isn't among the package's exports: it is read by path, as its vector tests read it.
import { type CompiledModule, type Environment, SyloCrypto } from "@sylo/crypto";

interface Node {
  readonly env: Readonly<Record<string, string | undefined>>;
  getBuiltinModule(id: string): unknown;
}

// the app's sources are checked without Node's types: its built-ins are taken as the tests of this folder take them
const node = Reflect.get(globalThis, "process") as unknown as Node;
const { existsSync } = node.getBuiltinModule("node:fs") as { existsSync(path: URL): boolean };
const { readFile } = node.getBuiltinModule("node:fs/promises") as { readFile(path: URL): Promise<Uint8Array> };

const FILE = new URL("dist/wasm/sylo_crypto_vectors.wasm", import.meta.resolve("@sylo/crypto/package.json"));

/** Whether these tests skip: the check before a push builds only the release module (tools/src/prepush-tests.ts), and the gate then runs them. */
export const noPhoneCore: boolean = node.env.PREPUSH_TESTS === "1" && !existsSync(FILE);

let compiled: Promise<CompiledModule> | undefined;

/** A new instance of the core as a phone has it. */
export async function phoneCore(environment: Environment = "staging"): Promise<SyloCrypto> {
  const wasm = Reflect.get(globalThis, "WebAssembly") as { compile(bytes: Uint8Array): Promise<CompiledModule> };
  compiled ??= readFile(FILE).then((bytes) => wasm.compile(bytes));
  return SyloCrypto.instantiate(await compiled, { environment, allowTestInputs: true });
}
