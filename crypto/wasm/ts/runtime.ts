// The part of the WebAssembly JavaScript API this package uses, typed here: the repository's TypeScript lib is ES2025 alone, which has none,
// and the packages that use this one take theirs from Node's types, the Workers', or neither.

/** A compiled module: `WebAssembly.Module` in every runtime, opaque here. */
export type CompiledModule = object;

/** An instance's memory. */
export interface Memory {
  readonly buffer: ArrayBuffer;
}

/** A module's import or export, as `WebAssembly.Module.imports` and `exports` describe it. */
export interface Descriptor {
  readonly name: string;
  readonly kind: string;
  readonly module?: string;
}

// biome-ignore-start lint/style/useNamingConvention: these are the WebAssembly API's own names.
interface WebAssemblyApi {
  readonly Instance: new (module: CompiledModule, imports: Readonly<Record<string, Readonly<Record<string, unknown>>>>) => { readonly exports: object };
  readonly Memory: abstract new (...args: never[]) => Memory;
  readonly RuntimeError: abstract new (...args: never[]) => Error;
  readonly Module: {
    exports(module: CompiledModule): readonly Descriptor[];
    imports(module: CompiledModule): readonly Descriptor[];
  };
  compile(bytes: Uint8Array): Promise<CompiledModule>;
}
// biome-ignore-end lint/style/useNamingConvention: these are the WebAssembly API's own names.

/** The runtime's WebAssembly API. */
// biome-ignore lint/style/useNamingConvention: the global's own name.
export const wasm = (globalThis as unknown as { readonly WebAssembly: WebAssemblyApi }).WebAssembly;
