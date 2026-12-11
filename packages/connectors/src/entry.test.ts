// The connector table's entries: each passes the spec's check against the recorded list of Composio's managed apps, which pins every binding's
// version, classes every tool within the binding's levels, and asks for a managed app only where Composio has one; Gmail's is the spec's own.
import { readFileSync } from "node:fs";
import { parseVectorFile, VectorFields, type VectorValue, vectorFilePath } from "@sylo/vectors/vectors";
import { describe, expect, test } from "vitest";
import { OWNED_READ_TOOLKITS, ownedReads } from "./allowlist/owned-reads.ts";
import { backendSettingName, backendsOf, type ConnectorEntry, checkConnector, chooseBackend, composioAuthSettingName, nativeEntry } from "./entry.ts";
import {
  CONNECTORS,
  connectorFor,
  connectorsServing,
  DROPBOX_CONNECTOR,
  GITHUB_CONNECTOR,
  GMAIL,
  GMAIL_CONNECTOR,
  GOOGLE_CALENDAR_CONNECTOR,
  GOOGLE_DOCS_CONNECTOR,
  GOOGLE_DRIVE_CONNECTOR,
  GOOGLE_SHEETS_CONNECTOR,
  GOOGLE_TASKS_CONNECTOR,
  NOTION_CONNECTOR,
  ONEDRIVE_CONNECTOR,
  OUTLOOK_CONNECTOR,
  PROVIDERS,
  providerFor,
  SLACK_CONNECTOR,
  TODOIST_CONNECTOR,
} from "./providers.ts";
import { ENFORCED } from "./scopes.ts";
import { FAKE_CONNECTOR, FAKE_PROVIDER } from "./testing.ts";

const repoRoot = new URL("../../../", import.meta.url);
const file = parseVectorFile(readFileSync(new URL(vectorFilePath("connectors", 1), repoRoot), "utf8"), "connectors", 1);
/** Composio's toolkits with a managed OAuth app, as recorded by hand from its docs: refreshed before a binding changes, never on a timer. */
const recorded = JSON.parse(readFileSync(new URL("./allowlist/composio-managed.json", import.meta.url), "utf8")) as { readonly managed: string[] };

interface RecordedTool {
  readonly versions: readonly string[];
  readonly readOnly: boolean;
  readonly destructive: boolean;
}

/** The tools the entries list, as Composio's tool listing gave them by hand: the versions each exists at, and its read-only and destructive hints. */
const tools = JSON.parse(readFileSync(new URL("./allowlist/composio-tools.json", import.meta.url), "utf8")) as {
  readonly toolkits: Readonly<
    Record<string, { readonly version: string; readonly managed: readonly string[]; readonly tools: Readonly<Record<string, RecordedTool>> }>
  >;
};

/** Words in a tool's name that say it changes something. */
const WRITES = new Set([
  "SEND",
  "POST",
  "DELETE",
  "CREATE",
  "UPDATE",
  "ADD",
  "REMOVE",
  "JOIN",
  "ARCHIVE",
  "INVITE",
  "SET",
  "MARK",
  "OPEN",
  "START",
  "END",
  "UPLOAD",
  "PIN",
  "SCHEDULE",
  "KICK",
  "LEAVE",
  "RENAME",
  "EDIT",
  "REACT",
  "CLOSE",
  "UNARCHIVE",
  "UNPIN",
  "SHARE",
  "PUBLISH",
  "COMPLETE",
  "REGISTER",
  "REVOKE",
  "DISABLE",
  "ENABLE",
]);

function data(entry: ConnectorEntry): unknown {
  const { native, ...rest } = entry;
  const definition = native === undefined ? {} : { native: (({ account: _, ...members }) => members)(native) };
  return JSON.parse(JSON.stringify({ ...rest, ...definition }));
}

function plain(value: VectorValue): unknown {
  if (value instanceof VectorFields) {
    return Object.fromEntries(value.names().map((name) => [name, plain(value.get(name))]));
  }
  return Array.isArray(value) ? value.map(plain) : value;
}

