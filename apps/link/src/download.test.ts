// The downloads end to end in workerd, on the bucket wrangler simulates for the tests (wrangler.jsonc's top level): the test fills it as the
// release workflow would, then asks as a browser, a download manager and the installed app's updater do.
import { SELF } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LinkEnv } from "./config.ts";
import worker from "./main.ts";

const bucket = (env as LinkEnv).DESKTOP_DOWNLOADS as R2Bucket;
const HOST = "https://link.example.com";
const VERSION = "1.4.0";
const RELEASE = `/download/desktop/releases/${VERSION}`;

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15";
const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
const LINUX = "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";

/** Each installer's bytes: small stand-ins, whose sums the manifest carries as a real one would. */
const INSTALLERS = {
  mac: [`Sylo_${VERSION}_universal.dmg`, "a Mac disk image, universal"],
  windows: [`Sylo_${VERSION}_x64-setup.exe`, "a Windows setup, per user"],
  "linux-appimage": [`Sylo_${VERSION}_amd64.AppImage`, "an AppImage, self-updating"],
  "linux-deb": [`Sylo_${VERSION}_amd64.deb`, "a Debian package"],
} as const;

const FEED = {
  version: VERSION,
  notes: "",
  pub_date: "2026-11-02T10:00:00Z",
  platforms: {
    "darwin-aarch64": { signature: "c2ln", url: `https://link.example.com${RELEASE}/Sylo_${VERSION}_universal.app.tar.gz` },
    "windows-x86_64": { signature: "c2ln", url: `https://link.example.com${RELEASE}/Sylo_${VERSION}_x64-setup.exe` },
  },
};

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A release published and promoted, as the release workflow leaves the bucket: its files, its manifest, the current pointer and the feed. */
async function publish(only: readonly (keyof typeof INSTALLERS)[] = ["mac", "windows", "linux-appimage", "linux-deb"]): Promise<void> {
  const downloads: Record<string, { size: number; sha256: string }> = {};
  for (const download of only) {
    const [name, body] = INSTALLERS[download];
    await bucket.put(`desktop/releases/${VERSION}/${name}`, body);
    downloads[download] = { size: body.length, sha256: await sha256(body) };
  }
  const manifest = JSON.stringify({ version: VERSION, downloads });
  await bucket.put(`desktop/releases/${VERSION}/release.json`, manifest);
  await bucket.put(`desktop/releases/${VERSION}/SHA256SUMS`, "sums\n");
  await bucket.put("desktop/current.json", manifest);
  await bucket.put("desktop/latest.json", JSON.stringify(FEED));
}

async function empty(): Promise<void> {
  const listed = await bucket.list();
  await Promise.all(listed.objects.map((object) => bucket.delete(object.key)));
}

beforeEach(empty);

afterEach(() => {
  vi.restoreAllMocks();
});

function get(path: string, headers: Record<string, string> = {}, method = "GET"): Promise<Response> {
  return SELF.fetch(`${HOST}${path}`, { method, redirect: "manual", headers });
}

