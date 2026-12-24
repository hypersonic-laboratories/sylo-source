/**
 * Whether an unhandled error is only a log line Vitest lost: a test file's worker closed while a `console` line was on its way to the reporter. Each such line
 * is an error of its own to Vitest, which fails the run with every test passed. Only `onUserConsoleLog`: any other call cut off by the close may be a test's result.
 */
export function isLostLogLine(error: unknown): boolean {
  const { name, message } = (error ?? {}) as { readonly name?: unknown; readonly message?: unknown };
  return name === "EnvironmentTeardownError" && message === '[vitest-worker]: Closing rpc while "onUserConsoleLog" was pending';
}
