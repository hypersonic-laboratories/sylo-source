import { describe, expect, it } from "vitest";
import { ConfigError } from "./endpoints.ts";
import { firebaseFor } from "./firebase.ts";

const KEY = "public-web-key";
const PRODUCTION = {
  phoneStep: undefined,
  apiKey: KEY,
  authDomain: "sylo-example.firebaseapp.com",
  projectId: "sylo-example",
  appId: "1:1234567890:web:0a1b2c3d",
};

describe("firebaseFor", () => {
  it("gives staging the project, with the build's key, and local builds none", () => {
    expect(firebaseFor("staging", { phoneStep: undefined, apiKey: KEY })).toEqual({
      apiKey: KEY,
      authDomain: "sylo-550a4.firebaseapp.com",
      projectId: "sylo-550a4",
      appId: "1:347276630570:web:a4ccd048f4ffdcc027c153",
    });
    expect(firebaseFor("staging", { phoneStep: "", apiKey: KEY })?.projectId).toBe("sylo-550a4");
    expect(firebaseFor("local", { phoneStep: undefined, apiKey: KEY })).toBeUndefined();
  });

  it("has no phone step without the key", () => {
    expect(firebaseFor("staging", { phoneStep: undefined, apiKey: undefined })).toBeUndefined();
    expect(firebaseFor("staging", { phoneStep: "on", apiKey: "" })).toBeUndefined();
  });

  it("gives a production build the project its build names, whole", () => {
    const project = { apiKey: KEY, authDomain: PRODUCTION.authDomain, projectId: PRODUCTION.projectId, appId: PRODUCTION.appId };
    expect(firebaseFor("production", PRODUCTION)).toEqual(project);
    expect(firebaseFor("production", { ...PRODUCTION, phoneStep: "on" })).toEqual(project);
    expect(firebaseFor("production", { ...PRODUCTION, phoneStep: "off" })).toBeUndefined();
    expect(firebaseFor("production", { phoneStep: "off", apiKey: undefined })).toBeUndefined();
  });

  it("stops a production build that names less than its whole project, saying which values are missing, and never gives it staging's", () => {
    expect(() => firebaseFor("production", { phoneStep: undefined, apiKey: KEY })).toThrow(
      /EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN, EXPO_PUBLIC_FIREBASE_PROJECT_ID, EXPO_PUBLIC_FIREBASE_APP_ID missing/,
    );
    expect(() => firebaseFor("production", { phoneStep: "on", apiKey: undefined })).toThrow(/EXPO_PUBLIC_FIREBASE_API_KEY, /);
    for (const name of ["apiKey", "authDomain", "projectId", "appId"] as const) {
      for (const empty of [undefined, ""]) {
        expect(() => firebaseFor("production", { ...PRODUCTION, [name]: empty }), name).toThrow(ConfigError);
      }
    }
    const staging = firebaseFor("staging", { phoneStep: undefined, apiKey: KEY });
    for (const name of ["authDomain", "projectId", "appId"] as const) {
      expect(() => firebaseFor("production", { ...PRODUCTION, [name]: staging?.[name] }), name).toThrow(/never uses staging's/);
    }
    const malformed = [{ authDomain: "https://sylo-example.firebaseapp.com" }, { projectId: "Sylo Example" }, { appId: "1:1234567890:android:0a1b2c3d" }];
    for (const wrong of malformed) {
      expect(() => firebaseFor("production", { ...PRODUCTION, ...wrong })).toThrow(ConfigError);
    }
    expect(() => firebaseFor("production", { ...PRODUCTION, phoneStep: "yes" })).toThrow(/EXPO_PUBLIC_PHONE_STEP/);
  });

  // The check runs on the web alone (core/auth/phone-step.ts), so a phone's production build is not asked for a web app's values.
  it("asks a production build for its project only where the phone step runs", () => {
    for (const platform of ["ios", "android", "other"] as const) {
      expect(firebaseFor("production", { phoneStep: undefined, apiKey: undefined }, platform)).toBeUndefined();
      expect(firebaseFor("staging", { phoneStep: undefined, apiKey: KEY }, platform)?.projectId).toBe("sylo-550a4");
    }
  });

  it("takes on and off over the default", () => {
    expect(firebaseFor("local", { phoneStep: "on", apiKey: KEY })?.projectId).toBe("sylo-550a4");
    expect(firebaseFor("staging", { phoneStep: "off", apiKey: KEY })).toBeUndefined();
    expect(() => firebaseFor("staging", { phoneStep: "yes", apiKey: KEY })).toThrow(ConfigError);
  });
});
