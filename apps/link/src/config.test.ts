// The link Worker's configuration: what it reads from each value, and what it serves while a value is unset or can't be read.
import { describe, expect, it, vi } from "vitest";
import { answer } from "./answer.ts";
import { type LinkEnv, readConfig } from "./config.ts";
import worker from "./main.ts";

const FINGERPRINT = `${"12:".repeat(31)}34`;
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
const ANDROID = "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36";

function ask(environment: LinkEnv, path: string, userAgent = IPHONE): Promise<Response> {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  return worker.fetch(new Request(`https://link.example.com${path}`, { headers: { "user-agent": userAgent } }), environment);
}

describe("readConfig", () => {
  it("reads the team, the fingerprints and the addresses", () => {
    expect(
      readConfig({
        APPLE_TEAM_ID: "A1B2C3D4E5",
        ANDROID_CERT_SHA256: ` ${FINGERPRINT.toLowerCase()},\n${"AB:".repeat(31)}CD ${FINGERPRINT} `,
        IOS_STORE_URL: "https://testflight.example.com/join/abc",
        ANDROID_STORE_URL: "https://play.example.com/apps/internaltest/123",
        DESKTOP_DOWNLOAD_URL: "https://example.com/download",
      }),
    ).toEqual({
      appleTeam: "A1B2C3D4E5",
      androidFingerprints: [FINGERPRINT, `${"AB:".repeat(31)}CD`],
      iosStore: new URL("https://testflight.example.com/join/abc"),
      androidStore: new URL("https://play.example.com/apps/internaltest/123"),
      desktopDownload: new URL("https://example.com/download"),
    });
  });

  it("takes an unset or empty value as absent, as a deploy passes an unset variable", () => {
    const none = { appleTeam: undefined, androidFingerprints: undefined, iosStore: undefined, androidStore: undefined, desktopDownload: undefined };
    expect(readConfig({})).toEqual(none);
    expect(readConfig({ APPLE_TEAM_ID: "", ANDROID_CERT_SHA256: "", IOS_STORE_URL: "", ANDROID_STORE_URL: "", DESKTOP_DOWNLOAD_URL: "" })).toEqual(none);
    expect(readConfig({ ANDROID_CERT_SHA256: " , \n" }).androidFingerprints).toBeUndefined();
  });

  it("takes a value it can't read as absent", () => {
    for (const team of ["a1b2c3d4e5", "A1B2C3D4E", "A1B2C3D4E56", "A1B2C3D4E5.im.sylo.app", " A1B2C3D4E5"]) {
      expect(readConfig({ APPLE_TEAM_ID: team }).appleTeam, team).toBeUndefined();
    }
    // One fingerprint it can't read leaves out the whole list: half a list would verify builds nobody chose.
    for (const listed of [`${FINGERPRINT} 12:34`, `${FINGERPRINT};${FINGERPRINT}`, `${"12:".repeat(32)}34`, FINGERPRINT.replaceAll(":", ""), "SHA256: x"]) {
      expect(readConfig({ ANDROID_CERT_SHA256: listed }).androidFingerprints, listed).toBeUndefined();
    }
    for (const url of [
      "http://apps.example.com/app",
      "https://user:pw@apps.example.com/",
      "https://apps.example.com/app#top",
      "https://example.com/#",
      "apps.example.com",
    ]) {
      expect(readConfig({ IOS_STORE_URL: url, ANDROID_STORE_URL: url, DESKTOP_DOWNLOAD_URL: url }), url).toMatchObject({
        iosStore: undefined,
        androidStore: undefined,
        desktopDownload: undefined,
      });
    }
  });
});

describe("the Worker without a value", () => {
  it("serves neither file, and gives a phone the page in place of a redirect it can't make", async () => {
    expect((await ask({}, "/.well-known/apple-app-site-association")).status).toBe(404);
    expect((await ask({}, "/.well-known/assetlinks.json")).status).toBe(404);
    for (const userAgent of [IPHONE, ANDROID]) {
      const response = await ask({}, "/p", userAgent);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("Sylo can't be downloaded here yet.");
    }
  });

  it("lists only the downloads that are set", async () => {
    const page = await (await ask({ ANDROID_STORE_URL: "https://play.example.com/store/apps/details?id=im.sylo.app&hl=en" }, "/p", IPHONE)).text();
    expect(page).toContain('<li><a href="https://play.example.com/store/apps/details?id=im.sylo.app&amp;hl=en">Sylo for Android</a></li>');
    expect(page).not.toContain("iPhone");
    expect(page).not.toContain("desktop");
  });
});

describe("answer", () => {
  it("ends every redirect's Location in one empty fragment, whatever the configured address looks like", () => {
    for (const url of ["https://apps.example.com", "https://apps.example.com/app/sylo?x=1", "https://apps.example.com/app/sylo/?"]) {
      const { response, redirected } = answer(
        new Request("https://link.example.com/p", { headers: { "user-agent": IPHONE } }),
        readConfig({ IOS_STORE_URL: url }),
      );
      const location = response.headers.get("location") ?? "";
      expect([redirected, location.endsWith("#"), location.indexOf("#")], url).toEqual([true, true, location.length - 1]);
    }
  });
});
