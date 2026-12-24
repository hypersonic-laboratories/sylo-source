import { describe, expect, it } from "vitest";
import { isLostLogLine } from "./lost-log-line.ts";

const closing = (call: string, name = "EnvironmentTeardownError") => ({ name, message: `[vitest-worker]: Closing rpc while "${call}" was pending` });

describe("a log line lost as a test file's worker closes", () => {
  it("is the only unhandled error the run lets pass", () => {
    expect(isLostLogLine(closing("onUserConsoleLog"))).toBe(true);
    expect(isLostLogLine(closing("onTaskUpdate"))).toBe(false);
    expect(isLostLogLine(closing("fetch"))).toBe(false);
    expect(isLostLogLine(closing("onUserConsoleLog", "Error"))).toBe(false);
    expect(isLostLogLine(new Error('a test said: [vitest-worker]: Closing rpc while "onUserConsoleLog" was pending'))).toBe(false);
    for (const thrown of [undefined, null, "Closing rpc", 1, {}]) {
      expect(isLostLogLine(thrown)).toBe(false);
    }
  });

  it("is what the repository's own config asks, and every other error still fails the run", async () => {
    // By its address: the config is outside this project's folder, which the typecheck holds an import to.
    const config = (await import(new URL("../../../vitest.config.ts", import.meta.url).href)) as {
      readonly default: { readonly test: { readonly onUnhandledError: (error: unknown) => boolean } };
    };
    const { onUnhandledError } = config.default.test;
    expect(onUnhandledError(closing("onUserConsoleLog"))).toBe(false);
    expect(onUnhandledError(closing("onTaskUpdate"))).toBe(true);
    expect(onUnhandledError(new Error("a promise nobody caught"))).toBe(true);
  });
});
