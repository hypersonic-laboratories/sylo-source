// Where custom connectors exist (the connectors spec, rule 131; invariant 7): on local and staging and never in production, by code.
import { describe, expect, it } from "vitest";
import { offersCustomConnectors } from "./mode.ts";

const at = (deployment: "local" | "staging" | "production" | "home" | undefined) => offersCustomConnectors({ deployment, homeEnvironment: undefined });

describe("offersCustomConnectors", () => {
  it("is on for local and staging and off for production, even where lab is its default", () => {
    expect(at("local")).toBe(true);
    expect(at("staging")).toBe(true);
    expect(at("production")).toBe(false);
  });

  it("is off where the deployment is not known", () => {
    expect(at(undefined)).toBe(false);
    expect(at("home")).toBe(false);
  });
});
