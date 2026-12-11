/**
 * A scripted pod for `/apps/a-usage?fixture=usage`: the usage example of the bundle standard (packages/bundle/examples/usage) served as an installed app, with grants that start empty
 * so the sheet comes first, and a Mac that answers `host.fetch` with three HyperRouter accounts. A dev and staging launch for looking at the screen without a pod; the build flag keeps
 * it out of every store build. `fixture.test.ts` holds the files equal to the example's.
 */
import type { AppGrantsFrame, AppSecretsFrame } from "@sylo/protocol/client/frames";
import type { PodAppEvent } from "@/core/chat/store";
import { podFilesHash } from "@/features/apps-host/bundle";
import type { PodChat } from "./use-pod-app";
import type { PodInfoChat } from "./use-pod-info";

/** The example's manifest, written as an object so the page's text carries no quoted key that the icon scan of the web font would read as a name. */
const USAGE_MANIFEST = {
  sylo: 1,
  kind: "app",
  id: "usage",
  version: 1,
  title: "Usage",
  subtitle: "Claude and Codex limits at a glance",
  description: "Reads HyperRouter on your Mac and shows each account's 5-hour and 7-day use and when it resets.",
  by: "Your Sylo",
  can: ["Read HyperRouter's status from your Mac", "Show use and resets per account"],
  cannot: ["Sign in to any account", "Change HyperRouter's settings", "Send anything anywhere"],
  app: {
    view: "view/index.html",
    place: "tab",
    glyph: "gauge",
    capabilities: [{ api: "host.fetch", why: "Read http://127.0.0.1:4317/api/profiles on your Mac" }],
    actions: { read: { says: "Each account's 5-hour and 7-day use and when it resets, as the screen shows it.", kind: "read" } },
    server: { entry: "server/index.js", functions: ["read"] },
  },
};

/**
 * `?fixture=keys`: the same app as the direct-usage example of the bundle standard declares it, with the keys it uses and a Drive grant limited to folders, so the Keys sheet and the
 * detail page have something to show. The files are the usage example's; only the manifest differs.
 */
const KEYS_MANIFEST = {
  ...USAGE_MANIFEST,
  by: "Your Sylo",
  app: {
    view: "view/index.html",
    place: "tab",
    glyph: "gauge",
    capabilities: [
      {
        api: "net",
        why: "Read usage from two providers",
        origins: ["https://usage.example.com", "https://console.example.com", "https://chat.example.com", "https://auth.example.com"],
      },
      { api: "drive.read", why: "Read the statements you keep in Drive" },
      { api: "memory.read", why: "Know which plans you use" },
      { api: "files", why: "Keep a picture of the week" },
      { api: "background", why: "Refresh the week's picture every half hour" },
    ],
    server: { entry: "server/index.js", functions: ["read"], schedule: [{ run: "read", every: "30m" }] },
    secrets: [
      {
        name: "claude",
        label: "Claude sign-in",
        json: true,
        body: true,
        origins: ["https://console.example.com", "https://usage.example.com"],
        help: "Paste the contents of ~/.claude/.credentials.json from any computer you use Claude Code on.",
      },
      {
        name: "codex",
        label: "ChatGPT sign-in",
        json: true,
        body: true,
        origins: ["https://auth.openai.com", "https://chatgpt.com"],
        help: "Paste the contents of ~/.codex/auth.json.",
      },
    ],
  },
};

const SERVER_TEXT =
  '// The action Sylo reads in chat: the same picked fields the screen draws, from HyperRouter on the person\'s Mac.\nconst PICK = [\n  "profiles[].name",\n  "profiles[].plan",\n  "profiles[].state",\n  "profiles[].enabled",\n  "profiles[].usage_5h_percent",\n  "profiles[].usage_5h_resets_at",\n  "profiles[].usage_7d_percent",\n  "profiles[].usage_7d_resets_at",\n];\n\nexport async function read(_args, sylo) {\n  const reply = await sylo.call("host.fetch", { url: "http://127.0.0.1:4317/api/profiles", pick: PICK });\n  return reply && reply.status === 200 ? reply.body : { error: "HyperRouter did not answer", status: reply ? reply.status : 0 };\n}\n';

