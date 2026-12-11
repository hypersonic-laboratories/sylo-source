// What the custom connectors' screens say: the rows come from the records, equal labels are numbered, a lapsed server says so, and a server's own text is only ever cut plain text.
import { describe, expect, it } from "vitest";
import {
  addCardView,
  type CustomServer,
  customRows,
  levelWords,
  matchesServer,
  namedAccounts,
  parseUrl,
  plain,
  serverLine,
  shownTools,
  TOOLS_SHOWN,
} from "./custom-connectors";
import { CUSTOM_DEV_STATES, devServers, sampleCustom } from "./custom-sample";

const account = (id: string, label: string, connectedAt: number, lapsed = false) => ({ id, label, level: "read" as const, lapsed, connectedAt, generation: 1 });
const server = (over: Partial<CustomServer> = {}): CustomServer => ({
  server: "x-quoll",
  title: "QUOLL",
  host: "mcp.quoll.example.com",
  runs: "sylo",
  added: { by: "person", at: 1 },
  accounts: [account("a", "QUOLL", 1)],
  tools: [{ name: "publish_world", description: "Publishes.", class: "act" }],
  reachable: true,
  ...over,
});

describe("the group's rows", () => {
  it("lists one row per server record, by title, and none for a server with no account", () => {
    const rows = customRows([
      server({ server: "x-b", title: "Zed" }),
      server({ server: "x-a", title: "Alpha" }),
      server({ server: "x-c", title: "Gone", accounts: [] }),
    ]);
    expect(rows.map((r) => r.server)).toEqual(["x-a", "x-b"]);
  });

  it("says the host and the tool count, or the account count when there are several", () => {
    expect(serverLine(server()).line).toBe("mcp.quoll.example.com · 1 tool");
    expect(serverLine(server({ accounts: [account("a", "A", 1), account("b", "B", 2)] })).line).toBe("2 accounts · 1 tool");
  });

  it("shows a server whose every account lapsed as Connect again, and one with a live account as not", () => {
    expect(serverLine(server({ accounts: [account("a", "A", 1, true)] }))).toEqual({ line: "Connect again", lapsed: true });
    expect(serverLine(server({ accounts: [account("a", "A", 1, true), account("b", "B", 2)] })).lapsed).toBe(false);
  });

  it("matches a search on the title, the host or a tool's name", () => {
    const s = server();
    expect(matchesServer(s, "quoll")).toBe(true);
    expect(matchesServer(s, "MCP.QUOLL")).toBe(true);
    expect(matchesServer(s, "publish_w")).toBe(true);
    expect(matchesServer(s, "linear")).toBe(false);
    expect(customRows([s], "linear")).toEqual([]);
  });
});

describe("accounts' names", () => {
  it("numbers equal labels in the order they were connected, as the apps and your Sylo do", () => {
    const named = namedAccounts(server({ accounts: [account("late", "Work", 9), account("early", "work", 2), account("solo", "Home", 5)] }));
    expect(named.map((a) => [a.id, a.label])).toEqual([
      ["late", "Work #2"],
      ["early", "work #1"],
      ["solo", "Home"],
    ]);
  });
});

describe("a server's own words", () => {
  it("are never markup: tags and links stay the characters they are, control and direction marks go, white space is one space", () => {
    expect(plain("<b>Hi</b> [x](https://evil.example.com)", 200)).toBe("<b>Hi</b> [x](https://evil.example.com)");
    expect(plain("a‮b​c\n\n d\u0000", 200)).toBe("a b c d");
  });

  it("are cut at the limit in code points, with an ellipsis", () => {
    const cut = plain("😀".repeat(100), 10);
    expect([...cut]).toHaveLength(10);
    expect(cut.endsWith("…")).toBe(true);
    expect(plain("short", 10)).toBe("short");
  });

  it("stay cut in every sample state, so the hostile one has no row longer than the title cut", () => {
    for (const state of CUSTOM_DEV_STATES) {
      for (const row of customRows(devServers(state))) expect([...row.title].length).toBeLessThanOrEqual(64);
    }
    expect(customRows(devServers("hostile"))[0]?.title).not.toContain("‮");
  });
});

describe("the address field", () => {
  it("takes an https address with a host only", () => {
    expect(parseUrl("https://mcp.example.com/mcp")).toMatchObject({ ok: true, host: "mcp.example.com" });
    for (const bad of [
      "",
      "mcp.example.com",
      "http://mcp.example.com",
      "https://user:pw@mcp.example.com",
      "https://mcp.example.com/#x",
      "https://mcp .example.com",
      "javascript:alert(1)",
    ]) {
      expect(parseUrl(bad).ok, bad).toBe(false);
    }
  });
});

describe("a server's tools", () => {
  it("shows the first 20 and counts the rest until Show all", () => {
    const tools = Array.from({ length: 30 }, (_, i) => ({ name: `t${i}`, description: "", class: "read" as const }));
    expect(shownTools(tools, false)).toMatchObject({ hidden: 30 - TOOLS_SHOWN });
    expect(shownTools(tools, false).shown).toHaveLength(TOOLS_SHOWN);
    expect(shownTools(tools, true)).toMatchObject({ hidden: 0 });
  });
});

describe("a new connection's level", () => {
  it("starts at Can make changes, and lowering it with the switch writes read", async () => {
    const source = sampleCustom([]);
    const proposed = await source.probe("https://mcp.acme.example.com/mcp", new AbortController().signal);
    expect(proposed.ok).toBe(true);
    if (!proposed.ok) return;
    const end = await source.connect({ proposalId: proposed.proposal.proposalId }, () => undefined);
    expect(end.kind).toBe("connected");
    const fresh = source.getState().servers[0]?.accounts[0];
    expect(fresh?.level).toBe("act");
    expect(levelWords(fresh?.level ?? "read")).toBe("Can make changes");
    await source.setLevel?.(fresh?.id ?? "", "read");
    expect(source.getState().servers[0]?.accounts[0]?.level).toBe("read");
    expect(levelWords("read")).toBe("Read only");
  });
});

describe("the Add card", () => {
  const proposal = {
    proposalId: "abcdefghijklmnopqrstuv",
    title: "Acme <b>Docs</b>",
    endpointHost: "mcp.acme.example.com",
    authHost: "login.acme.example.com",
    runs: "sylo" as const,
    tools: 2,
    toolNames: ["a", "b"],
    by: "sylo" as const,
    forTask: "your docs",
    expires: 0,
  };

  it("shows the server's host and the host the person signs in at, with the one Add button, before anything is connected", () => {
    const view = addCardView(proposal, { step: "ask" });
    expect(view).toMatchObject({ phase: "ask", connect: "Add" });
    expect(view.phase === "ask" ? view.facts.map((f) => f.value) : []).toEqual(["mcp.acme.example.com", "login.acme.example.com"]);
  });

  it("offers no button for a proposal that is gone: a card cannot connect what this device was not told of", () => {
    expect(addCardView(undefined, { step: "ask" })).toMatchObject({ phase: "ended" });
    expect(addCardView(undefined, { step: "ask" })).not.toHaveProperty("connect");
  });
});

describe("the sample build's Add card proposal", () => {
  it("is the same object each time it is read, as useSyncExternalStore needs", () => {
    const source = sampleCustom([]);
    expect(source.proposed("sample-1")).toBeDefined();
    expect(source.proposed("sample-1")).toBe(source.proposed("sample-1"));
    expect(source.proposed("other")).toBeUndefined();
  });
});
