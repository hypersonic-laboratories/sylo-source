import { CONNECTORS } from "@sylo/connectors/providers";
import { levelScopes, scopeSetId } from "@sylo/connectors/scopes";
import { describe, expect, test } from "vitest";
import type { AuthConfig, ComposioApi, Listing } from "./api.ts";
import { listingLine, makeLines, matchAuthConfigs, runSetup, setupReport, varLines } from "./setup.ts";

const ENTRIES = [...CONNECTORS.values()];
const NONE: Listing = { readable: true, count: 0 };

const managed = (toolkit: string, id: string, enabled = true, name = ""): AuthConfig => ({ id, toolkit, managed: true, enabled, name });
// Slack's level is held to a table of scopes, so its config is the one made under the level's name.
// ...and Composio shows what it asks for: the table in `user_scopes`, the bot's `scopes` empty.
const slack = (level: "read" | "act", shown: Partial<AuthConfig> = { userScopes: [...(levelScopes("slack", level) ?? [])] }): AuthConfig => ({
  ...managed("slack", `ac_slack_${level}`, true, `sylo-slack-${level}`),
  ...shown,
});
const SLACK_LEVELS = [slack("read"), slack("act")];
const EVERY = ENTRIES.flatMap((entry) =>
  entry.id === "slack" ? SLACK_LEVELS : [managed(entry.composio?.toolkit ?? "", `ac_${entry.id.replaceAll("-", "_")}`)],
);

