#!/usr/bin/env node
// Records the app catalogue Settings → Connectors lists past the connectors this build connects itself: every Composio toolkit, as one short row,
// merged into a few groups. A copy recorded by hand, never fetched at run time (a person's app asks Composio nothing).
//
//   curl -H "x-api-key: $COMPOSIO_API_KEY" "https://backend.composio.dev/api/v3.1/toolkits?limit=1000[&cursor=...]" > page-N.json   (every page)
//   node scripts/record-composio-catalogue.mjs page-1.json page-2.json page-3.json
//
// Writes packages/connectors/src/catalogue-rows.ts: [slug, name, host, group, access, version] a toolkit, where `access` is how a person
// signs in to it through Composio: m (Composio's own OAuth app), d (dynamic client registration, an MCP server's), k (a key the person pastes) or o (an OAuth app
// of ours, set up at Composio). `version` is the toolkit version current when recorded (meta.version); a toolkit with none is recorded as o, because a
// binding never goes without a version. Refuses a file where a row's connector id (the slug with _ written -) is a curated id, starts with x- (custom
// connectors' prefix) or repeats.
import { readFileSync, writeFileSync } from "node:fs";

const OUT = new URL("../packages/connectors/src/catalogue-rows.ts", import.meta.url);

// The connectors this build connects with its own entries; they are listed above the rest, so not again here.
const CURATED = new Set([
  "gmail",
  "googlecalendar",
  "outlook",
  "notion",
  "todoist",
  "github",
  "googledrive",
  "googledocs",
  "googlesheets",
  "googletasks",
  "onedrive",
  "dropbox",
  "slack",
]);

// A Composio category, to one of the short groups; the first of a toolkit's categories that maps decides, so its order is the toolkit's own.
const GROUPS = {
  mail: ["email", "calendar", "scheduling & booking", "transactional email"],
  chat: [
    "communication",
    "team chat",
    "team collaboration",
    "phone & sms",
    "video conferencing",
    "notifications",
    "webinars",
    "call tracking",
    "ai meeting assistants",
  ],
  notes: [
    "productivity",
    "notes",
    "documents",
    "documents & ocr",
    "content & files",
    "file management & storage",
    "spreadsheets",
    "bookmark managers",
    "forms & surveys",
    "signatures",
    "ai document extraction",
  ],
  work: ["project management", "task management", "product management", "time tracking software"],
  dev: [
    "developer tools",
    "databases",
    "server monitoring",
    "it operations",
    "security & identity tools",
    "ai safety compliance detection",
    "app builder",
    "website & app building",
  ],
  sales: ["crm", "sales & crm", "contact management", "ai sales tools", "people & contact data", "company data"],
  marketing: [
    "marketing",
    "marketing automation",
    "social media marketing",
    "social media accounts",
    "ads & conversion",
    "email newsletters",
    "seo & ai visibility",
    "social & creator data",
    "reviews",
    "customer appreciation",
  ],
  money: ["accounting", "payment processing", "fundraising", "taxes", "proposal & invoice management", "market data"],
  shop: ["ecommerce", "commerce", "website builders"],
  people: ["customer support", "support", "hr talent & recruitment", "human resources", "education", "online courses"],
  data: ["analytics", "business intelligence", "dashboards", "ai web scraping", "web scraping & browser", "web search & research", "legal & public records"],
  ai: ["artificial intelligence", "ai agents", "ai content generation", "ai models", "ai chatbots", "ai assistants"],
  media: ["images & design", "video & audio", "audio & speech", "transcription", "media generation", "video generation"],
  life: ["news & lifestyle", "lifestyle & entertainment", "places & weather", "fitness", "gaming", "internet of things", "event management"],
};
const GROUP_OF = new Map(Object.entries(GROUPS).flatMap(([group, names]) => names.map((name) => [name, group])));
const RANK = { m: 0, d: 1, k: 2, o: 3 };

const accessOf = (item) => {
  const schemes = new Set(item.auth_schemes);
  if (item.composio_managed_auth_schemes.length > 0) {
    return "m";
  }
  if (schemes.has("DCR_OAUTH")) {
    return "d";
  }
  if ([...schemes].some((scheme) => ["API_KEY", "BEARER_TOKEN", "BASIC"].includes(scheme))) {
    return "k";
  }
  return "o";
};
const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^(?:www|mcp|api)\./, "");
  } catch {
    return "";
  }
};

const items = process.argv.slice(2).flatMap((file) => JSON.parse(readFileSync(file, "utf8")).items);
const best = new Map();
for (const item of items) {
  if (item.no_auth || item.is_local_toolkit || CURATED.has(item.slug) || !/^[a-z][a-z0-9_]*$/.test(item.slug)) {
    continue;
  }
  // an MCP server's toolkit and the API's of one app are one row: the one a person can sign in to most easily
  const base = item.slug.replace(/_mcp$/, "");
  const access = accessOf(item);
  const have = best.get(base);
  if (have && RANK[have.access] <= RANK[access]) {
    continue;
  }
  const group = item.meta.categories.map((category) => GROUP_OF.get(category.name)).find(Boolean) ?? "more";
  const version = typeof item.meta.version === "string" && /^[A-Za-z0-9_.-]{1,32}$/.test(item.meta.version) ? item.meta.version : "";
  best.set(base, {
    slug: item.slug,
    name: item.name.replace(/\s+MCP$/i, ""),
    host: hostOf(item.meta.app_url),
    group,
    access: version === "" ? "o" : access,
    version,
  });
}
// Composio lists the well known first, and that order is kept
// A toolkit whose id would start with custom connectors' prefix (x_mcp) is left out: its name could stand in for a custom server's. So is one whose id
// is longer than a connection record's provider name allows.
const rows = [...best.values()].filter((row) => {
  const left = row.slug.startsWith("x_") || row.slug.length > 32;
  if (left) {
    process.stderr.write(`left out ${row.slug}: its connector id starts with x- or is longer than a record's provider name (32)\n`);
  }
  return !left;
});
const seen = new Set();
for (const row of rows) {
  const id = row.slug.replaceAll("_", "-");
  if (
    id.length < 2 ||
    id.length > 32 ||
    id.startsWith("x-") ||
    CURATED.has(row.slug) ||
    [...CURATED].some((curated) => curated.replaceAll("_", "-") === id) ||
    seen.has(id)
  ) {
    throw new Error(`the connector id ${id} of toolkit ${row.slug} is a curated id, custom's prefix, a repeat or the wrong length (2 to 32)`);
  }
  seen.add(id);
}
const recorded = JSON.stringify(rows.map((row) => [row.slug, row.name, row.host, row.group, row.access, row.version]));
writeFileSync(
  OUT,
  `// biome-ignore-all lint/security/noSecrets: names of third-party apps, which only look random.\n// Recorded by scripts/record-composio-catalogue.mjs; never edited by hand. A row is [slug, name, host, group, access, version].\nexport const RECORDED: readonly (readonly string[])[] = ${recorded};\n`,
);
process.stdout.write(`${rows.length} toolkits\n`);
