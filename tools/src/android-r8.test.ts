// The release build is shrunk by R8: the plugin sets the two gradle properties Expo's template reads, and adds the keep rules once to the template's proguard file.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/", import.meta.url));
const plugin = createRequire(`${APP}x.js`)(`${APP}plugins/with-sylo-android-r8.js`) as {
  apply: (properties: Property[]) => Property[];
  withRules: (existing: string, rules: string) => string;
  KEEP_XML: string;
};
const source = readFileSync(`${APP}plugins/with-sylo-android-r8.js`, "utf8");

interface Property {
  type: string;
  key?: string;
  value?: string;
}

const value = (properties: Property[], key: string) => properties.find((property) => property.key === key)?.value;

describe("the plugin that shrinks the release build", () => {
  it("is registered in app.config.ts", () => {
    expect(readFileSync(`${APP}app.config.ts`, "utf8")).toContain("./plugins/with-sylo-android-r8.js");
  });

  it("turns minify and resource shrink on over the template's values", () => {
    const out = plugin.apply([{ type: "property", key: "android.enableMinifyInReleaseBuilds", value: "false" }]);
    expect(value(out, "android.enableMinifyInReleaseBuilds")).toBe("true");
    expect(value(out, "android.enableShrinkResourcesInReleaseBuilds")).toBe("true");
    expect(out.filter((property) => property.key === "android.enableMinifyInReleaseBuilds")).toHaveLength(1);
  });

  it("appends the rules once", () => {
    const once = plugin.withRules("-keep class a.B\n", "-keep class c.D { *; }\n");
    expect(once).toContain("-keep class a.B");
    expect(once).toContain("-keep class c.D");
    expect(plugin.withRules(once, "-keep class c.D { *; }\n")).toBe(once);
  });

  it("replaces its rules block on a re-run, even a stale one without an end mark", () => {
    const first = plugin.withRules("-keep class a.B\n", "-keep class old.X\n");
    const second = plugin.withRules(first, "-keep class new.Y\n");
    expect(second).not.toContain("old.X");
    expect(second).toContain("new.Y");
    expect(plugin.withRules(second, "-keep class new.Y\n")).toBe(second);
    const stale = "-keep class a.B\n\n# --- sylo-proguard-rules.pro (with-sylo-android-r8.js) ---\n-keep class stale.Z\n";
    const fixed = plugin.withRules(stale, "-keep class new.Y\n");
    expect(fixed).not.toContain("stale.Z");
    expect(fixed).toContain("-keep class a.B");
    expect(fixed.match(/with-sylo-android-r8\.js/g)).toHaveLength(1);
  });

  it("gates on release builds only, through the two gradle properties", () => {
    expect(source).toContain("android.enableMinifyInReleaseBuilds");
    expect(source).toContain("android.enableShrinkResourcesInReleaseBuilds");
    expect(source).not.toMatch(/enableProguardInDebug|minifyEnabled|debuggable/);
  });

  it("emits res/raw/keep.xml keeping the drawables looked up by name", () => {
    expect(source).toMatch(/"res",\s*"raw"/);
    expect(source).toContain('"keep.xml"');
    expect(plugin.KEEP_XML).toContain("tools:keep=");
    expect(plugin.KEEP_XML).toContain("@drawable/sylo_avatar_*");
    expect(plugin.KEEP_XML).toContain("@drawable/ic_stat_sylo");
  });

  it("keeps names readable and the attributes traces and reflection need", () => {
    const rules = readFileSync(`${APP}plugins/sylo-proguard-rules.pro`, "utf8");
    expect(rules).toMatch(/^-dontobfuscate$/m);
    expect(rules).toMatch(/^-keepattributes .*Annotation.*Signature.*InnerClasses.*EnclosingMethod.*SourceFile.*LineNumberTable/m);
  });

  it("keeps the classes native code reaches by name", () => {
    const rules = readFileSync(`${APP}plugins/sylo-proguard-rules.pro`, "utf8");
    for (const keep of ["im.sylo.crypto.mobile.**", "org.webrtc.**", "com.shopify.reactnative.skia.**"]) {
      expect(rules).toContain(`-keep class ${keep}`);
    }
  });
});