describe("the download page", () => {
  it("offers the asking computer's installer first, from the release on offer, and the rest behind Other systems", async () => {
    await publish();
    const cases: [string, string, string][] = [
      [MAC, "Sylo for Mac", `${RELEASE}/Sylo_${VERSION}_universal.dmg`],
      [WINDOWS, "Sylo for Windows", `${RELEASE}/Sylo_${VERSION}_x64-setup.exe`],
      [LINUX, "Sylo for Linux", `${RELEASE}/Sylo_${VERSION}_amd64.AppImage`],
    ];
    for (const [userAgent, title, primary] of cases) {
      const response = await get("/download", { "user-agent": userAgent });
      expect(response.status, title).toBe(200);
      const page = await response.text();
      expect(page).toContain(`<h1>${title}</h1>`);
      expect(page).toContain(`<a class="button primary" href="${primary}" download>`);
      expect(page).toContain("<summary>Other systems</summary>");
      for (const download of Object.keys(INSTALLERS) as (keyof typeof INSTALLERS)[]) {
        const [name, body] = INSTALLERS[download];
        expect(page, name).toContain(`href="${RELEASE}/${name}"`);
        expect(page, name).toContain(await sha256(body));
      }
      expect(page).toContain(`Version ${VERSION}`);
    }
  });

  it("takes Chrome's platform hint over its User-Agent", async () => {
    await publish();
    const page = await (await get("/download", { "user-agent": "Mozilla/5.0 (X11; Linux x86_64)", "sec-ch-ua-platform": '"Windows"' })).text();
    expect(page).toContain("<h1>Sylo for Windows</h1>");
  });

  it("lists every system, none first, for a phone", async () => {
    await publish();
    const page = await (await get("/download", { "user-agent": IPHONE })).text();
    expect(page).toContain("<h1>Sylo for your computer</h1>");
    expect(page).not.toContain("button primary");
  });

  it("runs nothing, can't be framed, varies by the computer asking and is checked each time it's shown", async () => {
    await publish();
    const response = await get("/download", { "user-agent": MAC });
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    );
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(response.headers.get("vary")).toBe("user-agent, sec-ch-ua-platform");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await response.text()).not.toMatch(/<script|\son\w+=|javascript:/i);
  });

  it("is for search engines on the public site alone", async () => {
    expect((await get("/download")).headers.get("x-robots-tag")).toBe("noindex");
    const site = await SELF.fetch("https://sylo.im/download", { headers: { "user-agent": MAC } });
    expect([site.status, site.headers.get("x-robots-tag")]).toEqual([200, null]);
  });

  it("says the downloads are coming, and the feed and every download are missing, while the bucket holds no release", async () => {
    for (const userAgent of [MAC, WINDOWS, LINUX, IPHONE]) {
      const page = await get("/download", { "user-agent": userAgent });
      expect(page.status).toBe(200);
      const text = await page.text();
      expect(text).toContain("Coming soon.");
      expect(text).not.toContain("href=");
    }
    for (const path of ["/download/mac", "/download/windows", "/download/linux/appimage", "/download/linux/deb", "/download/desktop/latest.json"]) {
      expect((await get(path)).status, path).toBe(404);
    }
  });

  it("says the same with no bucket bound at all, as an environment has before its bucket is made", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const ask = (path: string) => worker.fetch(new Request(`${HOST}${path}`, { headers: { "user-agent": MAC } }), {});
    const page = await ask("/download");
    expect([page.status, (await page.text()).includes("Coming soon.")]).toEqual([200, true]);
    for (const path of ["/download/mac", "/download/desktop/latest.json", `${RELEASE}/release.json`, "/download/keys/sylo-release.asc"]) {
      expect((await ask(path)).status, path).toBe(404);
    }
  });

  it("answers HEAD as GET, without a body, and sends /download/ to /download", async () => {
    await publish();
    const head = await get("/download", { "user-agent": MAC }, "HEAD");
    expect([head.status, head.headers.get("content-type"), await head.text()]).toEqual([200, "text/html; charset=utf-8", ""]);
    const slash = await get("/download/");
    expect([slash.status, slash.headers.get("location")]).toEqual([301, "/download"]);
  });
});

describe("each system's current installer", () => {
  it("redirects to the file of the release on offer, kept by nothing", async () => {
    await publish();
    const cases: [string, string][] = [
      ["/download/mac", `Sylo_${VERSION}_universal.dmg`],
      ["/download/windows", `Sylo_${VERSION}_x64-setup.exe`],
      ["/download/linux/appimage", `Sylo_${VERSION}_amd64.AppImage`],
      ["/download/linux/deb", `Sylo_${VERSION}_amd64.deb`],
    ];
    for (const [path, file] of cases) {
      const response = await get(path);
      expect([response.status, response.headers.get("location"), response.headers.get("cache-control")], path).toEqual([302, `${RELEASE}/${file}`, "no-store"]);
    }
  });

  it("is missing for a system the release on offer doesn't have yet", async () => {
    await publish(["mac", "linux-appimage"]);
    expect((await get("/download/mac")).status).toBe(302);
    expect((await get("/download/windows")).status).toBe(404);
    expect((await get("/download/linux/deb")).status).toBe(404);
  });

  it("lets a page of any origin read whether a system's installer is on offer, the redirect and the 404 alike, and nothing else under /download", async () => {
    await publish(["mac"]);
    const open = async (path: string): Promise<string | null> => (await get(path)).headers.get("access-control-allow-origin");
    expect(await open("/download/mac")).toBe("*");
    expect(await open("/download/windows")).toBe("*");
    expect(await open("/download")).toBeNull();
    expect(await open("/download/desktop/latest.json")).toBeNull();
    expect(await open(`${RELEASE}/Sylo_${VERSION}_universal.dmg`)).toBeNull();
  });
});

