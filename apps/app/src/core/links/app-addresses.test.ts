// An app address `openApp` may open must also be declared where the system checks for it, or the phone says the app is not there and the
// web page opens instead: Android's queries (modules/sylo-apps/app.plugin.js) and iOS's query schemes (app.json).
import ts from "typescript";
import { describe, expect, it } from "vitest";

import appJson from "../../../app.json";
import { filePathOf } from "../../../test-support/file-path.ts";
import { APP_ADDRESSES } from "./app-addresses.ts";

const PLUGIN = filePathOf(new URL("../../../modules/sylo-apps/app.plugin.js", import.meta.url));
// biome-ignore lint/suspicious/noUnnecessaryConditions: exec gives null when the plugin no longer declares the list, which the test must see as none
const pluginList: string = /const APP_SCHEMES = (\[[^\]]*\]);/u.exec(ts.sys.readFile(PLUGIN) ?? "")?.[1] ?? "[]";
const pluginSchemes = JSON.parse(pluginList) as string[];
const iosEntry = Object.entries(appJson.expo.ios.infoPlist).find(([key]) => key.endsWith("QueriesSchemes"));
const iosSchemes: readonly string[] = iosEntry === undefined ? [] : (iosEntry[1] as string[]);
const schemes = APP_ADDRESSES.map((address) => address.replace(/:\/\/.*$/u, ""));

describe("the app addresses", () => {
  it("are each declared in Android's queries", () => {
    expect(pluginSchemes.length).toBeGreaterThan(0);
    for (const scheme of schemes) {
      expect(pluginSchemes, scheme).toContain(scheme);
    }
  });

  it("are each declared in iOS's query schemes", () => {
    expect(iosSchemes.length).toBeGreaterThan(0);
    for (const scheme of schemes) {
      expect(iosSchemes, scheme).toContain(scheme);
    }
  });
});
