// The APK carries its native libraries compressed, which makes the Gradle process deflate about 170 MB of them while packaging. Expo's template gives that process
// 2 GB and `:app:packageRelease` then ran out of heap on some builds (a bare "failure occurred while executing IncrementalSplitterRunnable"). The plugin sets both
// the compressed packaging and the heap in gradle.properties, over whatever the template wrote.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const PLUGIN = "./plugins/with-apk-size.js";
const appJson = JSON.parse(readFileSync(`${APP}app.json`, "utf8")) as { expo: { plugins: unknown[] } };
const plugin = createRequire(`${APP}x.js`)(`${APP}${PLUGIN}`) as { apply: (properties: Property[]) => Property[] };

interface Property {
  type: string;
  key?: string;
  value?: string;
}

const value = (properties: Property[], key: string) => properties.find((property) => property.key === key)?.value;

describe("the plugin that sets the APK packaging", () => {
  it("is registered in app.json", () => {
    expect(appJson.expo.plugins).toContain(PLUGIN);
  });

  it("replaces the template's 2 GB heap and turns compressed packaging on", () => {
    const out = plugin.apply([
      { type: "property", key: "org.gradle.jvmargs", value: "-Xmx2g" },
      { type: "property", key: "expo.useLegacyPackaging", value: "false" },
    ]);
    expect(value(out, "org.gradle.jvmargs")).toBe("-Xmx6g -XX:MaxMetaspaceSize=1g");
    expect(value(out, "expo.useLegacyPackaging")).toBe("true");
    expect(out.filter((property) => property.key === "org.gradle.jvmargs")).toHaveLength(1);
  });

  it("adds both when the template wrote neither, leaving other lines alone", () => {
    const out = plugin.apply([
      { type: "comment", value: "x" },
      { type: "property", key: "android.useAndroidX", value: "true" },
    ]);
    expect(value(out, "org.gradle.jvmargs")).toBe("-Xmx6g -XX:MaxMetaspaceSize=1g");
    expect(value(out, "expo.useLegacyPackaging")).toBe("true");
    expect(value(out, "android.useAndroidX")).toBe("true");
    expect(out[0]).toEqual({ type: "comment", value: "x" });
  });
});