export const USAGE_FILES_TEXT: Readonly<Record<string, string>> = {
  "sylo.json": JSON.stringify(USAGE_MANIFEST),
  "server/index.js": SERVER_TEXT,
  "view/index.html":
    '<!doctype html>\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<style>\n  :root { color-scheme: light dark; --ink: #1c1c1e; --soft: #6b6b73; --line: #e6e6ec; --track: #ececf2; --ok: #2f9e6b; --warn: #d98a1f; --bad: #d4453b; --bg: #fff; --card: #f7f7fb; }\n  @media (prefers-color-scheme: dark) { :root { --ink: #f2f2f7; --soft: #9a9aa3; --line: #2c2c31; --track: #2a2a31; --ok: #4cc38a; --warn: #f0a63a; --bad: #f2695e; --bg: #000; --card: #121216; } }\n  body { margin: 0; padding: 16px 16px 32px; font: 15px/1.35 -apple-system, system-ui, sans-serif; color: var(--ink); background: var(--bg); }\n  h1 { font-size: 22px; margin: 4px 0 2px; }\n  .sub { color: var(--soft); font-size: 13px; margin-bottom: 14px; }\n  .card { background: var(--card); border-radius: 16px; padding: 14px; margin-bottom: 10px; box-shadow: inset 0 0 0 1px var(--line); }\n  .top { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; margin-bottom: 8px; }\n  .name { font-weight: 600; overflow-wrap: anywhere; }\n  .tag { color: var(--soft); font-size: 12px; white-space: nowrap; }\n  .meter { margin-top: 8px; }\n  .meter .row { display: flex; justify-content: space-between; font-size: 12px; color: var(--soft); margin-bottom: 4px; }\n  .bar { height: 8px; border-radius: 4px; background: var(--track); overflow: hidden; }\n  .fill { height: 100%; border-radius: 4px; background: var(--ok); }\n  .none { color: var(--soft); font-size: 12px; margin-top: 8px; }\n  .error { padding: 18px; border-radius: 16px; background: var(--card); box-shadow: inset 0 0 0 1px var(--bad); }\n  .error b { color: var(--bad); }\n  button { font: inherit; margin-top: 10px; padding: 8px 14px; border-radius: 12px; border: 1px solid var(--line); background: transparent; color: inherit; }\n</style>\n<h1>Usage</h1>\n<div class="sub" id="stamp">Asking your Mac...</div>\n<div id="out"></div>\n<script>\n  const URL = "http://127.0.0.1:4317/api/profiles";\n  const PICK = ["profiles[].name", "profiles[].plan", "profiles[].state", "profiles[].enabled", "profiles[].usage_5h_percent", "profiles[].usage_5h_resets_at", "profiles[].usage_7d_percent", "profiles[].usage_7d_resets_at"];\n  const out = document.getElementById("out");\n  const stamp = document.getElementById("stamp");\n  const tone = (p) => (p >= 95 ? "var(--bad)" : p >= 75 ? "var(--warn)" : "var(--ok)");\n  function resets(iso) {\n    const ms = Date.parse(iso) - Date.now();\n    if (!Number.isFinite(ms)) return "";\n    if (ms <= 0) return "resetting";\n    const mins = Math.round(ms / 60000);\n    if (mins < 60) return "resets in " + mins + " min";\n    const hours = Math.floor(mins / 60);\n    return hours < 48 ? "resets in " + hours + " h " + (mins % 60) + " min" : "resets in " + Math.round(hours / 24) + " days";\n  }\n  function meter(label, percent, at) {\n    const box = document.createElement("div");\n    box.className = "meter";\n    if (typeof percent !== "number") {\n      box.className = "none";\n      box.textContent = label + ": no reading";\n      return box;\n    }\n    const head = document.createElement("div");\n    head.className = "row";\n    const left = document.createElement("span");\n    left.textContent = label + " " + Math.round(percent) + "%";\n    const right = document.createElement("span");\n    right.textContent = resets(at);\n    head.append(left, right);\n    const bar = document.createElement("div");\n    bar.className = "bar";\n    const fill = document.createElement("div");\n    fill.className = "fill";\n    fill.style.width = Math.max(0, Math.min(100, percent)) + "%";\n    fill.style.background = tone(percent);\n    bar.append(fill);\n    box.append(head, bar);\n    return box;\n  }\n  function failed(message) {\n    out.textContent = "";\n    const box = document.createElement("div");\n    box.className = "error";\n    const b = document.createElement("b");\n    b.textContent = "Can\'t reach HyperRouter. ";\n    box.append(b, message);\n    const again = document.createElement("button");\n    again.textContent = "Try again";\n    again.onclick = load;\n    box.append(document.createElement("br"), again);\n    out.append(box);\n    stamp.textContent = "Not connected";\n  }\n  async function load() {\n    let reply;\n    try {\n      reply = await sylo.call("host.fetch", { url: URL, pick: PICK });\n    } catch (error) {\n      failed(error && error.message ? error.message : "Your Mac didn\'t answer.");\n      return;\n    }\n    const body = reply && reply.body;\n    if (!reply || reply.status !== 200 || !body || !Array.isArray(body.profiles)) {\n      failed("HyperRouter answered " + (reply && reply.status ? reply.status : "nothing") + ".");\n      return;\n    }\n    out.textContent = "";\n    for (const profile of body.profiles) {\n      const card = document.createElement("div");\n      card.className = "card";\n      const top = document.createElement("div");\n      top.className = "top";\n      const name = document.createElement("span");\n      name.className = "name";\n      name.textContent = profile.name;\n      const tag = document.createElement("span");\n      tag.className = "tag";\n      tag.textContent = [profile.plan, profile.enabled === false ? "off" : profile.state].filter(Boolean).join(" \u00b7 ");\n      top.append(name, tag);\n      card.append(top, meter("5 hours", profile.usage_5h_percent, profile.usage_5h_resets_at), meter("7 days", profile.usage_7d_percent, profile.usage_7d_resets_at));\n      out.append(card);\n    }\n    stamp.textContent = "Updated " + new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });\n  }\n  load();\n  setInterval(load, 30000);\n</script>\n',
};