describe("the connector table", () => {
  test.for([...CONNECTORS.values(), FAKE_CONNECTOR].map((entry) => [entry.id, entry] as const))("%s passes the spec's check", ([, entry]) => {
    expect(checkConnector(data(entry), recorded.managed)).toEqual({ ok: true });
  });

  test.for([
    ["check-connector-gmail", GMAIL_CONNECTOR],
    ["check-connector-google-calendar", GOOGLE_CALENDAR_CONNECTOR],
    ["check-connector-outlook", OUTLOOK_CONNECTOR],
    ["check-connector-notion", NOTION_CONNECTOR],
    ["check-connector-todoist", TODOIST_CONNECTOR],
    ["check-connector-github", GITHUB_CONNECTOR],
    ["check-connector-google-drive", GOOGLE_DRIVE_CONNECTOR],
    ["check-connector-google-docs", GOOGLE_DOCS_CONNECTOR],
    ["check-connector-google-sheets", GOOGLE_SHEETS_CONNECTOR],
    ["check-connector-google-tasks", GOOGLE_TASKS_CONNECTOR],
    ["check-connector-onedrive", ONEDRIVE_CONNECTOR],
    ["check-connector-dropbox", DROPBOX_CONNECTOR],
    ["check-connector-slack", SLACK_CONNECTOR],
  ] as const)("holds the entry of %s exactly as the spec gives it", ([id, entry]) => {
    const example = file.cases.find((vector) => vector.id === id);
    expect(example).toBeDefined();
    expect(data(entry)).toEqual(plain(example?.inputs.get("entry") ?? null));
  });

  test("has Gmail through both backends, its native definition the provider table's", () => {
    expect(backendsOf(GMAIL_CONNECTOR)).toEqual(["native", "composio"]);
    expect(connectorFor("gmail")).toBe(GMAIL_CONNECTOR);
    expect(providerFor("gmail")).toBe(GMAIL);
    expect(connectorsServing("mail")).toEqual([GMAIL_CONNECTOR, OUTLOOK_CONNECTOR]);
    expect(connectorFor("toString")).toBeUndefined();
    expect([...PROVIDERS.keys()]).toEqual([...CONNECTORS.values()].filter((entry) => entry.native !== undefined).map((entry) => entry.id));
  });

  test("offers every connector bound to Composio a read level and a level that writes, Slack included", () => {
    for (const entry of CONNECTORS.values()) {
      const levels = entry.composio?.levels ?? [];
      if (entry.composio !== undefined) {
        expect(levels[0], entry.id).toBe("read");
        expect(levels.length, `${entry.id} offers a level that writes`).toBeGreaterThan(1);
      }
    }
  });

  test("has Google Calendar and Outlook on both backends, Outlook serving mail and calendar with one connection", () => {
    expect(backendsOf(GOOGLE_CALENDAR_CONNECTOR)).toEqual(["native", "composio"]);
    expect(backendsOf(OUTLOOK_CONNECTOR)).toEqual(["native", "composio"]);
    expect(connectorsServing("calendar")).toEqual([GOOGLE_CALENDAR_CONNECTOR, OUTLOOK_CONNECTOR]);
    expect(providerFor("outlook")).toBe(OUTLOOK_CONNECTOR.native);
    expect(providerFor("google-calendar")).toBe(GOOGLE_CALENDAR_CONNECTOR.native);
    // An unset setting means our own client wherever the entry has one, which is why every deployed environment names a backend (rule 101).
    expect(chooseBackend(backendsOf(OUTLOOK_CONNECTOR), undefined)).toBe("native");
    expect(chooseBackend(backendsOf(OUTLOOK_CONNECTOR), "composio")).toBe("composio");
    expect(backendSettingName(GOOGLE_CALENDAR_CONNECTOR.id)).toBe("CONNECTOR_GOOGLE_CALENDAR");
    expect(composioAuthSettingName(GOOGLE_CALENDAR_CONNECTOR.id, "act")).toBe("COMPOSIO_AUTH_GOOGLE_CALENDAR_ACT");
  });

  test("keeps Google Calendar's and Gmail's grant in one family and Outlook's alone", () => {
    expect(GOOGLE_CALENDAR_CONNECTOR.native?.family).toBe("google");
    expect(PROVIDERS.get("gmail")?.family).toBe("google");
    expect(OUTLOOK_CONNECTOR.native?.family).toBeUndefined();
  });

  test("records toolkits as Composio's API writes them, Spotify among those without a managed app", () => {
    expect(recorded.managed.every((toolkit) => /^[a-z][a-z0-9_]*$/.test(toolkit))).toBe(true);
    expect(recorded.managed).toEqual(expect.arrayContaining(["gmail", "googlecalendar", "outlook"]));
    expect(recorded.managed).not.toContain("spotify");
  });

  test("refuses a managed binding for a toolkit without a managed app, as a Spotify entry would be", () => {
    const composio = GMAIL_CONNECTOR.composio;
    expect(composio).toBeDefined();
    if (composio === undefined) {
      return;
    }
    const spotify = { id: "spotify", name: "Spotify", serves: ["app"], composio: { ...composio, toolkit: "spotify" } };
    expect(checkConnector(data(spotify), recorded.managed)).toEqual({ ok: false, code: "managed_unavailable" });
    expect(checkConnector(data({ ...spotify, composio: { ...spotify.composio, auth: "own" } }), recorded.managed)).toEqual({ ok: true });
  });

  test("makes a native-only entry from a definition", () => {
    const entry = nativeEntry(FAKE_PROVIDER);
    expect(entry).toEqual({ id: FAKE_PROVIDER.id, name: FAKE_PROVIDER.name, serves: FAKE_PROVIDER.namespaces, native: FAKE_PROVIDER });
    expect(backendsOf(entry)).toEqual(["native"]);
    expect(checkConnector(data(entry), [])).toEqual({ ok: true });
  });
});

