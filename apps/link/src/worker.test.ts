// The link Worker end to end in workerd, configured as vitest.config.ts says: the two files a phone with the app checks, the link page a
// browser without it gets, by its User-Agent alone (pairing code spec, rules 12 to 14), and the invite links' page, which every browser gets,
// a phone's included (the people spec, rules 21 and 22).
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type LinkEnv, STAGING_LINK_HOST } from "./config.ts";

const vars = env as LinkEnv;
const HOST = "https://link.example.com";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.7339.122 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";

afterEach(() => {
  vi.restoreAllMocks();
});

function get(path: string, userAgent?: string, method = "GET"): Promise<Response> {
  return SELF.fetch(`${HOST}${path}`, { method, redirect: "manual", headers: userAgent === undefined ? {} : { "user-agent": userAgent } });
}

describe("the universal-link file", () => {
  it("names the iOS app, by the team and im.sylo.app, for the path /p alone, as JSON with no redirect", async () => {
    const response = await get("/.well-known/apple-app-site-association");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    const components = [{ "/": "/p", comment: "A pairing link; the code is in the fragment" }];
    // biome-ignore lint/style/useNamingConvention: Apple's file names the member appIDs.
    expect(await response.json()).toEqual({ applinks: { details: [{ appIDs: [`${vars.APPLE_TEAM_ID}.im.sylo.app`], components }] } });
  });
});

describe("staging's link host", () => {
  const Staging = `https://${STAGING_LINK_HOST}`;
  const components = [{ "/": "/p", comment: "A pairing link; the code is in the fragment" }];
  const fingerprints = [`${"AB:".repeat(31)}AB`, `${"0F:".repeat(31)}0F`];
  // The app first: the staging builds installed before staging had its own id keep opening its links.
  const StagingIds = ["im.sylo.app", "im.sylo.app.staging", "im.sylo.app.dev"];

  it("names the app, the staging app and Sylo Dev, the builds that talk to staging, in both files, with the same team and certificates", async () => {
    const apple = await SELF.fetch(`${Staging}/.well-known/apple-app-site-association`, { redirect: "manual" });
    expect(await apple.json()).toEqual({
      // biome-ignore lint/style/useNamingConvention: Apple's file names the member appIDs.
      applinks: { details: [{ appIDs: StagingIds.map((id) => `${vars.APPLE_TEAM_ID}.${id}`), components }] },
    });
    const google = await SELF.fetch(`${Staging}/.well-known/assetlinks.json`, { redirect: "manual" });
    expect(await google.json()).toEqual(
      StagingIds.map((packageName) => ({
        relation: ["delegate_permission/common.handle_all_urls"],
        target: { namespace: "android_app", package_name: packageName, sha256_cert_fingerprints: fingerprints },
      })),
    );
  });

  it("is the only host that does: any other, production's included, names the app alone", async () => {
    for (const host of ["https://link.sylo.im", HOST]) {
      const apple = (await (await SELF.fetch(`${host}/.well-known/apple-app-site-association`, { redirect: "manual" })).json()) as {
        // biome-ignore lint/style/useNamingConvention: Apple's file names the member appIDs.
        applinks: { details: { appIDs: string[] }[] };
      };
      expect(apple.applinks.details[0]?.appIDs, host).toEqual([`${vars.APPLE_TEAM_ID}.im.sylo.app`]);
      const google = (await (await SELF.fetch(`${host}/.well-known/assetlinks.json`, { redirect: "manual" })).json()) as { target: { package_name: string } }[];
      expect(
        google.map((entry) => entry.target.package_name),
        host,
      ).toEqual(["im.sylo.app"]);
    }
  });
});

describe("the app-link file", () => {
  it("names im.sylo.app and each configured certificate's fingerprint, upper case, as JSON with no redirect", async () => {
    const response = await get("/.well-known/assetlinks.json");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual([
      {
        relation: ["delegate_permission/common.handle_all_urls"],
        target: { namespace: "android_app", package_name: "im.sylo.app", sha256_cert_fingerprints: [`${"AB:".repeat(31)}AB`, `${"0F:".repeat(31)}0F`] },
      },
    ]);
  });
});