describe("the update feed", () => {
  it("serves the channel's Tauri feed as JSON for a minute, then has it checked by its ETag", async () => {
    await publish();
    const response = await get("/download/desktop/latest.json");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("cache-control")).toBe("public, max-age=60, must-revalidate");
    expect(await response.json()).toEqual(FEED);
    const etag = response.headers.get("etag") ?? "";
    expect(etag).toMatch(/^".+"$/);
    const again = await get("/download/desktop/latest.json", { "if-none-match": etag });
    expect([again.status, again.headers.get("etag"), await again.text()]).toEqual([304, etag, ""]);
  });

  it("is unavailable, not passed on, when what the bucket holds isn't a feed the updater can read", async () => {
    await bucket.put("desktop/latest.json", '{"version":"1.4.0"}');
    const response = await get("/download/desktop/latest.json");
    expect([response.status, response.headers.get("retry-after"), response.headers.get("cache-control")]).toEqual([503, "60", "no-store"]);
  });
});

describe("a release's files", () => {
  it("serves each, whole, typed by its name, to be saved, and kept for a year: a file never changes at its address", async () => {
    await publish();
    const types: [keyof typeof INSTALLERS, string][] = [
      ["mac", "application/x-apple-diskimage"],
      ["windows", "application/vnd.microsoft.portable-executable"],
      ["linux-appimage", "application/vnd.appimage"],
      ["linux-deb", "application/vnd.debian.binary-package"],
    ];
    for (const [download, type] of types) {
      const [name, body] = INSTALLERS[download];
      const response = await get(`${RELEASE}/${name}`);
      expect(response.status, name).toBe(200);
      expect(response.headers.get("content-type")).toBe(type);
      expect(response.headers.get("content-disposition")).toBe(`attachment; filename="${name}"`);
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(response.headers.get("content-length")).toBe(`${body.length}`);
      expect(response.headers.get("accept-ranges")).toBe("bytes");
      expect(await response.text()).toBe(body);
    }
    const manifest = await get(`${RELEASE}/release.json`);
    expect([manifest.status, manifest.headers.get("content-type"), manifest.headers.get("content-disposition")]).toEqual([200, "application/json", null]);
  });

  it("serves the part a resumed download asks for, and says when the part is past the end", async () => {
    await publish();
    const [name, body] = INSTALLERS.mac;
    const part = await get(`${RELEASE}/${name}`, { range: "bytes=2-5" });
    expect([part.status, part.headers.get("content-range"), part.headers.get("content-length"), await part.text()]).toEqual([
      206,
      `bytes 2-5/${body.length}`,
      "4",
      body.slice(2, 6),
    ]);
    const tail = await get(`${RELEASE}/${name}`, { range: "bytes=-3" });
    expect([tail.status, await tail.text()]).toEqual([206, body.slice(-3)]);
    const rest = await get(`${RELEASE}/${name}`, { range: "bytes=20-" });
    expect([rest.status, await rest.text()]).toEqual([206, body.slice(20)]);
    const past = await get(`${RELEASE}/${name}`, { range: `bytes=${body.length}-` });
    expect([past.status, past.headers.get("content-range")]).toEqual([416, `bytes */${body.length}`]);
    // Several ranges, or a unit it doesn't know, get the whole file, which a client asking for a range always takes.
    for (const range of ["bytes=0-1,4-5", "items=0-1"]) {
      const whole = await get(`${RELEASE}/${name}`, { range });
      expect([whole.status, await whole.text()], range).toEqual([200, body]);
    }
    // A resume against a file that isn't the one it started on gets the whole file.
    const changed = await get(`${RELEASE}/${name}`, { range: "bytes=2-5", "if-range": '"another"' });
    expect([changed.status, await changed.text()]).toEqual([200, body]);
    const etag = part.headers.get("etag") ?? "";
    const same = await get(`${RELEASE}/${name}`, { range: "bytes=2-5", "if-range": etag });
    expect(same.status).toBe(206);
  });

  it("answers a check by ETag as unchanged, and HEAD with the size and no body", async () => {
    await publish();
    const [name, body] = INSTALLERS.windows;
    const first = await get(`${RELEASE}/${name}`);
    await first.arrayBuffer();
    const again = await get(`${RELEASE}/${name}`, { "if-none-match": first.headers.get("etag") ?? "" });
    expect(again.status).toBe(304);
    const head = await get(`${RELEASE}/${name}`, {}, "HEAD");
    expect([head.status, head.headers.get("content-length"), head.headers.get("content-type"), await head.text()]).toEqual([
      200,
      `${body.length}`,
      "application/vnd.microsoft.portable-executable",
      "",
    ]);
  });

  it("serves nothing in the bucket outside the release layout, whatever the path names", async () => {
    await publish();
    await bucket.put("desktop/secret.txt", "not for anyone");
    await bucket.put(`desktop/releases/${VERSION}/notes.txt`, "not in the layout");
    const paths = [
      "/download/desktop/current.json",
      "/download/desktop/secret.txt",
      `${RELEASE}/notes.txt`,
      `${RELEASE}/Sylo_1.3.0_universal.dmg`,
      `${RELEASE}/`,
      RELEASE,
      `${RELEASE}/..%2fcurrent.json`,
      `${RELEASE}/%2e%2e`,
      "/download/desktop/releases/..%2f..%2fsecret.txt/release.json",
      `/download/desktop/releases/${VERSION}-beta/release.json`,
      `/download/desktop/releases/${VERSION}/sub/release.json`,
      "/download/desktop",
      "/download/macos",
      "/download/keys/other.asc",
      "/downloads",
      "/download.html",
    ];
    for (const path of paths) {
      const response = await get(path);
      expect(response.status, path).toBe(404);
      expect(await response.text(), path).not.toContain("not ");
    }
    // A release file the layout names but the bucket doesn't hold.
    expect((await get(`${RELEASE}/SHA256SUMS.asc`)).status).toBe(404);
  });
});

