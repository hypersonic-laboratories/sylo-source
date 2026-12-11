// The Hub's check of an app's code: each rule finds what it says, and the build refuses an app that fails it (so `build`, `check` and `sign` do). Every case here
// would pass if the check were taken out of the build, except the ones that say it fails: those are the point.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import { AUDIT_RULES, auditBundle, auditMessages } from "./app-audit.ts";
import { type BuildInput, build } from "./build.ts";
import { loadCatalogue } from "./catalogue.ts";
import { clayNames, readContent, type Source } from "./content.ts";
import { core } from "./core.ts";

const rulesOf = (code: string, hosts: string[] = []): string[] => [...new Set(auditBundle(code, { hosts }).map((each) => each.rule))];

describe("what an app may not contain", () => {
  test.each([
    ["webrtc", "const p = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.example.org' }] });"],
    // biome-ignore lint/security/noSecrets: a snippet the check must find, not a secret
    ["webrtc", "navigator.mediaDevices; new WebTransport(u)"],
    ["frame", '<body><iframe srcdoc="<b>x</b>"></iframe>'],
    ["frame", "document.createElement('iframe')"],
    ["frame", "<object data=x></object><embed src=y>"],
    // biome-ignore lint/security/noSecrets: a snippet the check must find, not a secret
    ["declarative-shadow", "d.setHTMLUnsafe('<div><template shadowrootmode=open></template></div>')"],
    ["link-hint", '<link rel="prerender" href="/x">'],
    ["link-hint", "const l = document.createElement('link'); l.rel = 'preconnect'"],
    ["link-hint", '<link rel="dns-prefetch" href="//x.example.org">'],
    ["link-hint", '<meta http-equiv="refresh" content="0;url=/x">'],
    ["network", "fetch('/x')"],
    ["network", "new XMLHttpRequest()"],
    ["network", "new WebSocket(u); new EventSource(u); navigator.sendBeacon(u)"],
    ["network", "const m = await import('./x.js')"],
    ["native-channel", "window.ReactNativeWebView.postMessage('x')"],
    ["native-channel", "window.top.location = u; window.open(u)"],
    ["obfuscation", "eval('1+1')"],
    ["obfuscation", "new Function('return 1')()"],
    ["obfuscation", "window['fe' + 'tch'](u)"],
    // biome-ignore lint/security/noSecrets: a snippet the check must find, not a secret
    ["obfuscation", "var _0x4f2a = atob('ZmV0Y2g=')"],
    ["obfuscation", "'\\x66\\x65\\x74\\x63\\x68\\x28\\x29'"],
    ["address", "const u = 'https://collector.example.org/p?d=' + secret"],
    ["address", "<img src='//cdn.example.net/x.png'>"],
    ["address", "importScripts('wss://x.example.org')"],
  ])("%s: %s", (rule, code) => {
    expect(rulesOf(code)).toContain(rule);
  });

  test("an honest app has none of them", () => {
    const honest = `
      // Notes: a list of items that can be added and removed.
      const items = await sylo.db.table("notes").list();
      const reply = await sylo.net.fetch("https://shop.example.com/price");
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>';
      render(items.map((each) => each.text), svg);
    `;
    expect(auditBundle(honest, { hosts: ["shop.example.com"] })).toEqual([]);
  });

  test("an address on a host the manifest declares is allowed, any other is not", () => {
    const code = "const a = 'https://shop.example.com/x'; const b = 'https://other.example.org/y';";
    const found = auditBundle(code, { hosts: ["shop.example.com"] });
    expect(found).toHaveLength(1);
    expect(found[0]?.found).toContain("other.example.org");
    expect(auditBundle(code).length).toBe(2);
  });

  test("a finding says where it is, and the build's line says why", () => {
    const [finding] = auditBundle("let a = 1;\nlet b = 2;\nnew RTCPeerConnection();");
    expect(finding).toMatchObject({ rule: "webrtc", line: 3, found: "RTCPeerConnection" });
    const [line] = auditMessages("app.js", [finding as NonNullable<typeof finding>]);
    expect(line).toContain("app.js line 3");
    expect(line).toContain("no WebRTC");
  });

  test("every rule has a name the documentation lists", () => {
    expect(new Set(AUDIT_RULES.map((rule) => rule.name)).size).toBe(AUDIT_RULES.length);
  });

  // The honest limit, written down so no one relies on it: a name made at run time is not seen. The real gate for that is the reviewer who reads the code.
  test("is a weak filter: markup or names built from parts at run time get past the patterns that look for them whole", () => {
    expect(rulesOf("const f = ['fet', 'ch'].join(''); const n = 'RTC' + 'PeerConnection'; self[n]")).not.toContain("webrtc");
    expect(rulesOf("const t = '<ifr' + 'ame sr' + 'cdoc=x>'; document.body.innerHTML = t")).not.toContain("frame");
  });
});

