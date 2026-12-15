// Which addable apps' namespaces a turn offers (the apps spec, rules 9 and 14; the commands spec, rule 171).
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { describe, expect, it } from "vitest";
import type { Deployment } from "../env.ts";
import { catalogueApps, servesApp } from "./gating.ts";

const listed = { apps: [...DEFAULT_APPS, { app: "remote", place: "tab" as const }], saved: [] };
const unlisted = { apps: [...DEFAULT_APPS], saved: [] };
const holds = () => true;
const lacks = () => false;

describe("the deployment's gate", () => {
  it("offers no Remote namespace where the deployment is unknown, or at a home that names no environment, whatever the record says", () => {
    expect(servesApp("remote", undefined)).toBe(false);
    expect(catalogueApps(listed, undefined, holds)).toEqual([]);
    expect(servesApp("remote", "home")).toBe(false);
    expect(servesApp("remote", "home", { HOME_ENVIRONMENT: "home" })).toBe(false);
    expect(catalogueApps(listed, "home", holds)).toEqual([]);
  });

  it("serves Remote wherever device hosts connect: locally, on staging, in production, and at a home of one of their accounts", () => {
    for (const deployment of ["local", "staging", "production"] as Deployment[]) {
      expect(servesApp("remote", deployment), deployment).toBe(true);
      expect(servesApp("remote", "home", { HOME_ENVIRONMENT: deployment }), deployment).toBe(true);
    }
    expect(catalogueApps(listed, "production", holds)).toEqual(["remote"]);
    expect(catalogueApps(listed, "production", lacks)).toEqual([]);
  });

  it("serves no other app id, built in or not", () => {
    for (const app of ["chat", "tasks", "hub", "recorder", "codex", ""]) {
      expect(servesApp(app, "staging"), app).toBe(false);
    }
  });
});

describe("the catalogue", () => {
  it("offers Remote on staging only while the record lists it and its needs hold", () => {
    expect(catalogueApps(listed, "staging", holds)).toEqual(["remote"]);
    expect(catalogueApps(listed, "local", holds)).toEqual(["remote"]);
    expect(catalogueApps(listed, "staging", lacks)).toEqual([]);
    expect(catalogueApps(unlisted, "staging", holds)).toEqual([]);
  });

  it("offers Remote's commands to a person who never added the app once a Mac that runs coding sessions is linked, and only then", () => {
    const implied = (app: string) => app === "remote";
    expect(catalogueApps(unlisted, "staging", holds, undefined, implied)).toEqual(["remote"]);
    expect(catalogueApps(undefined, "local", holds, undefined, implied)).toEqual(["remote"]);
    expect(catalogueApps(unlisted, "staging", lacks, undefined, implied)).toEqual([]);
    expect(catalogueApps(unlisted, "production", holds, undefined, implied)).toEqual(["remote"]);
    expect(catalogueApps(unlisted, undefined, holds, undefined, implied)).toEqual([]);
    expect(catalogueApps(unlisted, "staging", holds, undefined, () => false)).toEqual([]);
  });

  it("asks about the app whose needs it checks", () => {
    const asked: string[] = [];
    catalogueApps(listed, "staging", (app) => {
      asked.push(app);
      return true;
    });
    expect(asked).toEqual(["remote"]);
  });

  it("offers nothing while no record is kept: a person who added no app has the catalogue they had", () => {
    expect(catalogueApps(undefined, "staging", holds)).toEqual([]);
    expect(catalogueApps({ saved: [] }, "staging", holds)).toEqual([]);
  });

  it("leaves the catalogue the next time it is read once the app is removed, and keeps an unknown id in the record without offering it", () => {
    expect(catalogueApps(listed, "staging", holds)).toEqual(["remote"]);
    const removed = { apps: [...DEFAULT_APPS, { app: "recorder", place: "tab" as const }], saved: [] };
    expect(catalogueApps(removed, "staging", holds)).toEqual([]);
  });

  it("keeps a hidden app's commands: a hidden app is still added (apps spec, rule 6)", () => {
    const hidden = { apps: [...DEFAULT_APPS, { app: "remote", place: "hidden" as const }], saved: [] };
    expect(catalogueApps(hidden, "staging", holds)).toEqual(["remote"]);
  });
});