describe("the app connectors' tools", () => {
  const apps = [...CONNECTORS.values()].filter((entry) => entry.composio?.via.kind === "tools");

  test("are the launch apps, through Composio alone, serving sylo app", () => {
    expect(apps.map((entry) => entry.id)).toEqual([
      "notion",
      "todoist",
      "github",
      "google-drive",
      "google-docs",
      "google-sheets",
      "google-tasks",
      "onedrive",
      "dropbox",
      "slack",
    ]);
    expect(connectorsServing("app")).toEqual(apps);
    // Notion has its own hosted server beside Composio's app (rule 111); the others are Composio's alone.
    expect(apps.filter((entry) => backendsOf(entry).join() === "composio").map((entry) => entry.id)).toEqual(
      apps.map((entry) => entry.id).filter((id) => id !== "notion"),
    );
    expect(backendsOf(NOTION_CONNECTOR)).toEqual(["native", "composio"]);
  });

  test.for(apps.map((entry) => [entry.id, entry] as const))("%s pins the version Composio lists its toolkit and each of its tools at", ([, entry]) => {
    const binding = entry.composio;
    const kit = binding === undefined ? undefined : tools.toolkits[binding.toolkit];
    expect(kit?.version).toBe(binding?.version);
    for (const tool of binding?.via.kind === "tools" ? binding.via.tools : []) {
      expect(kit?.tools[tool.tool]?.versions, tool.name).toContain(binding?.version);
    }
  });

  test.for(apps.map((entry) => [entry.id, entry] as const))("%s classes no destructive tool below act, and only a read-only tool read", ([, entry]) => {
    const binding = entry.composio;
    for (const tool of binding?.via.kind === "tools" ? binding.via.tools : []) {
      const hints = tools.toolkits[binding?.toolkit ?? ""]?.tools[tool.tool];
      expect(hints, tool.name).toBeDefined();
      if (hints?.destructive === true) {
        expect([tool.name, tool.class, tool.kind]).toEqual([tool.name, "act", "delete"]);
      }
      if (hints?.readOnly !== true) {
        expect([tool.name, tool.class]).not.toEqual([tool.name, "read"]);
      }
    }
  });

  // Rule 117: where a toolkit's token can hold more than its connection's level, the read class is Sylo's own list at the pinned version, not the provider's hint.
  test.for(apps.filter((entry) => ENFORCED.has(entry.id)).map((entry) => [entry.id, entry] as const))(
    "%s, whose token can be wider than its level, has a Sylo-owned list of reads at the pinned version, recorded as the listing gave them",
    ([, entry]) => {
      const binding = entry.composio;
      const owned = ownedReads(binding?.toolkit ?? "", binding?.version ?? "");
      expect(owned?.size ?? 0).toBeGreaterThan(0);
      const kit = tools.toolkits[binding?.toolkit ?? ""];
      expect([...(owned ?? [])].sort()).toEqual(Object.keys(kit?.tools ?? {}).sort());
      for (const slug of owned ?? []) {
        expect(kit?.tools[slug]?.versions, slug).toContain(binding?.version);
        expect([slug, kit?.tools[slug]?.readOnly, kit?.tools[slug]?.destructive]).toEqual([slug, true, false]);
        // a name that says it changes something is not a read, whatever else it does
        expect(
          slug.split("_").filter((word) => WRITES.has(word)),
          slug,
        ).toEqual([]);
      }
      expect(ownedReads(binding?.toolkit ?? "", "another-version")?.size).toBe(0);
    },
  );

  test("a list of owned reads is held only for a toolkit some connector binds, at the version that connector pins", () => {
    for (const [toolkit, list] of Object.entries(OWNED_READ_TOOLKITS)) {
      const binding = apps.map((entry) => entry.composio).find((each) => each?.toolkit === toolkit);
      expect(binding?.version, toolkit).toBe(list.version);
    }
  });

  test.for(apps.map((entry) => [entry.id, entry] as const))("%s asks for Composio's managed app only where its toolkit has an OAuth one", ([, entry]) => {
    const kit = tools.toolkits[entry.composio?.toolkit ?? ""];
    expect(entry.composio?.auth).toBe("managed");
    expect(kit?.managed).toContain("OAUTH2");
    expect(recorded.managed).toContain(entry.composio?.toolkit);
  });

  test("names each tool after its connector, maps it with a mapper of its own name, and gives an act tool its kind", () => {
    for (const entry of apps) {
      const listed = entry.composio?.via.kind === "tools" ? entry.composio.via.tools : [];
      for (const tool of listed) {
        expect(tool.name.startsWith(`${entry.id}.`)).toBe(true);
        expect(tool.output.startsWith(`${tool.name}@`)).toBe(true);
        expect(tool.class === "act").toBe(tool.kind !== undefined);
      }
    }
    expect(GITHUB_CONNECTOR.composio?.via.kind === "tools" && GITHUB_CONNECTOR.composio.via.tools.filter((tool) => tool.kind === "app").length).toBe(2);
  });
});

