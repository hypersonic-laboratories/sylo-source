import { DEFAULT_APP_SCHEME } from "@sylo/protocol/api/billing";
import { DEFAULT_APNS_APP } from "@sylo/protocol/api/routes";
import { DEFAULT_RETURN_SCHEME, RETURN_SCHEME } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { APP_ID, APP_SCHEME, namedApp, namedScheme, ownApplicationId, schemeOfApp } from "./build-identity.ts";

describe("which app a build is", () => {
  it("holds the app's own id and scheme as the servers hold them, for a request that names neither", () => {
    expect([APP_ID, APP_SCHEME, APP_SCHEME]).toEqual([DEFAULT_APNS_APP, DEFAULT_APP_SCHEME, DEFAULT_RETURN_SCHEME]);
  });

  it("gives each build with an id of its own the scheme app.config.ts builds it with", () => {
    expect(schemeOfApp("im.sylo.app")).toBe("sylo");
    expect(schemeOfApp("im.sylo.app.staging")).toBe("sylo-staging");
    expect(schemeOfApp("im.sylo.app.dev")).toBe("sylo-dev");
    expect(schemeOfApp("im.sylo.app.ada")).toBe("sylo-ada");
    for (const other of [undefined, null, "", "example.app", "im.sylo.application", "im.sylo.app.", "im.sylo.app.a.b", "im.sylo.app.Staging"]) {
      expect(schemeOfApp(other), String(other)).toBe("sylo");
    }
    for (const id of ["im.sylo.app", "im.sylo.app.staging", "im.sylo.app.dev", "im.sylo.app.ada"]) {
      expect(RETURN_SCHEME.test(schemeOfApp(id)), id).toBe(true);
    }
  });

  it("names nothing for the app itself, so a build of it asks every server, older ones included, as it always did", () => {
    expect([namedScheme("im.sylo.app"), namedApp("im.sylo.app")]).toEqual([undefined, undefined]);
    expect([namedScheme(null), namedApp(null), namedApp(undefined)]).toEqual([undefined, undefined, undefined]);
    expect([namedScheme("im.sylo.app.staging"), namedApp("im.sylo.app.staging")]).toEqual(["sylo-staging", "im.sylo.app.staging"]);
  });

  it("reads no id where there is no native build", () => {
    expect(ownApplicationId()).toBeUndefined();
  });
});
