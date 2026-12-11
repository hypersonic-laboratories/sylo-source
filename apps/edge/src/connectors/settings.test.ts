import { genericEntryFor } from "@sylo/connectors/catalogue-entry";
import type { ConnectorEntry } from "@sylo/connectors/entry";
import { connectorFor } from "@sylo/connectors/providers";
import { levelScopes, scopeSetId } from "@sylo/connectors/scopes";
import { describe, expect, it } from "vitest";
import { ConnectSettings } from "./settings.ts";

const BASE = {
  CONNECT_CALLBACK_URL: "https://edge.example/oauth/callback",
  CONNECT_RETURN_WEB: "https://app.example/connected",
  CONNECTOR_SLACK: "composio",
  CONNECTOR_NOTION: "composio",
  COMPOSIO_AUTH_SLACK_READ: "ac_slack_read",
  COMPOSIO_AUTH_SLACK_ACT: "ac_slack_act",
  COMPOSIO_AUTH_NOTION_READ: "ac_notion",
  COMPOSIO_AUTH_NOTION_DRAFT: "ac_notion",
};
function entry(id: string): ConnectorEntry {
  const found = connectorFor(id);
  if (found === undefined) {
    throw new Error(`no connector ${id}`);
  }
  return found;
}
const SLACK_CONNECTOR = entry("slack");
const NOTION_CONNECTOR = entry("notion");
const SLACK_PRINT = scopeSetId(levelScopes("slack", "read") ?? []);
const SLACK_ACT_PRINT = scopeSetId(levelScopes("slack", "act") ?? []);

describe("where the callback sends the browser back", () => {
  const settings = (more: Record<string, string> = {}) => new ConnectSettings({ ...BASE, CONNECT_RETURN_NATIVE: "sylo://connected", ...more });

  it("is the deployment's own address for each kind, whatever scheme is named, where it lists no other", () => {
    expect(settings().returnAddress("web")).toBe("https://app.example/connected");
    expect(settings().returnAddress("native")).toBe("sylo://connected");
    for (const scheme of ["sylo-staging", "sylo", "https", "javascript", ""]) {
      expect(settings().returnAddress("native", scheme), scheme).toBe("sylo://connected");
      expect(settings({ CONNECT_RETURN_SCHEMES: "" }).returnAddress("native", scheme), scheme).toBe("sylo://connected");
    }
  });

  it("is that address in a named scheme only when the deployment lists it, for a native return alone", () => {
    const staging = settings({ CONNECT_RETURN_SCHEMES: " sylo-staging, sylo-dev " });
    expect(staging.returnAddress("native", "sylo-staging")).toBe("sylo-staging://connected");
    expect(staging.returnAddress("native", "sylo-dev")).toBe("sylo-dev://connected");
    for (const scheme of ["sylo-other", "sylo", "https", "sylo-staging://evil.example/x", "SYLO-STAGING"]) {
      expect(staging.returnAddress("native", scheme), scheme).toBe("sylo://connected");
    }
    expect(staging.returnAddress("web", "sylo-staging")).toBe("https://app.example/connected");
    expect(new ConnectSettings({ ...BASE, CONNECT_RETURN_SCHEMES: "sylo-staging" }).returnAddress("native", "sylo-staging")).toBeUndefined();
  });

  it("lists only schemes of the app's own shape, so a list someone mistyped never opens a browser's or another app's", () => {
    const mistyped = settings({ CONNECT_RETURN_SCHEMES: "https,javascript,myapp,sylo-staging://,sylo-ok" });
    for (const scheme of ["https", "javascript", "myapp", "sylo-staging"]) {
      expect(mistyped.returnAddress("native", scheme), scheme).toBe("sylo://connected");
    }
    expect(mistyped.returnAddress("native", "sylo-ok")).toBe("sylo-ok://connected");
  });
});

