// Fetching a bundle from a link (commands spec rule 242; bundle standard rules 29 to 32; invariants 9 and 10): the GitHub address forms, public addresses only at every hop, the
// byte cap, a zip that is not a zip, and a hostile one that is refused by the reader before anything is stored.
import { writeZip } from "@sylo/bundle/zip";
import { guardedFetch, type PlatformFetch, type PlatformResponse } from "@sylo/cli/guarded-fetch";
import { STAGING_APP_ORIGIN } from "@sylo/protocol/deployments";
import { DEV_APP_ORIGIN } from "@sylo/protocol/deployments-dev";
import { describe, expect, it } from "vitest";
import { fetchBundle, INSTALL_FETCH_BYTES, labelOf, PodFetchFailed, targetOf, ZipProblem } from "./fetch.ts";
import { bundleOf } from "./test-rig.ts";

const signal = new AbortController().signal;
const enc = new TextEncoder();

function respond(status: number, body: Uint8Array | undefined, headers: Record<string, string> = {}): PlatformResponse {
  let sent = false;
  return {
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    body:
      body === undefined
        ? null
        : {
            getReader: () => ({
              read: async () => {
                if (sent) {
                  return { done: true as const };
                }
                sent = true;
                return { done: false as const, value: body };
              },
              cancel: async () => undefined,
            }),
            cancel: async () => undefined,
          },
  };
}

/** A guarded fetch over a scripted web; `asked` is every address that reached the platform. */
function web(answer: (url: string) => PlatformResponse) {
  const asked: string[] = [];
  const platform: PlatformFetch = async (url) => {
    asked.push(url);
    return answer(url);
  };
  return {
    asked,
    fetch: guardedFetch({ fetch: platform, timeout: () => AbortSignal.any([]), limits: { maxBytes: INSTALL_FETCH_BYTES, timeoutMs: 20_000, maxRedirects: 5 } }),
  };
}

const skillZip = (wrapped?: string) => {
  const files = bundleOf("skill");
  return writeZip(wrapped === undefined ? files : Object.fromEntries(Object.entries(files).map(([path, bytes]) => [`${wrapped}/${path}`, bytes])));
};

describe("the address forms", () => {
  it("turns a repository into the archive of its default branch, and a folder into the archive of its ref read from that folder", () => {
    expect(targetOf("https://github.com/example/tools")).toEqual({
      address: "https://codeload.github.com/example/tools/zip/HEAD",
      source: { from: "github", url: "https://github.com/example/tools" },
    });
    expect(targetOf("https://github.com/example/tools.git/")).toMatchObject({ address: "https://codeload.github.com/example/tools/zip/HEAD" });
    expect(targetOf("https://github.com/example/tools/tree/main/skills/weekly-review")).toEqual({
      address: "https://codeload.github.com/example/tools/zip/main",
      folder: "skills/weekly-review",
      source: { from: "github", url: "https://github.com/example/tools/tree/main/skills/weekly-review", ref: "main" },
    });
    expect(targetOf("https://github.com/example/tools/tree/v1.2")).toMatchObject({ address: "https://codeload.github.com/example/tools/zip/v1.2" });
  });

  it("turns a link to a .sylo or .zip file there into the raw file, and takes raw addresses as they are", () => {
    expect(targetOf("https://github.com/example/tools/blob/main/dist/usage.sylo")).toMatchObject({
      address: "https://raw.githubusercontent.com/example/tools/main/dist/usage.sylo",
    });
    expect(targetOf("https://raw.githubusercontent.com/example/tools/main/usage.zip")).toMatchObject({
      address: "https://raw.githubusercontent.com/example/tools/main/usage.zip",
    });
    expect(targetOf("https://github.com/example/tools/blob/main/README.md")).toBeUndefined();
  });

  it("takes any other https address as it is and refuses what is not one, a path that climbs, and an address with a sign-in in it", () => {
    expect(targetOf("https://example.com/files/usage.sylo")).toEqual({
      address: "https://example.com/files/usage.sylo",
      source: { from: "url", url: "https://example.com/files/usage.sylo" },
    });
    for (const link of ["http://example.com/x.sylo", "ftp://example.com/x", "not a link", "https://u:p@example.com/x", "https://github.com/e/t/issues/3"]) {
      expect(targetOf(link), link).toBeUndefined();
    }
  });

  it("writes the source line a person reads", () => {
    expect(labelOf({ from: "made" })).toBe("Made by your Sylo");
    expect(labelOf({ from: "github", url: "https://github.com/example/tools/tree/main/skills/x" })).toBe("From github.com/example/tools");
    expect(labelOf({ from: "url", url: "https://example.com/files/x.sylo" })).toBe("From example.com");
    expect(labelOf({ from: "file", name: "x.sylo" })).toBe("From a file");
  });
});

