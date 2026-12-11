// biome-ignore-all lint/security/noSecrets: property lists' keys as fixtures, which only look random to the check.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { ALLOWLIST_PATH, type CopyAllowlist, checkSource, lintCopy } from "./lint-copy.ts";

const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const allowlist: CopyAllowlist = { phrases: ["user agent", "사용자 에이전트", "agente de usuario"], pendingFiles: {} };

function tempRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "sylo-copy-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  return dir;
}

describe("lint:copy", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the Korean and Spanish catalogs for the banned words, and lets a real exception through", () => {
    const po = (lang: string, ...strings: string[]) =>
      `msgid ""\nmsgstr ""\n"Language: ${lang}\\n"\n\n${strings.map((text) => `#: src/a.tsx\nmsgid "x"\nmsgstr ${JSON.stringify(text)}\n`).join("\n")}`;
    const ko = "apps/app/src/locales/ko/chat.po";
    const es = "apps/app/src/locales/es/chat.po";
    expect(checkSource(ko, po("ko", "당신의 에이전트가 일하고 있어요", "도우미 봇이에요", "어시스턴트"), allowlist)).toHaveLength(3);
    expect(checkSource(ko, po("ko", "내 사일로가 일하고 있어요", "로봇 청소기", "사용자 에이전트 문자열"), allowlist)).toEqual([]);
    expect(checkSource(es, po("es", "Tu agente está trabajando", "Un asistente virtual", "Un bot", "La máquina"), allowlist)).toHaveLength(4);
    expect(checkSource(es, po("es", "Tu Sylo está trabajando", "El agente de usuario del navegador"), allowlist)).toEqual([]);
    expect(checkSource(es, po("es", "Tu Sylo — trabaja"), allowlist)).toHaveLength(1);
  });

  // Reads every file the copy lint covers: over 10 seconds on a fresh checkout's first run, and longer on a busy machine.
  it("passes this repository", { timeout: 60_000 }, () => {
    expect(lintCopy(repoRoot).findings).toEqual([]);
  });

  it("flags banned words in string literals, JSX text and HTML", () => {
    expect(checkSource("apps/app/src/a.ts", 'const title = "Ask your assistant";\n', allowlist)).toHaveLength(1);
    expect(checkSource("apps/app/src/a.tsx", "export const A = () => <Text>Your agent is working on it now</Text>;\n", allowlist)).toHaveLength(1);
    expect(checkSource("apps/site/index.html", '<p>Meet the bot.</p><img alt="An AI assistant">\n', allowlist)).toHaveLength(2);
  });

  it('allows "AI" as a word, and still flags it framed as an assistant, agent or bot', () => {
    const fine = 'const line = "Your personal AI handles the admin; get memories from other AIs.";\n';
    expect(checkSource("apps/app/src/a.ts", fine, allowlist)).toEqual([]);
    expect(checkSource("apps/app/src/a.ts", 'const line = "Meet your AI assistant.";\n', allowlist)).toHaveLength(1);
    expect(checkSource("apps/app/src/a.ts", 'const line = "Your AI agent is on it.";\n', allowlist)).toHaveLength(1);
    expect(checkSource("apps/app/src/a.ts", 'const line = "Ask the AI bot.";\n', allowlist)).toHaveLength(1);
  });

  it("flags an em dash even inside an allowed phrase", () => {
    expect(checkSource("apps/app/src/a.ts", 'const tagline = "Sylo — Your AI, Not Theirs";\n', allowlist)).toEqual([
      'apps/app/src/a.ts:1: "Sylo — Your AI, Not Theirs" (an em dash: use a plain "-")',
    ]);
  });

  it("flags banned words in a property list's strings, not in its keys, values that are tokens, or comments", () => {
    const plist = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      "<!-- Read by macOS when it asks for a permission;",
      "     <string>Your agent asks first.</string> was the old wording. -->",
      '<plist version="1.0">',
      "<dict>",
      "  <key>CFBundleIdentifier</key>",
      "  <string>im.sylo.agent</string>",
      "  <key>NSContactsUsageDescription</key>",
      "  <string>Your assistant looks up who you mean.</string>",
      "</dict>",
      "</plist>",
      "",
    ].join("\n");
    expect(checkSource("apps/desktop/src-tauri/macos/Info.plist", plist, allowlist)).toEqual([
      'apps/desktop/src-tauri/macos/Info.plist:9: "Your assistant looks up who you mean."',
    ]);
  });

  it('flags "it" for the Sylo on the site only', () => {
    const source = 'const line = "Your Sylo reads the mail so it can answer.";\n';
    expect(checkSource("apps/site/src/a.ts", source, allowlist)).toHaveLength(1);
    expect(checkSource("apps/app/src/a.ts", source, allowlist)).toEqual([]);
  });

  it("skips allowed phrases, code tokens, comments and imports", () => {
    const source = [
      'import { agent } from "./agent.ts";',
      "// The agent wakes up here.",
      'const ua = "Checks the user agent string";',
      'const route = "/api/agent/status";',
      'const tagline = "Your AI, not theirs";',
      "",
    ].join("\n");
    expect(checkSource("apps/app/src/a.ts", source, allowlist)).toEqual([]);
  });

  it("fails on a planted file and passes a clean one", () => {
    const allowlistJson = JSON.stringify({ phrases: [], pendingFiles: { "apps/site/src/pending.ts": "being rewritten" } });
    const planted = tempRepo({
      [ALLOWLIST_PATH]: allowlistJson,
      "apps/app/src/screen.tsx": 'export const title = "Talk to your assistant";\n',
    });
    const clean = tempRepo({
      [ALLOWLIST_PATH]: allowlistJson,
      "apps/app/src/screen.tsx": 'export const title = "Talk to your Sylo";\n',
      "apps/app/README.md": "The app, not the agent.\n",
      "apps/app/package.json": '{ "description": "agent" }\n',
      "apps/site/src/pending.ts": 'export const old = "your agent";\n',
      "packages/loop/src/prompt.ts": 'export const role = "You are an agent";\n',
    });
    dirs.push(planted, clean);
    expect(lintCopy(planted).findings).toEqual(['apps/app/src/screen.tsx:1: "Talk to your assistant"']);
    expect(lintCopy(clean)).toEqual({ checked: 1, findings: [] });
  });

  it("reads the desktop app's property lists", () => {
    const repo = tempRepo({
      [ALLOWLIST_PATH]: JSON.stringify({ phrases: [], pendingFiles: {} }),
      "apps/desktop/src-tauri/macos/Info.plist":
        "<plist><dict><key>NSCalendarsFullAccessUsageDescription</key><string>Your assistant reads events.</string></dict></plist>\n",
    });
    dirs.push(repo);
    expect(lintCopy(repo)).toEqual({ checked: 1, findings: ['apps/desktop/src-tauri/macos/Info.plist:1: "Your assistant reads events."'] });
  });

  it("reads a root that is one file, and nothing else beside it", () => {
    const repo = tempRepo({
      [ALLOWLIST_PATH]: JSON.stringify({ phrases: [], pendingFiles: {} }),
      "apps/link/src/page.ts": 'export const title = "Your assistant sent this link";\n',
      "apps/link/src/routes.ts": 'export const role = "agent";\n',
    });
    dirs.push(repo);
    expect(lintCopy(repo)).toEqual({ checked: 1, findings: ['apps/link/src/page.ts:1: "Your assistant sent this link"'] });
  });

  it("reads every email the backend sends, in its own folder, and not the sender beside it", () => {
    const repo = tempRepo({
      [ALLOWLIST_PATH]: JSON.stringify({ phrases: [], pendingFiles: {} }),
      "apps/api/src/mail/templates.ts": 'export const subject = "Your assistant sent this code";\n',
      "apps/api/src/mail/templates.test.ts": 'it("names the bot");\n',
      "apps/api/src/auth/email.ts": 'export const role = "agent";\n',
    });
    dirs.push(repo);
    expect(lintCopy(repo)).toEqual({ checked: 1, findings: ['apps/api/src/mail/templates.ts:1: "Your assistant sent this code"'] });
  });

  it("reads the link Worker's page, which a browser without the app shows", () => {
    const repo = tempRepo({
      [ALLOWLIST_PATH]: JSON.stringify({ phrases: [], pendingFiles: {} }),
      "apps/link/src/page.ts": "export const page = `<p>Your assistant sent this link.</p>`;\n",
      "apps/link/src/answer.ts": 'export const route = "the bot sent it";\n',
    });
    dirs.push(repo);
    expect(lintCopy(repo)).toEqual({ checked: 1, findings: ['apps/link/src/page.ts:1: "<p>Your assistant sent this link.</p>"'] });
  });

  it("reads the opening messages your Sylo says, which the server writes in packages/loop", () => {
    const repo = tempRepo({
      [ALLOWLIST_PATH]: JSON.stringify({ phrases: [], pendingFiles: {} }),
      "packages/loop/src/onboarding.ts": "export const hello = `Hi, I'm Maple. Think of me as your executive assistant.`;\n",
      "packages/loop/src/turns.ts": 'export const role = "assistant";\n',
    });
    dirs.push(repo);
    expect(lintCopy(repo)).toEqual({ checked: 1, findings: ['packages/loop/src/onboarding.ts:1: "Hi, I\'m Maple. Think of me as your executive assistant."'] });
  });
});
