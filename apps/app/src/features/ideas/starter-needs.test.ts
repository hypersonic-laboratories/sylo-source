import { describe, expect, it } from "vitest";

import type { ConnectorAccount, ConnectorProvider, ConnectorsState } from "@/features/onboarding/connect/source";

import { calendarConnected, canOffer } from "./starter-needs";

const provider = (id: string, extra: Partial<ConnectorProvider> = {}): ConnectorProvider => ({
  id,
  name: id,
  levels: [],
  revokes: true,
  mail: false,
  ...extra,
});
const account = (id: string, prov: string, lapsed = false): ConnectorAccount => ({ id, provider: prov, lapsed, connectedAt: 1 }) as unknown as ConnectorAccount;
const state = (accounts: ConnectorAccount[], status: ConnectorsState["status"] = "ready"): ConnectorsState => ({
  status,
  providers: [provider("gmail", { mail: true, calendar: true }), provider("outlook", { mail: true }), provider("gcal", { calendar: true })],
  accounts,
  attempt: undefined,
  ended: undefined,
  removals: {},
});

describe("which connect-first starters are still offered", () => {
  it("offers a starter that needs nothing always, read or not", () => {
    expect(canOffer("nothing", undefined)).toBe(true);
    expect(canOffer("nothing", state([], "loading"))).toBe(true);
  });

  it("offers the email one to a person without email, and not to one with it", () => {
    expect(canOffer("email", state([]))).toBe(true);
    expect(canOffer("email", state([account("a1", "gmail")]))).toBe(false);
    expect(canOffer("email", state([account("a1", "outlook")]))).toBe(false);
  });

  it("offers it again when the account has lapsed, since the person no longer has email working", () => {
    expect(canOffer("email", state([account("a1", "gmail", true)]))).toBe(true);
  });

  it("offers the calendar one to a person without a calendar, and not to one with it", () => {
    expect(canOffer("calendar", state([]))).toBe(true);
    expect(canOffer("calendar", state([account("a1", "gcal")]))).toBe(false);
    expect(canOffer("calendar", state([account("a1", "gmail")]))).toBe(false);
    expect(canOffer("calendar", state([account("a1", "outlook")]))).toBe(true);
    expect(calendarConnected(state([account("a1", "gcal", true)]))).toBe(false);
  });

  it("offers neither before the accounts are read (or a read failed), or where they cannot be connected from this device", () => {
    for (const status of ["loading", "off"] as const) {
      expect(canOffer("email", state([], status)), status).toBe(false);
      expect(canOffer("calendar", state([], status)), status).toBe(false);
    }
    expect(canOffer("email", undefined)).toBe(false);
    // a read that failed lists no accounts, which says nothing of what is connected: a connected person must not be offered it
    expect(canOffer("email", state([], "unavailable"))).toBe(false);
    expect(canOffer("calendar", state([], "unavailable"))).toBe(false);
  });
});