/** Your Sylo's runtime component as the release workflow publishes it: each group's packs, their signatures, and the group's sums. */
const COMPONENT = "/download/home/1.20260926.1";
const COMPONENT_FILES = {
  "workerd-darwin-arm64.gz": "the Apple Silicon runtime, gzipped",
  "workerd-darwin-arm64.gz.sig": "a signature\n",
  "workerd-darwin-x64.gz": "the Intel runtime, gzipped",
  "workerd-darwin-x64.gz.sig": "another signature\n",
  SHA256SUMS: "sums\n",
  "workerd-windows-x64.gz": "the Windows runtime, gzipped",
  "workerd-windows-x64.gz.sig": "Windows' signature\n",
  "SHA256SUMS-windows": "Windows' sums\n",
} as const;

describe("the runtime component's files", () => {
  async function publishComponent(): Promise<void> {
    for (const [name, body] of Object.entries(COMPONENT_FILES)) {
      await bucket.put(`home/1.20260926.1/${name}`, body);
    }
  }

  it("serves each, whole or in part, typed by its name and kept for a year, with no release on offer", async () => {
    await publishComponent();
    for (const [name, body] of Object.entries(COMPONENT_FILES)) {
      const response = await get(`${COMPONENT}/${name}`);
      expect(response.status, name).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
      expect(await response.text()).toBe(body);
    }
    const pack = await get(`${COMPONENT}/workerd-darwin-arm64.gz`);
    expect([pack.headers.get("content-type"), pack.headers.get("content-disposition")]).toEqual([
      "application/gzip",
      'attachment; filename="workerd-darwin-arm64.gz"',
    ]);
    const part = await get(`${COMPONENT}/workerd-darwin-x64.gz`, { range: "bytes=4-8" });
    expect([part.status, await part.text()]).toEqual([206, COMPONENT_FILES["workerd-darwin-x64.gz"].slice(4, 9)]);
    const head = await get(`${COMPONENT}/workerd-darwin-x64.gz.sig`, {}, "HEAD");
    expect([head.status, head.headers.get("content-length"), await head.text()]).toEqual([200, `${COMPONENT_FILES["workerd-darwin-x64.gz.sig"].length}`, ""]);
  });

  it("serves Windows' group as the Mac's: its pack whole or in part, its signature and its sums", async () => {
    await publishComponent();
    const pack = await get(`${COMPONENT}/workerd-windows-x64.gz`);
    expect([pack.status, pack.headers.get("content-type"), pack.headers.get("content-disposition")]).toEqual([
      200,
      "application/gzip",
      'attachment; filename="workerd-windows-x64.gz"',
    ]);
    expect(pack.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(await pack.text()).toBe(COMPONENT_FILES["workerd-windows-x64.gz"]);
    const part = await get(`${COMPONENT}/workerd-windows-x64.gz`, { range: "bytes=4-10" });
    expect([part.status, await part.text()]).toEqual([206, COMPONENT_FILES["workerd-windows-x64.gz"].slice(4, 11)]);
    const head = await get(`${COMPONENT}/workerd-windows-x64.gz.sig`, {}, "HEAD");
    expect([head.status, head.headers.get("content-length"), await head.text()]).toEqual([200, `${COMPONENT_FILES["workerd-windows-x64.gz.sig"].length}`, ""]);
    const sums = await get(`${COMPONENT}/SHA256SUMS-windows`);
    expect([sums.status, sums.headers.get("content-type"), await sums.text()]).toEqual([
      200,
      "text/plain; charset=utf-8",
      COMPONENT_FILES["SHA256SUMS-windows"],
    ]);
  });

  it("serves nothing outside the component's layout, and nothing a version hasn't published", async () => {
    await publishComponent();
    await bucket.put("home/1.20260926.1/workerd", "a program, unsigned");
    await bucket.put("home/secret.txt", "not for anyone");
    for (const name of ["workerd-windows-x64.exe", "workerd-windows-arm64.gz", "SHA256SUMS-darwin", "SHA256SUMS-windows.asc", "workerd-windows-x64"]) {
      await bucket.put(`home/1.20260926.1/${name}`, "not in the layout");
    }
    for (const path of [
      `${COMPONENT}/workerd`,
      `${COMPONENT}/workerd-darwin-arm64`,
      `${COMPONENT}/workerd-windows-x64.exe`,
      `${COMPONENT}/workerd-windows-arm64.gz`,
      `${COMPONENT}/SHA256SUMS-darwin`,
      `${COMPONENT}/SHA256SUMS-windows.asc`,
      `${COMPONENT}/workerd-windows-x64`,
      "/download/home/1.20260815.1/workerd-windows-x64.gz",
      `${COMPONENT}/`,
      COMPONENT,
      "/download/home/secret.txt",
      "/download/home/1.20260926.1-staging.1/workerd-darwin-arm64.gz",
      "/download/home/..%2fsecret.txt/SHA256SUMS",
      `${COMPONENT}/sub/SHA256SUMS`,
      "/download/home/1.20260815.1/workerd-darwin-arm64.gz",
      "/download/home",
    ]) {
      const response = await get(path);
      expect(response.status, path).toBe(404);
      expect(await response.text(), path).not.toContain("not ");
    }
  });
});

describe("every download route", () => {
  it("refuses a method other than GET and HEAD", async () => {
    const paths = ["/download", "/download/mac", "/download/desktop/latest.json", `${RELEASE}/release.json`, "/download/keys/sylo-release.asc"];
    for (const path of paths) {
      for (const method of ["POST", "PUT", "DELETE", "PATCH"]) {
        const response = await get(path, {}, method);
        expect([response.status, response.headers.get("allow")], `${method} ${path}`).toEqual([405, "GET, HEAD"]);
      }
    }
  });

  it("is unavailable, for a minute, while the manifest on offer can't be read: never a page with wrong sums", async () => {
    await publish();
    await bucket.put("desktop/current.json", JSON.stringify({ version: VERSION, downloads: { mac: { size: 1, sha256: "nope" } } }));
    for (const path of ["/download", "/download/mac"]) {
      const response = await get(path, { "user-agent": MAC });
      expect([response.status, response.headers.get("retry-after")], path).toEqual([503, "60"]);
    }
    await bucket.put("desktop/current.json", "x".repeat(70 * 1024));
    expect((await get("/download")).status).toBe(503);
  });
});

/** The bucket binding, with every member any code reaches for recorded. */
function watched(target: R2Bucket): { readonly binding: R2Bucket; readonly reached: Set<string> } {
  const reached = new Set<string>();
  const binding = new Proxy(target, {
    get(object, member, receiver) {
      reached.add(String(member));
      const value = Reflect.get(object, member, receiver) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(object) : value;
    },
  });
  return { binding, reached };
}

describe("the bucket", () => {
  it("is only read: every route, every method, reaches for get and head and nothing else", async () => {
    await publish();
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { binding, reached } = watched(bucket);
    const paths = [
      "/download",
      "/download/",
      "/download/windows",
      "/download/desktop/latest.json",
      `${RELEASE}/release.json`,
      `${RELEASE}/nope`,
      "/download/home/1.2.3/SHA256SUMS",
    ];
    for (const path of paths) {
      for (const method of ["GET", "HEAD", "PUT", "DELETE", "POST"]) {
        const headers = { "user-agent": LINUX, range: "bytes=0-1" };
        const response = await worker.fetch(new Request(`${HOST}${path}`, { method, headers, body: method === "PUT" || method === "POST" ? "x" : null }), {
          DESKTOP_DOWNLOADS: binding,
        });
        await response.arrayBuffer();
      }
    }
    expect([...reached].toSorted()).toEqual(["get", "head"]);
  });

  it("failing makes a route unavailable for a minute, logged as the store's failure", async () => {
    const logged: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void logged.push(String(line)));
    const failing = {
      get: () => Promise.reject(new Error("R2 down")),
      head: () => Promise.reject(new Error("R2 down")),
    } as unknown as R2Bucket;
    const response = await worker.fetch(new Request(`${HOST}/download`), { DESKTOP_DOWNLOADS: failing });
    expect([response.status, await response.text()]).toEqual([503, "Downloads are unavailable right now. Try again in a minute.\n"]);
    expect(logged.map((line) => JSON.parse(line) as unknown)).toEqual([
      { event: "link", route: "download-page", status: 503, redirected: false, failure: "store" },
    ]);
  });
});