describe("the setup check", () => {
  test("matches each connector to the one enabled auth config of its kind, and says what's wrong with the others", () => {
    const configs: AuthConfig[] = [
      managed("gmail", "ac_gmail1"),
      managed("notion", "ac_notion1", false),
      { id: "ac_todo_own", toolkit: "todoist", managed: false, enabled: true, name: "" },
      managed("github", "ac_gh1"),
      managed("github", "ac_gh2"),
      managed("googledrive", "ac drive"),
    ];
    const rows = new Map(matchAuthConfigs(ENTRIES, configs).map((row) => [row.connector, row]));
    expect(rows.size).toBe(13);
    expect(rows.get("gmail")).toEqual({ connector: "gmail", toolkit: "gmail", state: "ok", config: "ac_gmail1" });
    expect(rows.get("notion")?.state).toBe("disabled");
    expect(rows.get("todoist")?.state).toBe("not_managed");
    expect(rows.get("github")).toMatchObject({ state: "several", candidates: ["ac_gh1", "ac_gh2"] });
    // An id the edge would refuse as a var is no auth config at all.
    expect(rows.get("google-drive")?.state).toBe("missing");
    expect(rows.get("dropbox")?.state).toBe("missing");
  });

  test("finds a connector held to a table of scopes by its levels' own configs, never by the toolkit's", () => {
    const wide = managed("slack", "ac_slack_wide");
    const [none] = matchAuthConfigs(
      ENTRIES.filter((entry) => entry.id === "slack"),
      [wide],
    );
    expect(none).toMatchObject({ connector: "slack", state: "levels_missing", levelsMissing: ["read", "act"] });
    expect(makeLines([none ?? { connector: "", toolkit: "", state: "missing" }])).toEqual([
      `  sylo-slack-read  (slack, Composio's managed app)  credentials.user_scopes = ${levelScopes("slack", "read")?.join(",")}`,
      `  sylo-slack-act  (slack, Composio's managed app)  credentials.user_scopes = ${levelScopes("slack", "act")?.join(",")}`,
    ]);
    const made = managed("slack", "ac_slack_read", true, "sylo-slack-read");
    const [half] = matchAuthConfigs(
      ENTRIES.filter((entry) => entry.id === "slack"),
      [wide, made],
    );
    expect(half).toMatchObject({ state: "levels_missing", levelsMissing: ["act"] });
    const [ok] = matchAuthConfigs(
      ENTRIES.filter((entry) => entry.id === "slack"),
      [wide, ...SLACK_LEVELS],
    );
    expect(ok).toMatchObject({ state: "ok", levels: { read: "ac_slack_read", act: "ac_slack_act" } });
    // Composio shows a config's scopes only sometimes: when it does, a wide one is not taken for the level's.
    const slackRow = (...configs: AuthConfig[]) =>
      matchAuthConfigs(
        ENTRIES.filter((entry) => entry.id === "slack"),
        configs,
      )[0];
    const act = slack("act");
    expect(slackRow(slack("read", { userScopes: ["chat:write", "channels:read"] }), act)?.state).toBe("scopes_differ");
    expect(slackRow(slack("read", { userScopes: [...(levelScopes("slack", "read") ?? [])].reverse() }), act)?.state).toBe("ok");
  });

  test("never takes a level's scopes on a word: what Composio does not show, or shows in the bot's field, is not the table (review of #1895, cases A to C)", () => {
    const table = [...(levelScopes("slack", "read") ?? [])];
    const act = slack("act");
    const slackRow = (...configs: AuthConfig[]) =>
      matchAuthConfigs(
        ENTRIES.filter((entry) => entry.id === "slack"),
        configs,
      )[0];
    // A: the table in `scopes`, Slack's bot field, with `user_scopes` left at its default (which Composio does not show here)
    expect(slackRow(slack("read", { scopes: table }), act)?.state).toBe("scopes_differ");
    // B: made with no scopes at all, as the old runbook said: nothing is shown, so nothing is vouched for
    const none = slackRow(slack("read", {}), act);
    expect(none?.state).toBe("scopes_unseen");
    expect(varLines(ENTRIES, none === undefined ? [] : [none])).toEqual([]);
    // C: `user_scopes` is the table, and a bot's `scopes` ask for more
    expect(slackRow(slack("read", { userScopes: table, scopes: ["chat:write"] }), act)?.state).toBe("scopes_differ");
    // D: `user_scopes` with a write scope added
    expect(slackRow(slack("read", { userScopes: [...table, "chat:write"] }), act)?.state).toBe("scopes_differ");
    // a level the project shows right does not make up for one it does not show
    expect(slackRow(slack("read"), slack("act", {}))?.state).toBe("scopes_unseen");
  });

  test("prints a held connector's auth config at each level with the fingerprint of its scopes", () => {
    const slackEntry = ENTRIES.filter((entry) => entry.id === "slack");
    const rows = matchAuthConfigs(slackEntry, SLACK_LEVELS);
    expect(varLines(slackEntry, rows)).toEqual([
      '"CONNECTOR_SLACK": "composio",',
      '"COMPOSIO_AUTH_SLACK_READ": "ac_slack_read",',
      `"COMPOSIO_SCOPES_SLACK_READ": "${scopeSetId(levelScopes("slack", "read") ?? [])}",`,
      '"COMPOSIO_AUTH_SLACK_ACT": "ac_slack_act",',
      `"COMPOSIO_SCOPES_SLACK_ACT": "${scopeSetId(levelScopes("slack", "act") ?? [])}",`,
    ]);
  });

  test("prints the backend and every level's auth config of each ready connector, as wrangler.jsonc lines", () => {
    const rows = matchAuthConfigs(ENTRIES, [managed("gmail", "ac_gmail1"), managed("notion", "ac_notion1")]);
    expect(varLines(ENTRIES, rows)).toEqual([
      '"CONNECTOR_GMAIL": "composio",',
      '"COMPOSIO_AUTH_GMAIL_READ": "ac_gmail1",',
      '"COMPOSIO_AUTH_GMAIL_DRAFT": "ac_gmail1",',
      '"COMPOSIO_AUTH_GMAIL_ACT": "ac_gmail1",',
      '"CONNECTOR_NOTION": "composio",',
      '"COMPOSIO_AUTH_NOTION_READ": "ac_notion1",',
      '"COMPOSIO_AUTH_NOTION_DRAFT": "ac_notion1",',
    ]);
    const all = varLines(ENTRIES, matchAuthConfigs(ENTRIES, EVERY));
    expect(all.filter((line) => line.startsWith('"CONNECTOR_'))).toHaveLength(13);
    expect(all).toContain('"COMPOSIO_AUTH_GOOGLE_CALENDAR_ACT": "ac_google_calendar",');
  });

  test("is clean only with all thirteen ready and no trigger or webhook subscription", () => {
    const ready = matchAuthConfigs(ENTRIES, EVERY);
    expect(setupReport(ENTRIES, ready, NONE, NONE).problems).toBe(false);
    expect(setupReport(ENTRIES, ready, { readable: true, count: 2 }, NONE).problems).toBe(true);
    expect(setupReport(ENTRIES, ready, NONE, { readable: true, count: 1 }).problems).toBe(true);
    expect(setupReport(ENTRIES, matchAuthConfigs(ENTRIES, EVERY.slice(1)), NONE, NONE).problems).toBe(true);
    // What the key can't read is said, not counted as found.
    const unread = setupReport(ENTRIES, ready, { readable: false, status: 403 }, { readable: false, status: 403 });
    expect(unread.problems).toBe(false);
    expect(unread.text).toContain("Triggers: not checked, this key can't read them (HTTP 403)");
  });

  test("says each listing in a line", () => {
    expect(listingLine("Triggers", NONE)).toBe("Triggers: none");
    expect(listingLine("Triggers", { readable: true, count: 3 })).toBe("Triggers: 3, which must be removed: Sylo uses none");
    expect(listingLine("Webhook subscriptions", new Error("listing /webhook_subscriptions: Composio answered 500"))).toBe(
      "Webhook subscriptions: not checked, listing /webhook_subscriptions: Composio answered 500",
    );
  });

  test("reads the auth configs and both listings, and nothing else", async () => {
    const asked: string[] = [];
    const api: ComposioApi = {
      authConfigs: async () => {
        asked.push("auth_configs");
        return [managed("gmail", "ac_gmail1")];
      },
      count: async (path) => {
        asked.push(path);
        return path.startsWith("/trigger") ? { readable: false, status: 403 } : NONE;
      },
      accounts: async () => {
        throw new Error("not asked");
      },
      execute: async () => {
        throw new Error("not asked");
      },
      proxyGet: async () => {
        throw new Error("not asked");
      },
      deleteAccount: async () => {
        throw new Error("not asked");
      },
    };
    const report = await runSetup(api, ENTRIES);
    expect(asked.sort()).toEqual(["/trigger_instances/active", "/webhook_subscriptions", "auth_configs"]);
    expect(report.text).toContain("Auth configs: 1 of 13 connectors ready");
    expect(report.text).toContain('        "COMPOSIO_AUTH_GMAIL_ACT": "ac_gmail1",');
    expect(report.text).toContain("Webhook subscriptions: none");
  });
});