describe("the levels a Composio connector is offered at here", () => {
  it("offers a connector whose scopes are held to a table only while its auth config is attested to carry them", () => {
    expect(new ConnectSettings(BASE).offer(SLACK_CONNECTOR, true)).toBeUndefined();
    expect(
      new ConnectSettings({ ...BASE, COMPOSIO_SCOPES_SLACK_READ: scopeSetId(["chat:write", "users:write"]) }).offer(SLACK_CONNECTOR, true),
    ).toBeUndefined();
    // each level is attested on its own: a read config's print does not open the act level
    expect(new ConnectSettings({ ...BASE, COMPOSIO_SCOPES_SLACK_READ: SLACK_PRINT }).offer(SLACK_CONNECTOR, true)).toEqual({
      backend: "composio",
      levels: ["read"],
    });
    expect(
      new ConnectSettings({ ...BASE, COMPOSIO_SCOPES_SLACK_READ: SLACK_PRINT, COMPOSIO_SCOPES_SLACK_ACT: SLACK_PRINT }).offer(SLACK_CONNECTOR, true),
    ).toEqual({
      backend: "composio",
      levels: ["read"],
    });
    expect(
      new ConnectSettings({ ...BASE, COMPOSIO_SCOPES_SLACK_READ: SLACK_PRINT, COMPOSIO_SCOPES_SLACK_ACT: SLACK_ACT_PRINT }).offer(SLACK_CONNECTOR, true),
    ).toEqual({
      backend: "composio",
      levels: ["read", "act"],
    });
  });

  it("gives no auth config for a level that is not attested, so a flow for it fails as a level not offered", () => {
    expect(new ConnectSettings(BASE).composioAuth(SLACK_CONNECTOR, "read")).toBeUndefined();
    expect(new ConnectSettings({ ...BASE, COMPOSIO_SCOPES_SLACK_READ: SLACK_PRINT }).composioAuth(SLACK_CONNECTOR, "read")).toBe("ac_slack_read");
  });

  it("asks nothing of a connector that has no table yet", () => {
    expect(new ConnectSettings(BASE).offer(NOTION_CONNECTOR, true)).toEqual({ backend: "composio", levels: ["read", "draft"] });
  });
});

describe("the Composio catalogue's setting", () => {
  const Ramp = genericEntryFor("ramp-mcp") as ConnectorEntry;
  const Linear = genericEntryFor("linear") as ConnectorEntry;

  it("is none when COMPOSIO_CATALOGUE is unset, empty or names nothing this build connects, and offers nothing", () => {
    for (const value of [undefined, "", "key", "everything"]) {
      const settings = new ConnectSettings({ ...BASE, ...(value === undefined ? {} : { COMPOSIO_CATALOGUE: value }) });
      expect(settings.catalogue).toEqual({ access: [], off: [] });
      expect(settings.catalogueOffers(Ramp)).toBe(false);
      expect(settings.offer(Ramp, true)).toBeUndefined();
    }
  });

  it("offers the kinds it names, at both levels, through Composio, and not a switched-off id", () => {
    const settings = new ConnectSettings({ ...BASE, COMPOSIO_CATALOGUE: "managed, open,managed", COMPOSIO_CATALOGUE_OFF: "linear,Bad Id" });
    expect(settings.catalogue).toEqual({ access: ["managed", "open"], off: ["linear"] });
    expect(settings.offer(Ramp, true)).toEqual({ backend: "composio", levels: ["read", "act"] });
    expect(settings.catalogueOffers(Linear)).toBe(false);
    expect(new ConnectSettings({ ...BASE, COMPOSIO_CATALOGUE: "open" }).catalogueOffers(Linear)).toBe(false);
  });

  it("keeps at most 64 ids off, and never offers a curated connector as generic", () => {
    const off = Array.from({ length: 80 }, (_, at) => `app-${at}`).join(",");
    expect(new ConnectSettings({ ...BASE, COMPOSIO_CATALOGUE: "managed", COMPOSIO_CATALOGUE_OFF: off }).catalogue.off).toHaveLength(64);
    expect(new ConnectSettings({ ...BASE, COMPOSIO_CATALOGUE: "managed" }).catalogueOffers(SLACK_CONNECTOR)).toBe(false);
  });
});
