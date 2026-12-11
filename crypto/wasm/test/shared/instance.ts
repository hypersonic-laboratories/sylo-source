// What the tests reach that the package never shows: an instance's memory and the module's own exports, each call's tape as it reached the
// instance, and the randomness an instance is made with.

import { type CompiledModule, type InstanceOptions, SyloCrypto } from "../../ts/index.ts";
import { readTape, type TapeMap } from "../../ts/tape.ts";

type InstanceConstructor = new (module: CompiledModule, imports: object) => { readonly exports: object };

/** The module's exports, as it gives them. */
export interface RawExports {
  readonly memory: { readonly buffer: ArrayBuffer };
  input(length: number): number;
  call(): number;
  output(): number;
  outputLength(): number;
}

/** An instance, with what the package never shows of it. */
export interface Watched {
  readonly crypto: SyloCrypto;
  /** The module's own exports, bypassing the package. */
  readonly raw: RawExports;
  /** The instance's whole memory. */
  memory(): Uint8Array;
  /** Each call's operation and arguments, read back from the instance's input buffer as the call began. */
  readonly calls: [string, TapeMap][];
  /** How many times the module's `input` export ran: once for every call that reached the module. */
  inputs(): number;
}

/** Makes an instance as `SyloCrypto.instantiate` does, catching the WebAssembly.Instance it makes. */
export function watched(module: CompiledModule, options: InstanceOptions): Watched {
  // biome-ignore lint/style/useNamingConvention: the WebAssembly API's own names.
  const api = (globalThis as unknown as { WebAssembly: { Instance: InstanceConstructor } }).WebAssembly;
  const original = api.Instance;
  const calls: [string, TapeMap][] = [];
  let inputs = 0;
  let raw: RawExports | undefined;
  api.Instance = new Proxy(original, {
    construct(target, args: [CompiledModule, object]) {
      const exports = new target(...args).exports as RawExports;
      raw = exports;
      let pending = { pointer: 0, length: 0 };
      const input = (length: number): number => {
        inputs += 1;
        const pointer = exports.input(length);
        pending = { pointer: pointer >>> 0, length };
        return pointer;
      };
      const call = (): number => {
        const [operation, members] = readTape(new Uint8Array(exports.memory.buffer, pending.pointer, pending.length).slice()) as [string, TapeMap];
        calls.push([operation, members]);
        return exports.call();
      };
      return { exports: { ...exports, input, call } };
    },
  });
  let crypto: SyloCrypto;
  try {
    crypto = SyloCrypto.instantiate(module, options);
  } finally {
    api.Instance = original;
  }
  if (raw === undefined) {
    throw new Error("instantiate made no WebAssembly.Instance");
  }
  const memory = raw.memory;
  return { crypto, raw, memory: () => new Uint8Array(memory.buffer), calls, inputs: () => inputs };
}

type Source = { getRandomValues: (array: Uint8Array) => Uint8Array };

const platform = globalThis.crypto as unknown as Source;
const real = platform.getRandomValues;

/** The platform's own `crypto.getRandomValues`. */
export function realRandom(array: Uint8Array): Uint8Array {
  return real.call(platform, array);
}

/** Runs `make` with `crypto.getRandomValues` replaced by `replacement`: an instance made inside keeps it as its source for good. */
export function withRandomness<T>(replacement: (array: Uint8Array) => Uint8Array, make: () => T): T {
  platform.getRandomValues = replacement;
  try {
    return make();
  } finally {
    platform.getRandomValues = real;
  }
}

/** Runs `make` with the first draw of randomness all zeros: an instance made inside starts its handles at 1, as one made before random offsets
 * did, so two made so number their objects alike. */
export function withFixedOffset<T>(make: () => T): T {
  let first = true;
  return withRandomness((array) => {
    if (first) {
      first = false;
      return array.fill(0);
    }
    return realRandom(array);
  }, make);
}

/** Whether every byte is zero. */
export function zeroed(memory: Uint8Array): boolean {
  return memory.every((byte) => byte === 0);
}

/** Whether `needle` appears in `haystack`. */
export function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
  const first = needle[0];
  for (let at = haystack.indexOf(first ?? 0); at !== -1 && at + needle.length <= haystack.length; at = haystack.indexOf(first ?? 0, at + 1)) {
    let same = true;
    for (let offset = 1; offset < needle.length && same; offset++) {
      same = haystack[at + offset] === needle[offset];
    }
    if (same) {
      return true;
    }
  }
  return false;
}
