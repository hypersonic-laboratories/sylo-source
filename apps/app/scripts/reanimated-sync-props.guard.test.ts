import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// A touch must not pay for views that have gone. On React Native 0.86 Reanimated replays its whole props registry through NativeProxy.synchronouslyUpdateUIProps on every event
// (a touch, a scroll end), and a view that is no longer mounted is still in it. Reanimated 4.5.1 called MountingManager.updatePropsSynchronously for it anyway, which threw, and
// wrote the stack trace to the log on the main thread: about 90 ms a touch that stops a fling in Chat on the Xiaomi, 2320 traces in six swipes (perf-audit, xiaomi/exp4).
// patches/react-native-reanimated@4.5.1.patch skips a view MountingManager no longer has and logs a failure in one line (upstream #10435). This reads the installed copy.

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const require = createRequire(import.meta.url);
const pkgPath = require.resolve("react-native-reanimated/package.json");
const version = (JSON.parse(readFileSync(pkgPath, "utf8")) as { version: string }).version;
const nativeProxy = readFileSync(join(dirname(pkgPath), "android/src/main/java/com/swmansion/reanimated/NativeProxy.kt"), "utf8");

/** The body of synchronouslyUpdateUIProps, from its signature to the next function. */
export function syncUpdateBody(source: string): string {
  // biome-ignore lint/security/noSecrets: a Kotlin function name, not a secret.
  const start = source.indexOf("fun synchronouslyUpdateUIProps(");
  if (start < 0) {
    return "";
  }
  const next = source.indexOf("\n    fun ", start + 1);
  return source.slice(start, next < 0 ? undefined : next);
}

/** What is wrong with a synchronouslyUpdateUIProps: a write that does not first ask whether the view exists, or a log that prints a stack trace. */
export function syncUpdateFaults(body: string): string[] {
  const faults: string[] = [];
  const ask = body.indexOf("getViewExistsMethod?.invoke(mountingManager, viewTag) == false");
  const write = body.indexOf("updatePropsSynchronouslyMethod.invoke(mountingManager, viewTag, props)");
  if (write < 0) {
    faults.push("no write");
  }
  if (ask < 0 || ask > write) {
    faults.push("writes a view without asking whether it exists");
  }
  if (/Log\.\w\([^\n]*,\s*e\)/.test(body)) {
    faults.push("logs a stack trace");
  }
  return faults;
}

describe("Reanimated skips the views that have gone", () => {
  it("is the Reanimated the patch was written for", () => {
    // a new Reanimated: check whether it has upstream #10435 (4.7 has) and drop the patch, or carry it over
    expect(version).toBe("4.5.1");
    expect(readFileSync(join(ROOT, "pnpm-workspace.yaml"), "utf8")).toContain("react-native-reanimated@4.5.1: patches/react-native-reanimated@4.5.1.patch");
  });

  it("asks MountingManager whether the view exists before it writes, and logs no stack trace", () => {
    expect(nativeProxy).toMatch(/getMethod\("getViewExists", Int::class\.javaPrimitiveType\)/);
    expect(syncUpdateFaults(syncUpdateBody(nativeProxy))).toEqual([]);
  });

  it("names Reanimated 4.5.1's own body", () => {
    const stock = `fun synchronouslyUpdateUIProps(
        intBuffer: IntArray,
    ) {
        SynchronousPropsBufferParser.parse(intBuffer, doubleBuffer) { viewTag, props ->
                try {
                    updatePropsSynchronouslyMethod.invoke(mountingManager, viewTag, props)
                } catch (e: Exception) {
                    Log.w("Reanimated", "synchronouslyUpdateUIProps failed for tag $viewTag", e)
                }
    }`;
    expect(syncUpdateFaults(syncUpdateBody(stock))).toEqual(["writes a view without asking whether it exists", "logs a stack trace"]);
    expect(syncUpdateFaults("")).toContain("no write");
  });
});
