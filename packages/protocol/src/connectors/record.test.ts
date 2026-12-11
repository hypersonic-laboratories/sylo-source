import { describe, expect, test } from "vitest";
import { decodeConnectionRecord, grantReaches, numberedLabels, reachBeyond, reachOf, widerOf, widerReach, withReach, withWider } from "./record.ts";

const gmail = (connection: string, connectedAt: number, label = "ana@example.com") => ({ connection, provider: "gmail", label, connectedAt });

describe("numberedLabels", () => {
  test("leaves a label alone when no other account of its provider has it", () => {
    const named = numberedLabels([
      gmail("a", 1),
      gmail("b", 2, "bo@example.com"),
      { connection: "c", provider: "google-calendar", label: "ana@example.com", connectedAt: 3 },
    ]);
    expect([...named]).toEqual([
      ["a", "ana@example.com"],
      ["b", "bo@example.com"],
      ["c", "ana@example.com"],
    ]);
  });

  test("numbers accounts that share a label in the order they were connected, not by their ids", () => {
    const named = numberedLabels([gmail("zzz", 1), gmail("aaa", 3), gmail("mmm", 2)]);
    expect(named.get("zzz")).toBe("ana@example.com #1");
    expect(named.get("mmm")).toBe("ana@example.com #2");
    expect(named.get("aaa")).toBe("ana@example.com #3");
  });

  test("ignores case in a label, and breaks a tie in connection time by the id", () => {
    const named = numberedLabels([gmail("b", 5, "Ana@Example.com"), gmail("a", 5)]);
    expect(named.get("a")).toBe("ana@example.com #1");
    expect(named.get("b")).toBe("Ana@Example.com #2");
  });
});

const composio = {
  v: 2,
  backend: "composio",
  provider: "slack",
  connection: "conn-1",
  label: "Slack",
  subject: "T1:U1",
  level: "read",
  connectedAt: 1,
  generation: 1,
  composio: { account: "ca_1", user: "user_1", auth: "ac_1" },
} as const;

describe("the reach of a grant, kept in a record's ext (connectors 1.32)", () => {
  test("is sealed with withReach, read back with reachOf, and the other members of ext are kept", () => {
    const record = withReach({ ...composio, ext: { permissions: { allow: ["read"], version: 2 } } }, "act");
    expect(record.ext).toEqual({ permissions: { allow: ["read"], version: 2 }, grant: { reach: "act" } });
    const decoded = decodeConnectionRecord(JSON.stringify(record), "conn-1");
    expect(decoded.ok && reachOf(decoded.record)).toBe("act");
  });

  test("is undefined for a record kept without it, and for one whose member a later version shaped differently", () => {
    expect(reachOf({})).toBeUndefined();
    expect(reachOf({ ext: { grant: { reach: "everything" } } })).toBeUndefined();
    expect(reachOf({ ext: { grant: "act" } })).toBeUndefined();
  });

  test("says that the provider showed more than the level in ext.wider (1.34): set, read back, dropped, and the other members kept", () => {
    const record = withWider(withReach({ ...composio, ext: { permissions: { allow: ["read"], version: 2 } } }, "read"), true);
    expect(record.ext).toEqual({ permissions: { allow: ["read"], version: 2 }, grant: { reach: "read" }, wider: true });
    const decoded = decodeConnectionRecord(JSON.stringify(record), "conn-1");
    expect(decoded.ok && widerOf(decoded.record)).toBe(true);
    expect(widerOf(withWider(record, false))).toBe(false);
    expect(withWider(record, false).ext).toEqual({ permissions: { allow: ["read"], version: 2 }, grant: { reach: "read" } });
    // a record with nothing else in ext has none once it is dropped
    expect(withWider(withWider(composio, true), false)).not.toHaveProperty("ext");
    expect(widerOf({})).toBe(false);
    expect(widerOf({ ext: { wider: "yes" } })).toBe(false);
  });

  test("orders none, the levels, then beyond, and a reach is beyond a level only where it is wider", () => {
    expect(grantReaches).toEqual(["none", "read", "draft", "act", "beyond"]);
    expect(widerReach("read", "act")).toBe("act");
    expect(widerReach("beyond", "act")).toBe("beyond");
    expect(widerReach("none", "read")).toBe("read");
    expect(reachBeyond("act", "read")).toBe(true);
    expect(reachBeyond("read", "read")).toBe(false);
    expect(reachBeyond("none", "read")).toBe(false);
    expect(reachBeyond("beyond", "act")).toBe(true);
  });
});