const keysFilesText = (): Record<string, string> => ({ ...USAGE_FILES_TEXT, "sylo.json": JSON.stringify(KEYS_MANIFEST) });

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

/** The example's files as bytes. */
export const usageFiles = (): Record<string, Uint8Array> => Object.fromEntries(Object.entries(USAGE_FILES_TEXT).map(([path, text]) => [path, encode(text)]));

const URL_SAFE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

function base64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = ((bytes[i] as number) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += URL_SAFE[(n >> 18) & 63] as string;
    out += URL_SAFE[(n >> 12) & 63] as string;
    if (i + 1 < bytes.length) out += URL_SAFE[(n >> 6) & 63] as string;
    if (i + 2 < bytes.length) out += URL_SAFE[n & 63] as string;
  }
  return out;
}

/** The `bundle_data` events a pod sends for `files`, one part each (every file of the example is far under a part). */
export function dataEvents(id: string, files: Readonly<Record<string, Uint8Array>>): PodAppEvent[] {
  const paths = Object.keys(files).sort();
  const hash = podFilesHash(files);
  return paths.map((path, index) => {
    const bytes = files[path] as Uint8Array;
    return {
      kind: "data",
      data: {
        type: "bundle_data",
        id,
        hash,
        path,
        size: bytes.length,
        part: 1,
        parts: 1,
        files: paths.length,
        data: base64Url(bytes),
        ...(index === paths.length - 1 ? { last: true as const } : {}),
      },
    };
  });
}

const minutes = (n: number): string => new Date(Date.now() + n * 60_000).toISOString();

/** What the pretend Mac answers for HyperRouter's profiles. */
const PROFILES = {
  status: 200,
  type: "application/json",
  body: {
    profiles: [
      {
        name: "work-claude",
        plan: "Max",
        state: "active",
        enabled: true,
        usage_5h_percent: 62,
        usage_5h_resets_at: minutes(95),
        usage_7d_percent: 41,
        usage_7d_resets_at: minutes(60 * 52),
      },
      {
        name: "codex-main",
        plan: "Pro",
        state: "active",
        enabled: true,
        usage_5h_percent: 88,
        usage_5h_resets_at: minutes(34),
        usage_7d_percent: 79,
        usage_7d_resets_at: minutes(60 * 20),
      },
      {
        name: "spare",
        plan: "Pro",
        state: "cooling",
        enabled: false,
        usage_5h_percent: 97,
        usage_5h_resets_at: minutes(12),
        usage_7d_percent: 96,
        usage_7d_resets_at: minutes(60 * 6),
      },
    ],
  },
};

