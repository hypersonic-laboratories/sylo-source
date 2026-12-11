// A chunk of the web build that could not be loaded: a deploy since the page opened took its file away (the server answers the page instead), the
// network is down, or the request never answered. React keeps a lazy screen's failure for the page's life, so drawing it again asks for nothing; only
// loading the page afresh does, and it loads the build that is live. Phones carry the whole app in one bundle and never reload (they have no document).

const marked = new WeakSet<object>();

/** `cause` as the error a chunk's failure throws, marked as one. */
export function chunkFailure(cause: unknown): Error {
  const error = cause instanceof Error ? cause : new Error(`Loading a chunk failed: ${String(cause)}`);
  marked.add(error);
  return error;
}

/** Whether `error` came from loading a chunk: one marked here, Expo's AsyncRequireError, the boot loader's "Loading chunk … failed", or a module the bundle doesn't hold. */
export function isChunkFailure(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  if (marked.has(error)) {
    return true;
  }
  const { name, message } = error as { name?: unknown; message?: unknown };
  return name === "AsyncRequireError" || (typeof message === "string" && /Loading chunk .* failed|Requiring unknown module/.test(message));
}

/** Start again after `error`: the page loads afresh where a chunk failed and the page can (the web); anything else draws the screen again. */
export function startAgain(error: unknown, retry: () => void): void {
  const page: { reload?: () => void } | undefined = Reflect.get(globalThis, "location");
  if (Reflect.get(globalThis, "document") !== undefined && isChunkFailure(error) && typeof page?.reload === "function") {
    page.reload();
    return;
  }
  retry();
}