describe("the link page", () => {
  it("sends an iPhone or an iPad to the iOS store, with a Location ending in an empty fragment", async () => {
    for (const userAgent of [IPHONE, IPAD]) {
      const response = await get("/p", userAgent);
      expect(response.status, userAgent).toBe(302);
      expect(response.headers.get("location"), userAgent).toBe(`${vars.IOS_STORE_URL}#`);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("vary")).toBe("user-agent");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    }
  });

  it("sends an Android phone to its store, with a Location ending in an empty fragment", async () => {
    const response = await get("/p", ANDROID);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(`${vars.ANDROID_STORE_URL}#`);
  });

  it("gives any other browser a page with the downloads and how long a code lasts, which runs and loads nothing", async () => {
    for (const userAgent of [WINDOWS, MAC, "", undefined]) {
      const response = await get("/p", userAgent);
      expect(response.status, userAgent).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("content-security-policy")).toMatch(/^default-src 'none'; /);
      expect(response.headers.get("vary")).toBe("user-agent");
      const page = await response.text();
      expect(page).not.toMatch(/<script|\son\w+=|javascript:/i);
      expect(page).toContain("works for under a minute");
      for (const url of [vars.IOS_STORE_URL, vars.ANDROID_STORE_URL, vars.DESKTOP_DOWNLOAD_URL]) {
        expect(page).toContain(`href="${url}"`);
      }
    }
  });

  it("answers HEAD as GET, without a body", async () => {
    const page = await get("/p", WINDOWS, "HEAD");
    expect([page.status, await page.text()]).toEqual([200, ""]);
    const redirect = await get("/p", IPHONE, "HEAD");
    expect([redirect.status, redirect.headers.get("location")]).toEqual([302, `${vars.IOS_STORE_URL}#`]);
    const file = await get("/.well-known/assetlinks.json", undefined, "HEAD");
    expect([file.status, await file.text()]).toEqual([200, ""]);
  });
});

describe("an invite link's page", () => {
  const phones = [
    ["an iPhone", IPHONE],
    ["an iPad", IPAD],
    ["an Android phone", ANDROID],
  ] as const;

  it("is what an iPhone, an iPad and an Android phone get for /i and /g, never the store's redirect", async () => {
    for (const path of ["/i", "/g"]) {
      for (const [name, userAgent] of phones) {
        const response = await get(path, userAgent);
        expect(response.status, `${path} ${name}`).toBe(200);
        expect(response.headers.get("location"), `${path} ${name}`).toBeNull();
        expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      }
    }
  });

  it("while the pairing link still sends an iPhone and an Android phone to their stores", async () => {
    for (const [userAgent, store] of [
      [IPHONE, vars.IOS_STORE_URL],
      [ANDROID, vars.ANDROID_STORE_URL],
    ] as const) {
      const response = await get("/p", userAgent);
      expect([response.status, response.headers.get("location")]).toEqual([302, `${store}#`]);
    }
  });

  it("has the store buttons and says to open the link again, and runs, loads and reads nothing", async () => {
    for (const path of ["/i", "/g"]) {
      for (const userAgent of [IPHONE, ANDROID, WINDOWS, MAC, undefined]) {
        const response = await get(path, userAgent);
        expect(response.status, `${path} ${userAgent}`).toBe(200);
        expect(response.headers.get("content-security-policy")).toMatch(/^default-src 'none'; /);
        expect(response.headers.get("x-robots-tag")).toBe("noindex");
        const page = await response.text();
        expect(page).not.toMatch(/<script|\son\w+=|javascript:/i);
        expect(page).toContain("open this link again");
        expect(page).not.toContain("works for under a minute");
        for (const url of [vars.IOS_STORE_URL, vars.ANDROID_STORE_URL, vars.DESKTOP_DOWNLOAD_URL]) {
          expect(page).toContain(`href="${url}"`);
        }
      }
    }
    expect(await (await get("/g", IPHONE)).text()).toContain("a group");
    expect(await (await get("/i", IPHONE)).text()).not.toContain("a group");
    // a phone that has Sylo and showed this page is told where to paste the link; a group's link opens nothing yet
    expect(await (await get("/i", IPHONE)).text()).toContain("Settings, People, Open an invite link");
    expect(await (await get("/g", IPHONE)).text()).not.toContain("Open an invite link");
  });

  it("answers HEAD as GET, without a body", async () => {
    const page = await get("/i", ANDROID, "HEAD");
    expect([page.status, await page.text()]).toEqual([200, ""]);
  });
});

