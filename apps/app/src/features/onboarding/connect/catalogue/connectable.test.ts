import { describe, expect, it, vi } from "vitest";

vi.mock("@lingui/core/macro", () => ({ t: (s: TemplateStringsArray) => s[0] }));

import { consentProblem } from "@/core/connect/consent";
import { startingLevel } from "../source";
import { catalogue } from "./catalogue";
import { catalogueProvider, connectable } from "./connectable";

const app = (id: string) => {
  const found = catalogue().find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`no app ${id}`);
  }
  return found;
};
const OFFER = { access: ["managed", "open"], off: [] as string[] };

describe("which rows connect", () => {
  it("shows Connect on a managed and an open row, and on no other kind", () => {
    expect(connectable(app("linear"), OFFER)).toBe(true);
    expect(connectable(app("ramp_mcp"), OFFER)).toBe(true);
    const key = catalogue().find((each) => each.access === "key");
    const own = catalogue().find((each) => each.access === "own");
    expect(key !== undefined && connectable(key, OFFER)).toBe(false);
    expect(own !== undefined && connectable(own, OFFER)).toBe(false);
    expect(key !== undefined && connectable(key, { access: ["managed", "open", "key"], off: [] })).toBe(false);
  });

  it("shows none where your Sylo names none, or a kind it does not list, and none for an id it switched off", () => {
    expect(connectable(app("ramp_mcp"), undefined)).toBe(false);
    expect(connectable(app("ramp_mcp"), { access: [], off: [] })).toBe(false);
    expect(connectable(app("ramp_mcp"), { access: ["managed"], off: [] })).toBe(false);
    expect(connectable(app("linear"), { access: ["managed"], off: ["linear"] })).toBe(false);
  });
});

describe("the sheet a catalogue row opens", () => {
  it("is Ramp by its connector id, offering Read and Read and make changes, starting on the most like every connector, naming Composio", () => {
    const provider = catalogueProvider("ramp-mcp");
    expect(provider).toMatchObject({ id: "ramp-mcp", name: "Ramp", levels: ["read", "act"], backend: "composio", namesComposio: true });
    expect(startingLevel(provider?.levels ?? [])).toBe("act");
  });

  it("is none for an id the catalogue lacks, a row that needs an app of ours and the Slack the build connects itself", () => {
    expect(catalogueProvider("no-such-app")).toBeUndefined();
    expect(catalogueProvider("twitter")).toBeUndefined();
    expect(catalogueProvider("slack")).toBeUndefined();
  });

  it("opens a Connect Link for a catalogue row only on Composio's origin, and refuses any other URL or an id the build lacks", () => {
    const link = "https://connect.composio.dev/link/lk_abc";
    expect(consentProblem("ramp-mcp", link, "https://edge.example/oauth/callback")).toBeUndefined();
    expect(consentProblem("ramp-mcp", "https://evil.example/link/lk_abc", "https://edge.example/oauth/callback")).toBeDefined();
    expect(consentProblem("not-in-this-build", link, "https://edge.example/oauth/callback")).toBe("unknown_provider");
  });
});