describe("a link to a Hub page (the hub spec, rule 29)", () => {
  it("names the entry and nothing to fetch, on sylo.im or a subdomain of it and nowhere else", async () => {
    expect(targetOf("https://app.sylo.im/hub/page?id=sylo-dash-k7q2m9x4p3")).toEqual({ hub: "sylo-dash-k7q2m9x4p3" });
    expect(targetOf("https://sylo.im/hub/page?id=audit")).toEqual({ hub: "audit" });
    expect(targetOf(`${DEV_APP_ORIGIN}/hub/page?id=audit`)).toEqual({ hub: "audit" });
    expect(targetOf(`${STAGING_APP_ORIGIN}/hub/page?id=audit`)).toEqual({ hub: "audit" });
    expect(targetOf("https://hub.sylo.im/hub/page?id=audit")).toEqual({ hub: "audit" });
    // any other host, path or id is an address like another, and a made-up one is no entry id
    expect(targetOf("https://sylo.im.example.com/hub/page?id=audit")).toMatchObject({ address: expect.any(String) });
    expect(targetOf("https://app.sylo.im/hub/other?id=audit")).toMatchObject({ address: expect.any(String) });
    expect(targetOf("https://app.sylo.im/hub/page?id=../x")).toMatchObject({ address: expect.any(String) });
    expect(targetOf("https://app.sylo.im/hub/page")).toMatchObject({ address: expect.any(String) });
    // fetching one never reaches the platform
    const scripted = web(() => respond(200, enc.encode("x")));
    await expect(fetchBundle("https://app.sylo.im/hub/page?id=audit", scripted.fetch, signal)).rejects.toMatchObject({ code: "not_a_link" });
    expect(scripted.asked).toEqual([]);
  });
});

describe("fetching", () => {
  it("reads a GitHub archive whose only top-level entry is a folder, and a folder inside it", async () => {
    const archive = await skillZip("tools-main");
    const { fetch, asked } = web(() => respond(200, archive));
    const whole = await fetchBundle("https://github.com/example/tools", fetch, signal);
    expect(Object.keys(whole.files)).toContain("sylo.json");
    expect(whole.source).toEqual({ from: "github", url: "https://github.com/example/tools" });
    expect(asked).toEqual(["https://codeload.github.com/example/tools/zip/HEAD"]);
    const nested = await writeZip(Object.fromEntries(Object.entries(bundleOf("soul")).map(([path, bytes]) => [`tools-main/souls/dry-wit/${path}`, bytes])));
    const folder = web(() => respond(200, nested));
    const found = await fetchBundle("https://github.com/example/tools/tree/main/souls/dry-wit", folder.fetch, signal);
    expect(Object.keys(found.files)).toContain("SOUL.md");
  });

  it("never reaches a private or local address, in the link or in a redirect, and reaches the platform for none of them", async () => {
    for (const link of [
      "https://127.0.0.1/x.sylo",
      "https://localhost/x.sylo",
      "https://10.0.0.5/x.sylo",
      "https://192.168.1.1/x.sylo",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/x.sylo",
    ]) {
      const world = web(() => respond(200, enc.encode("PK")));
      await expect(fetchBundle(link, world.fetch, signal), link).rejects.toMatchObject({ code: "blocked" });
      expect(world.asked, link).toEqual([]);
    }
    const redirecting = web((url) =>
      url.startsWith("https://example.com/") ? respond(302, undefined, { location: "https://10.1.2.3/x.sylo" }) : respond(200, enc.encode("PK")),
    );
    await expect(fetchBundle("https://example.com/x.sylo", redirecting.fetch, signal)).rejects.toMatchObject({ code: "blocked" });
    expect(redirecting.asked).toEqual(["https://example.com/x.sylo"]);
  });

  it("refuses a download past 4 MiB, an answer that is not a zip, a missing file and a server that fails", async () => {
    const big = new Uint8Array(INSTALL_FETCH_BYTES + 10);
    await expect(fetchBundle("https://example.com/big.zip", web(() => respond(200, big)).fetch, signal)).rejects.toMatchObject({ code: "too_large" });
    await expect(fetchBundle("https://example.com/x.zip", web(() => respond(200, enc.encode("<html>no</html>"))).fetch, signal)).rejects.toMatchObject({
      code: "not_a_zip",
    });
    await expect(fetchBundle("https://example.com/x.zip", web(() => respond(404, undefined)).fetch, signal)).rejects.toMatchObject({ code: "not_found" });
    await expect(fetchBundle("https://example.com/x.zip", web(() => respond(500, undefined)).fetch, signal)).rejects.toMatchObject({ code: "failed" });
    await expect(fetchBundle("nonsense", web(() => respond(200, undefined)).fetch, signal)).rejects.toBeInstanceOf(PodFetchFailed);
  });

  it("refuses a zip that inflates past the bundle's cap, and one that has an entry climbing out, with the rule and no content", async () => {
    const bomb = await writeZip({ "sylo.json": enc.encode("{}"), "view/index.html": new Uint8Array(3 * 1024 * 1024) });
    expect(bomb.length).toBeLessThan(64 * 1024);
    await expect(fetchBundle("https://example.com/b.zip", web(() => respond(200, bomb)).fetch, signal)).rejects.toBeInstanceOf(ZipProblem);
    const climbing = await writeZip({ "sylo.json": enc.encode("{}"), "../evil": enc.encode("x") });
    const failure = await fetchBundle("https://example.com/c.zip", web(() => respond(200, climbing)).fetch, signal).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ZipProblem);
    expect(JSON.stringify((failure as ZipProblem).message)).not.toContain("x");
  });
});
