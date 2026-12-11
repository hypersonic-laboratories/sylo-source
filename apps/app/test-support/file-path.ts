// A file URL's path as a file path, for tests that read a file beside them. `.pathname` alone keeps a space as `%20` and so misses a checkout under a
// folder with a space; the app's tests have no Node types, so `fileURLToPath` is not here. On Windows a file URL's path is /B:/..., read without that slash.
export function filePathOf(url: URL): string {
  return decodeURIComponent(url.pathname).replace(/^\/(?=[A-Za-z]:\/)/, "");
}
