// What the sandbox's code imports from the runtime it runs in: this package is typed for Node, as its other code is.
declare module "cloudflare:workers" {
  export class WorkerEntrypoint {}
}

declare module "@imagemagick/magick-wasm/magick.wasm" {
  const module: WebAssembly.Module;
  // biome-ignore lint/style/noDefaultExport: a WebAssembly module is imported by its default export.
  export default module;
}
