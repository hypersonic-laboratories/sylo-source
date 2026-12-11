// The bundler compiles an imported .wasm file into a module, and `?raw` imports a file's text; `cloudflare:workers` gives the tests' bindings.

declare module "*.wasm" {
  const module: object;
  // biome-ignore lint/style/noDefaultExport: a .wasm import's module is its default export, as the bundler gives it.
  export default module;
}

declare module "*?raw" {
  const text: string;
  // biome-ignore lint/style/noDefaultExport: a raw import's text is its default export, as the bundler gives it.
  export default text;
}

declare module "cloudflare:workers" {
  /** The tests' bindings: the Worker whose global scope makes an instance (vitest.config.ts). */
  export const env: { readonly GLOBAL_SCOPE: { fetch(input: string): Promise<Response> } };
}
