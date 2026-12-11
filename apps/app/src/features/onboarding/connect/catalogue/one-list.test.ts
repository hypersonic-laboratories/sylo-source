// One list of apps: an app of the Composio catalogue reads the same on both tabs of Settings → Connectors (its name, its icon, whether it is connected),
// because both are drawn from one app identity and one row builder over the accounts.

import { PROVIDERS } from "@sylo/connectors/providers";
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "../../../../ui/headlessChrome.ts";

vi.mock("@lingui/core/macro", () => ({
  t: (s: TemplateStringsArray, ...v: unknown[]) => String.raw({ raw: s }, ...v),
  plural: (n: number, o: { one: string; other: string }) => (n === 1 ? o.one : o.other).replace("#", String(n)),
}));

import { account } from "../fake-core";
import { tableProviders } from "../live";
import type { ConnectorsState } from "../source";
import { catalogueRowView, connectorDetail, connectorsView } from "../view";
import { catalogueAppOf, siteOf } from "./catalogue";

const offer = { access: ["managed", "open"], off: [] as string[] };
const state = (accounts: ConnectorsState["accounts"], more: Partial<ConnectorsState> = {}): ConnectorsState => ({
  status: "ready",
  providers: tableProviders(PROVIDERS),
  accounts,
  attempt: undefined,
  ended: undefined,
  removals: {},
  catalogue: offer,
  ...more,
});

const RAMP = "ramp-mcp";
const app = () => {
  const found = catalogueAppOf(RAMP);
  if (!found) throw new Error("the catalogue lost Ramp");
  return found;
};

describe("a connected catalogue app, on both tabs", () => {
  it("reads as connected in Available: its accounts and View, where it said Connect before it was connected", () => {
    expect(catalogueRowView(app(), state([]))).toMatchObject({ provider: RAMP, action: "Connect", state: "idle", count: 0 });
    const connected = catalogueRowView(app(), state([account("r", RAMP, "you@example.com")]));
    expect(connected).toMatchObject({ provider: RAMP, name: "Ramp", action: "View", state: "idle", count: 1, line: "1 account connected" });
  });

  it("is the same row on Connected: one app id, one name, one count", () => {
    const s = state([account("r", RAMP, "you@example.com")]);
    const onConnected = connectorsView(s).connected.find((r) => r.provider === RAMP);
    const onAvailable = catalogueRowView(app(), s);
    expect(onConnected).toEqual(onAvailable);
  });

  it("draws one icon on both tabs: both rows name the id the plate resolves to the site's icon", () => {
    const s = state([account("r", RAMP, "you@example.com")]);
    const onConnected = connectorsView(s).connected.find((r) => r.provider === RAMP);
    expect(onConnected?.provider).toBe(catalogueRowView(app(), s).provider);
    expect(siteOf(onConnected?.provider ?? "")).toBe("ramp.com");
  });

  it("changes state at once while it connects, and when its account arrives", () => {
    const s = state([], { attempt: { provider: RAMP, phase: "connecting" } });
    expect(catalogueRowView(app(), s)).toMatchObject({ state: "busy" });
    expect(catalogueRowView(app(), state([account("r", RAMP, "you@example.com")]))).toMatchObject({ action: "View" });
  });

  it("opens its detail with a way to connect another account", () => {
    const detail = connectorDetail(state([account("r", RAMP, "you@example.com")]), RAMP);
    expect(detail).toMatchObject({ name: "Ramp", status: "1 account connected" });
    expect(detail.add).toMatchObject({ label: "Connect another account" });
  });

  it("keeps a connected app on Connected where the catalogue is not offered, and says it is not available to connect", () => {
    const s = state([account("r", RAMP, "you@example.com")], { catalogue: undefined });
    expect(connectorsView(s).connected.map((r) => r.provider)).toContain(RAMP);
    expect(connectorDetail(s, RAMP).add).toBeUndefined();
  });

  it("holds for every app of the catalogue, not only one", () => {
    for (const id of ["supabase", "perplexityai"]) {
      const row = catalogueRowView(catalogueAppOf(id) ?? app(), state([account("x", id, "you@example.com")]));
      expect(row.count, id).toBe(1);
    }
  });
});

describe("the one plate", () => {
  it("draws a catalogue app's own icon wherever an app is drawn, and the Available rows add no plate of their own", () => {
    const row = readFileSync(new URL("../ProviderRow.tsx", import.meta.url), "utf8");
    expect(row).toMatch(/const site = siteOf\(provider\);\s*if \(site !== undefined\) \{[\s\S]*<SiteIcon domain=\{site\}/);
    expect(row).not.toContain("plate?:");
    const more = readFileSync(new URL("../../../settings/MoreApps.tsx", import.meta.url), "utf8");
    expect(more).not.toContain("SiteIcon");
    expect(more).toContain("catalogueRowView(app, state)");
  });
});
