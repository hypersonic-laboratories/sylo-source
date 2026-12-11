// The extension loads the crypto core's module from its own package, never from a Node path: this stands in for the Node loader.
export function loadModule(): Promise<WebAssembly.Module> {
  return Promise.reject(new Error("the extension loads the core itself"));
}
