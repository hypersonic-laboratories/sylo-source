// The sample-data build's source: the sample store read as the connect screens read any source.
import { describe, expect, it } from "vitest";

import type { EmailConnection } from "./connectors";
import { SAMPLE_PROVIDERS, sampleId, sampleProvider, sampleState } from "./sample";
import { connectorsView } from "./view";

const gmail: EmailConnection = { provider: "gmail", account: "y···@arbourstudio.com", levels: ["read", "draft"], connectedAt: 5 };

describe("the sample store as a source", () => {
  it("offers Gmail and Outlook, with nothing connected", () => {
    const state = sampleState({ connections: {}, attempt: null });
    expect(state.status).toBe("ready");
    expect(state.providers).toBe(SAMPLE_PROVIDERS);
    expect(connectorsView(state).available[0]?.rows.map((r) => r.key)).toEqual(["connect:gmail", "connect:outlook"]);
  });

  it("shows a sample account at the highest level it holds", () => {
    const state = sampleState({ connections: { gmail, outlook: { ...gmail, provider: "outlook", levels: ["read", "draft", "act"] } }, attempt: null });
    expect(state.accounts.map((a) => [a.id, a.providerName, a.label, a.level])).toEqual([
      ["sample-gmail", "Gmail", "y···@arbourstudio.com", "draft"],
      ["sample-outlook", "Outlook", "y···@arbourstudio.com", "act"],
    ]);
  });

  it("maps the store's sign-in to a phase or an end", () => {
    expect(sampleState({ connections: {}, attempt: { provider: "gmail", phase: "signing-in" } }).attempt).toEqual({ provider: "gmail", phase: "consent" });
    expect(sampleState({ connections: {}, attempt: { provider: "gmail", phase: "connecting" } }).attempt).toEqual({ provider: "gmail", phase: "connecting" });
    expect(sampleState({ connections: {}, attempt: { provider: "outlook", phase: "cancelled" } }).ended).toEqual({
      provider: "outlook",
      end: { kind: "cancelled" },
    });
    expect(sampleState({ connections: {}, attempt: { provider: "gmail", phase: "failed" } }).ended).toEqual({
      provider: "gmail",
      end: { kind: "failed", code: "unavailable" },
    });
    // and says it, for the page's live line
    expect(connectorsView(sampleState({ connections: {}, attempt: { provider: "gmail", phase: "failed" } })).live).toBe("Couldn’t connect Gmail. Try again.");
    expect(connectorsView(sampleState({ connections: {}, attempt: { provider: "outlook", phase: "cancelled" } })).live).toBe("Nothing was connected.");
    expect(connectorsView(sampleState({ connections: {}, attempt: null })).live).toBe("");
  });

  it("names its accounts by provider, and takes no other id for one", () => {
    expect(sampleId("gmail")).toBe("sample-gmail");
    expect(sampleProvider("sample-outlook")).toBe("outlook");
    expect(sampleProvider("gmail")).toBe("gmail");
    expect(sampleProvider("conn-you")).toBeUndefined();
  });
});