/** A chat that holds one installed app, the usage example, and answers like a pod. `keys`: the manifest with keys, a Drive folder grant and activity (a dev look at those screens); `keys-ask`: the same with nothing allowed yet, so the grant sheet comes first. */
export function usageFixtureChat(variant: "usage" | "keys" | "keys-ask" = "usage", companion = false): PodChat & PodInfoChat {
  const files = variant !== "usage" ? Object.fromEntries(Object.entries(keysFilesText()).map(([path, text]) => [path, encode(text)])) : usageFiles();
  const hash = podFilesHash(files);
  const listeners = new Set<(event: PodAppEvent) => void>();
  const tell = (event: PodAppEvent): void => {
    for (const listener of listeners) listener(event);
  };
  let grants: AppGrantsFrame["apps"] =
    variant === "keys"
      ? [
          {
            app: "usage",
            version: 1,
            capabilities: ["net", "drive.read", "memory.read", "files", "background"],
            folders: [{ capability: "drive.read", folders: ["Statements"] }],
          },
        ]
      : [];
  const secrets = new Map<string, { at: number; tail: string | undefined }>();
  const secretsFrame = (): AppSecretsFrame => ({
    type: "app_secrets",
    app: "usage",
    items: ["claude", "codex"].map((name) => {
      const held = secrets.get(name);
      return held === undefined ? { name, set: false } : { name, set: true, at: held.at, ...(held.tail === undefined ? {} : { tail: held.tail }) };
    }),
  });
  const ago = (n: number): number => Date.now() - n * 60_000;
  return {
    // `companion`: a browser's connection whose welcome named `pod_apps_any_client`, to look at what the web shows
    ...(companion ? { takesPodAppsAnyClient: true, getSnapshot: () => ({ isCompanion: true }) } : {}),
    takesAppKeys: variant !== "usage",
    // the schedule is signed on a phone that can: here the signed routine was not kept, so the detail page shows its line and the button
    appRoutines: () => (variant === "keys" ? { type: "app_routines" as const, app: "usage", items: [{ run: "read", state: "none" as const }] } : undefined),
    appSecrets: () => (variant === "usage" ? undefined : secretsFrame()),
    appSecretSet(_app, name, value) {
      secrets.set(name, { at: Date.now(), tail: value.length >= 12 ? value.slice(-4) : undefined });
      queueMicrotask(() => tell({ kind: "secrets", secrets: secretsFrame() }));
      return true;
    },
    appSecretClear(_app, name) {
      secrets.delete(name);
      queueMicrotask(() => tell({ kind: "secrets", secrets: secretsFrame() }));
      return true;
    },
    appActivityList() {
      const items = [
        { at: ago(190), method: "files.write", ok: true },
        { at: ago(95), method: "net.fetch", ok: true },
        { at: ago(34), method: "drive.read", ok: false },
        { at: ago(3), method: "net.fetch", ok: true },
      ];
      queueMicrotask(() => tell({ kind: "activity", activity: { type: "app_activity", app: "usage", items } }));
      return true;
    },
    bundles: {
      type: "bundles",
      on: true,
      items: [
        {
          id: "usage",
          kind: "app",
          title: "Usage",
          subtitle: "Claude and Codex limits at a glance",
          source: "made",
          label: "Made by your Sylo",
          version: 1,
          hash,
          outside: false,
        },
      ],
    },
    get appGrants() {
      return { type: "app_grants" as const, apps: grants };
    },
    onBundles: () => () => undefined,
    onPodApp(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    bundleGet(id) {
      queueMicrotask(() => {
        for (const event of dataEvents(id, files)) tell(event);
      });
      return true;
    },
    appGrant(app, version, capabilities, folders) {
      grants = [{ app, version, capabilities: [...capabilities], ...(folders === undefined ? {} : { folders }) }];
      queueMicrotask(() => tell({ kind: "grants", grants: { type: "app_grants", apps: grants } }));
      return true;
    },
    appCall(_app, call, method) {
      queueMicrotask(() =>
        tell({
          kind: "result",
          result:
            method === "host.fetch"
              ? { type: "app_result", call, ok: true, result: PROFILES }
              : { type: "app_result", call, ok: false, error: { code: "not_available" } },
        }),
      );
      return true;
    },
  };
}

let kept: (PodChat & PodInfoChat) | undefined;

/** The scripted pod, made once and kept for the page's life once asked for, so a tab press on the app's own bar tab (an address without `?fixture`) finds the same app. */
export function usageFixture(asked: "usage" | "keys" | "keys-ask" | undefined, companion = false): (PodChat & PodInfoChat) | undefined {
  if (asked !== undefined) kept ??= usageFixtureChat(asked, companion);
  return kept;
}