describe("everything else", () => {
  it("is not found, and the links' paths are exactly /p, /i and /g", async () => {
    for (const path of [
      "/",
      "/p/",
      "/P",
      "/pair",
      "/p.html",
      "/i/",
      "/I",
      "/g/",
      "/G",
      "/invite",
      "/i.html",
      "/.well-known/apple-app-site-association.json",
      "/.well-known/",
    ]) {
      expect((await get(path, IPHONE)).status, path).toBe(404);
    }
  });

  it("refuses a method other than GET and HEAD on a route", async () => {
    for (const path of ["/p", "/i", "/g", "/.well-known/apple-app-site-association", "/.well-known/assetlinks.json"]) {
      const response = await get(path, IPHONE, "POST");
      expect([response.status, response.headers.get("allow")], path).toEqual([405, "GET, HEAD"]);
    }
  });
});

const CODE = "K7MPQ9WX4J";
// An invite link's fragment, from fixed labels: no real invite.
const INVITE = `1.${"A".repeat(22)}.${"B".repeat(43)}.${"C".repeat(43)}`;
const CANARY_AGENT = "CanaryBrowser/9.9";

describe("what the Worker keeps of a request", () => {
  it("logs one line per request, the route, the status and whether it redirected: never a path, a query, a code or a User-Agent", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void logged.push(String(line)));
    // No browser sends the fragment; a request that carried one anyway still has it read by nothing.
    const asked: [string, string][] = [
      [`/p?c=${CODE}#${CODE}`, `${IPHONE} ${CANARY_AGENT}`],
      [`/p?c=${CODE}#${CODE}`, `${ANDROID} ${CANARY_AGENT}`],
      [`/p?c=${CODE}#${CODE}`, CANARY_AGENT],
      [`/.well-known/apple-app-site-association?c=${CODE}`, CANARY_AGENT],
      [`/.well-known/assetlinks.json?c=${CODE}`, CANARY_AGENT],
      [`/${CODE}`, CANARY_AGENT],
      [`/i?c=${CODE}#${INVITE}`, `${IPHONE} ${CANARY_AGENT}`],
      [`/g#${INVITE}`, `${ANDROID} ${CANARY_AGENT}`],
    ];
    const responses = await Promise.all(asked.map(([path, userAgent]) => get(path, userAgent)));
    for (const response of responses) {
      expect(response.headers.get("location") ?? "").not.toContain(CODE);
      const body = await response.text();
      expect(body).not.toContain(CODE);
      expect(body).not.toContain(INVITE);
    }
    expect(logged.map((line) => JSON.parse(line) as unknown).toSorted((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([
      { event: "link", route: "apple-app-site-association", status: 200, redirected: false },
      { event: "link", route: "assetlinks", status: 200, redirected: false },
      { event: "link", route: "invite-page", status: 200, redirected: false },
      { event: "link", route: "invite-page", status: 200, redirected: false },
      { event: "link", route: "link-page", status: 200, redirected: false },
      { event: "link", route: "link-page", status: 302, redirected: true },
      { event: "link", route: "link-page", status: 302, redirected: true },
      { event: "link", route: "other", status: 404, redirected: false },
    ]);
    for (const line of logged) {
      expect(line).not.toMatch(new RegExp(`${CODE}|${INVITE}|Canary|Mozilla|/p|/i|/g|well-known|\\?`, "i"));
    }
  });
});
