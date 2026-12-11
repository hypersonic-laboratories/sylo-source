import { describe, expect, it } from "vitest";

import { ALL_TABS, PAGE_APPS, POD_SEGMENT } from "@/nav/tab-table";

import { FLOAT_ROUTES, TAB_ROUTES } from "./dock-routes";

describe("where the call's dock shows", () => {
  it("is on every tab's own routes, docked or floating, Drive's (/drive) included", () => {
    for (const tab of ALL_TABS) {
      for (const path of [tab.href, `${tab.href}/some-page`]) {
        expect(TAB_ROUTES.test(path), `docked on ${path}`).toBe(true);
        expect(FLOAT_ROUTES.test(path), `floating on ${path}`).toBe(true);
      }
    }
    expect(TAB_ROUTES.test("/drive")).toBe(true);
    expect(TAB_ROUTES.test("/drive/montreal-receipts")).toBe(true);
  });

  it("is on the page apps too (Remote, the Hub), where the same bar is", () => {
    for (const app of Object.values(PAGE_APPS)) {
      expect(TAB_ROUTES.test(`${app.href}/x`), app.href).toBe(true);
      expect(FLOAT_ROUTES.test(app.href), app.href).toBe(true);
    }
  });

  it("is on an app your Sylo made, where the bar is too (or, over an app with its own tabs, the card floats: dock.ts)", () => {
    expect(TAB_ROUTES.test(`/${POD_SEGMENT}/a-habits`)).toBe(true);
    expect(FLOAT_ROUTES.test(`/${POD_SEGMENT}/a-habits`)).toBe(true);
    expect(TAB_ROUTES.test(`/${POD_SEGMENT}s`)).toBe(false);
  });

  it("floats over the pages above the tabs, and is nowhere docked there or on a sibling's name", () => {
    for (const path of ["/settings", "/settings/plan", "/sylo", "/history", "/document", "/browser"]) {
      expect(FLOAT_ROUTES.test(path), path).toBe(true);
      expect(TAB_ROUTES.test(path), path).toBe(false);
    }
    for (const path of ["/", "/call", "/drivel", "/chatty", "/pairing"]) expect(FLOAT_ROUTES.test(path), path).toBe(false);
  });
});