const CANARY = "Canary9";

describe("what the Worker keeps of a download request", () => {
  it("logs the route, the status and whether it redirected: never a path, a version, a file name, a query or a User-Agent", async () => {
    await publish();
    const logged: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void logged.push(String(line)));
    const asked = [
      "/download",
      "/download/mac",
      "/download/desktop/latest.json",
      `${RELEASE}/Sylo_${VERSION}_amd64.deb`,
      `${RELEASE}/nope`,
      "/download/keys/sylo-release.asc",
      "/download/home/1.20260926.1/workerd-darwin-arm64.gz",
    ];
    for (const path of asked) {
      const response = await worker.fetch(new Request(`${HOST}${path}?c=${CANARY}`, { headers: { "user-agent": `${MAC} ${CANARY}` } }), {
        DESKTOP_DOWNLOADS: bucket,
      });
      await response.arrayBuffer();
    }
    expect(logged.map((line) => JSON.parse(line) as unknown)).toEqual([
      { event: "link", route: "download-page", status: 200, redirected: false },
      { event: "link", route: "download-current", status: 302, redirected: true },
      { event: "link", route: "download-feed", status: 200, redirected: false },
      { event: "link", route: "download-file", status: 200, redirected: false },
      { event: "link", route: "download-file", status: 404, redirected: false },
      { event: "link", route: "download-key", status: 404, redirected: false },
      { event: "link", route: "download-home", status: 404, redirected: false },
    ]);
    for (const line of logged) {
      expect(line).not.toMatch(new RegExp(`${CANARY}|Mozilla|1\\.4\\.0|Sylo_|workerd|/download|\\?`, "i"));
    }
  });
});