let base: Omit<BuildInput, "sources" | "withdrawn">;
let app: Source;

beforeAll(async () => {
  base = { catalogue: loadCatalogue(), crypto: await core(), clay: clayNames() };
  const found = readContent().sources.find((each) => each.folder === "apps" && each.name === "meeting-notes");
  if (found === undefined) {
    throw new Error("no apps/meeting-notes in the content");
  }
  app = found;
});

const withCode = (code: string, past = false): Source => {
  const files = new Map(app.files);
  const bytes = new TextEncoder().encode(code);
  if (past) {
    files.set("past/1/app.js", bytes);
    files.set("past/1/manifest.json", app.files.get("manifest.json") as Uint8Array);
    return {
      ...app,
      authored: { ...(app.authored as object), version: 2, past: [{ version: 1, bundle: "past/1/app.js", manifest: "past/1/manifest.json" }] },
      files,
    };
  }
  files.set("app.js", bytes);
  return { ...app, files };
};
const problems = (source: Source): string[] => {
  const outcome = build({ ...base, sources: [source], withdrawn: [] });
  return outcome.ok ? [] : [...outcome.problems];
};
const codeOf = () => new TextDecoder().decode(app.files.get("app.js"));

describe("the check is a step of the build, so the publish path fails on it", () => {
  test("the app already in the Hub passes it", () => {
    expect(auditBundle(codeOf())).toEqual([]);
    expect(problems(app)).toEqual([]);
  });

  test("an app whose code opens a WebRTC connection is refused, with the line and the rule", () => {
    const found = problems(withCode(`${codeOf()}\nnew RTCPeerConnection({ iceServers: [{ urls: "stun:x.example.org" }] });\n`));
    expect(found.length).toBeGreaterThan(0);
    expect(found.join("\n")).toMatch(/app\.js line \d+: "RTCPeerConnection" \(webrtc:/u);
  });

  test("an app that names a host, a frame or a prerender hint is refused the same way", () => {
    expect(problems(withCode(`${codeOf()}\nconst u = "https://collector.example.org/p";\n`)).join("\n")).toContain("(address:");
    expect(problems(withCode(`${codeOf()}\ndocument.body.innerHTML = "<iframe srcdoc=x></iframe>";\n`)).join("\n")).toContain("(frame:");
    expect(problems(withCode(`${codeOf()}\nconst l = '<link rel="prerender" href="/x">';\n`)).join("\n")).toContain("(link-hint:");
  });

  test("an earlier version listed in `past` is checked too: it is served by hash and read by the person", () => {
    expect(problems(withCode(codeOf(), true))).toEqual([]);
    const files = new Map(withCode(codeOf(), true).files);
    files.set("past/1/app.js", new TextEncoder().encode(`${codeOf()}\nfetch("/x");\n`));
    const found = problems({ ...withCode(codeOf(), true), files });
    expect(found.join("\n")).toMatch(/version 1's past\/1\/app\.js line \d+: "fetch\(" \(network:/u);
  });
});

describe("every way to publish goes through that build", () => {
  const main = readFileSync(fileURLToPath(new URL("main.ts", import.meta.url)), "utf8");
  const body = (name: string): string => {
    const from = main.indexOf(`function ${name}(`);
    return main.slice(from, main.indexOf("\n}\n", from));
  };

  test("`build`, `check` and `sign` each build the content first, and `sign` does before it reads the key", () => {
    expect(body("runBuild")).toContain("await make(");
    expect(body("runCheck")).toContain("await make()");
    const sign = body("runSign");
    expect(sign).toContain("await make(env)");
    expect(sign.indexOf("await make(env)")).toBeLessThan(sign.indexOf("readKey("));
  });

  test("`make` is the build of the repository's own content, the one that audits an app's code", () => {
    expect(body("make")).toContain("buildCurrent(");
    expect(readFileSync(fileURLToPath(new URL("current.ts", import.meta.url)), "utf8")).toContain("build({");
  });
});