describe("the backend of new connections", () => {
  test("keeps to our own client while unset, and takes only a backend's exact name", () => {
    expect(chooseBackend(["native", "composio"], undefined)).toBe("native");
    expect(chooseBackend(["native", "composio"], "composio")).toBe("composio");
    expect(chooseBackend(["native"], "composio")).toBe("off");
    expect(chooseBackend(["composio"], undefined)).toBe("off");
    expect(chooseBackend(["native", "composio"], " composio")).toBe("off");
  });

  test("is named after the connector, as its client's settings are", () => {
    expect(backendSettingName("gmail")).toBe("CONNECTOR_GMAIL");
    expect(backendSettingName("example-mail")).toBe("CONNECTOR_EXAMPLE_MAIL");
    expect(composioAuthSettingName("example-mail", "draft")).toBe("COMPOSIO_AUTH_EXAMPLE_MAIL_DRAFT");
  });
});

describe("Notion's own server (rules 110 to 115)", () => {
  const notion = NOTION_CONNECTOR;

  test("is a public client with PKCE and no secret to hold, offering read and read-and-write on the one scope Notion has: the level is ours to keep to", () => {
    expect(notion.native).toMatchObject({
      client: "public",
      pkce: true,
      refresh: "rotating",
      scopes: { read: ["default"], draft: ["default"] },
      api: ["https://mcp.notion.com"],
    });
    expect(Object.keys(notion.native?.scopes ?? {})).toEqual(["read", "draft"]);
    expect(chooseBackend(backendsOf(notion), undefined)).toBe("native");
    expect(chooseBackend(backendsOf(notion), "composio")).toBe("composio");
  });

  test("lists its MCP tools under the names the Composio tools of the same jobs have, each of a level the definition offers, and Notion's comment beside them", () => {
    const composio = notion.composio?.via.kind === "tools" ? notion.composio.via.tools.map((tool) => tool.name) : [];
    expect(notion.mcp?.tools.map((tool) => [tool.name, tool.class])).toEqual([
      ["notion.search", "read"],
      ["notion.read-page", "read"],
      ["notion.children", "read"],
      ["notion.add-page", "draft"],
      ["notion.add-row", "draft"],
      ["notion.append", "draft"],
      ["notion.update-page", "draft"],
      ["notion.comment", "draft"],
    ]);
    // Composio's Notion has no comment tool in this version: only the server comments.
    for (const tool of (notion.mcp?.tools ?? []).filter((each) => each.name !== "notion.comment")) {
      expect(composio).toContain(tool.name);
    }
    expect(composio).not.toContain("notion.comment");
    // Nothing that deletes, moves or shares is reachable: the server's other tools are not in the list.
    expect(notion.mcp?.tools.map((tool) => tool.tool).sort()).toEqual(
      [
        "notion-create-comment",
        "notion-create-pages",
        "notion-create-pages",
        "notion-fetch",
        "notion-fetch",
        "notion-search",
        "notion-update-page",
        "notion-update-page",
      ].sort(),
    );
    expect(notion.supersedes).toBe("composio");
  });

  test.for([
    ["an endpoint on another origin", { mcp: { ...notion.mcp, endpoint: "https://elsewhere.example.com/mcp" } }],
    [
      "a tool of a level the definition doesn't offer",
      { mcp: { ...notion.mcp, tools: [{ name: "notion.act-page", tool: "notion-delete-pages", class: "act" }] } },
    ],
    ["a tool named after another connector", { mcp: { ...notion.mcp, tools: [{ name: "other.search", tool: "notion-search", class: "read" }] } }],
    ["a tool named <id>.permissions", { mcp: { ...notion.mcp, tools: [{ name: "notion.permissions", tool: "notion-search", class: "read" }] } }],
    ["a version that isn't a date and a number", { mcp: { ...notion.mcp, version: "latest" } }],
    ["no native definition", { native: undefined, supersedes: undefined }],
    ["a supersedes without Composio", { composio: undefined }],
  ] as const)("refuses %s", ([, change]) => {
    expect(checkConnector({ ...(data(notion) as object), ...change }, recorded.managed)).toEqual({ ok: false, code: "invalid_connector" });
  });
});
