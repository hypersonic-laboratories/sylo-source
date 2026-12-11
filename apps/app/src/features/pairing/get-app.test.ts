import { STAGING_DOWNLOAD_PAGE, STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";

import { getAppLinks } from "./get-app";
import { HERE } from "./pair-words";

// the app's tests have no Node types: the one call this makes, typed here
const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

describe("where a browser's login sends someone with no Sylo on a phone", () => {
  it("names the phone's page on the link host and the computer's download page", () => {
    expect(getAppLinks(STAGING_LINK_HOST, STAGING_DOWNLOAD_PAGE)).toEqual({
      phone: `https://${STAGING_LINK_HOST}/p`,
      computer: STAGING_DOWNLOAD_PAGE,
    });
  });
  it("offers only what the build has, and nothing when it has neither", () => {
    expect(getAppLinks(undefined, STAGING_DOWNLOAD_PAGE)).toEqual({ phone: undefined, computer: STAGING_DOWNLOAD_PAGE });
    expect(getAppLinks(STAGING_LINK_HOST, undefined)).toEqual({ phone: `https://${STAGING_LINK_HOST}/p`, computer: undefined });
    expect(getAppLinks(undefined, undefined)).toBeUndefined();
    expect(getAppLinks("", "")).toBeUndefined();
  });
});

describe("the words under a browser's code", () => {
  it("are plain: no em dash, and never agent, assistant or bot", () => {
    const words = JSON.stringify([HERE.login.noApp, HERE.login.getPhone, HERE.login.getComputer]);
    expect(words).not.toMatch(/—|\b(agent|assistant|bot)\b/i);
  });
});

describe("the login page", () => {
  const here = fs.readFileSync(new URL("./HereScreen.tsx", import.meta.url), "utf8");
  const page = fs.readFileSync(new URL("../../app/web-login.tsx", import.meta.url), "utf8");

  it("shows the way to get the app wherever a browser has no email of its own (the code, a refusal, an ending)", () => {
    // `email` is the footer of every one of those screens
    expect(here).toMatch(/login && getApp !== undefined \? \(\s*<GetApp links=\{getApp\} \/>/);
    expect(here).toContain("HERE.login.getPhone");
    expect(here).toContain("HERE.login.getComputer");
  });
  it("is given the links by the live page and by the sample page alike", () => {
    expect(page.match(/getApp=\{/g)?.length).toBe(2);
    expect(page).toContain("getAppLinks(");
  });
});
