// The downloads' pure parts: the release layout and what a manifest must hold, the system a request comes from, the Linux key's
// fingerprint, and the page each state draws.
import { describe, expect, it } from "vitest";
import { downloadPage, megabytes } from "./download-page.ts";
import { installerName, isFeed, parseRelease, type Release, releaseFileKey } from "./release.ts";
import { TEST_FINGERPRINT, TEST_KEY_ARMORED } from "./release-key.fixture.ts";
import { fingerprintOf, RELEASE_KEY_ARMORED, releaseKey } from "./release-key.ts";
import { systemOf } from "./systems.ts";

const SHA = "a".repeat(64);
const MANIFEST = {
  version: "1.4.0",
  downloads: {
    mac: { size: 118_200_000, sha256: SHA },
    windows: { size: 96_000_000, sha256: "b".repeat(64) },
    "linux-appimage": { size: 120_300_000, sha256: "c".repeat(64) },
    "linux-deb": { size: 80_100_000, sha256: "d".repeat(64) },
  },
};

describe("the release layout", () => {
  it("keys every file a release folder holds, by its version", () => {
    for (const version of ["1.4.0", "0.0.1", "12.0.3-staging.57"]) {
      const names = [
        "universal.dmg",
        "universal.app.tar.gz",
        "universal.app.tar.gz.sig",
        "x64-setup.exe",
        "x64-setup.exe.sig",
        "amd64.AppImage",
        "amd64.AppImage.sig",
        "amd64.AppImage.asc",
        "amd64.deb",
        "amd64.deb.asc",
      ].map((suffix) => `Sylo_${version}_${suffix}`);
      for (const file of [...names, "SHA256SUMS", "SHA256SUMS.asc", "release.json"]) {
        expect(releaseFileKey(version, file), file).toBe(`desktop/releases/${version}/${file}`);
      }
    }
  });

  it("keys nothing else: another version's name, another file, a path, or a version the channels don't use", () => {
    const refused: [string, string][] = [
      ["1.4.0", "Sylo_1.3.0_universal.dmg"],
      ["1.4.0", "Sylo_1.4.0_universal.dmg.bak"],
      ["1.4.0", "sylo_1.4.0_universal.dmg"],
      ["1.4.0", "current.json"],
      ["1.4.0", "latest.json"],
      ["1.4.0", ".."],
      ["1.4.0", "..%2fcurrent.json"],
      ["1.4.0", ""],
      ["..", "release.json"],
      ["1.4", "release.json"],
      ["01.4.0", "release.json"],
      ["1.4.0-beta.1", "release.json"],
      ["1.4.0-staging", "release.json"],
      ["v1.4.0", "release.json"],
      ["1.4.0 ", "release.json"],
      ["99999.0.0", "release.json"],
    ];
    for (const [version, file] of refused) {
      expect(releaseFileKey(version, file), `${version}/${file}`).toBeUndefined();
    }
  });

  it("names each installer by its system and the version", () => {
    expect(["mac", "windows", "linux-appimage", "linux-deb"].map((download) => installerName(download as "mac", "1.4.0-staging.2"))).toEqual([
      "Sylo_1.4.0-staging.2_universal.dmg",
      "Sylo_1.4.0-staging.2_x64-setup.exe",
      "Sylo_1.4.0-staging.2_amd64.AppImage",
      "Sylo_1.4.0-staging.2_amd64.deb",
    ]);
  });
});

describe("parseRelease", () => {
  it("reads the version and each download's size and SHA-256, in a fixed order, leaving unknown members alone", () => {
    const manifest = { ...MANIFEST, channel: "production", downloads: { "linux-deb": MANIFEST.downloads["linux-deb"], mac: MANIFEST.downloads.mac, arm: {} } };
    expect(parseRelease(JSON.stringify(manifest))).toEqual({
      version: "1.4.0",
      files: [
        { download: "mac", name: "Sylo_1.4.0_universal.dmg", size: 118_200_000, sha256: SHA },
        { download: "linux-deb", name: "Sylo_1.4.0_amd64.deb", size: 80_100_000, sha256: "d".repeat(64) },
      ],
    });
  });

  it("refuses the whole manifest when any download in it can't be read: never a page with a wrong sum", () => {
    const broken = [
      "not json",
      "[]",
      JSON.stringify({ ...MANIFEST, version: "1.4" }),
      JSON.stringify({ version: "1.4.0" }),
      JSON.stringify({ version: "1.4.0", downloads: {} }),
      JSON.stringify({ version: "1.4.0", downloads: { mac: { size: 1, sha256: SHA.toUpperCase() } } }),
      JSON.stringify({ version: "1.4.0", downloads: { mac: { size: 1, sha256: SHA.slice(1) } } }),
      JSON.stringify({ version: "1.4.0", downloads: { mac: { size: 0, sha256: SHA } } }),
      JSON.stringify({ version: "1.4.0", downloads: { mac: { size: 1.5, sha256: SHA } } }),
      JSON.stringify({ version: "1.4.0", downloads: { mac: { size: "1", sha256: SHA } } }),
      JSON.stringify({ version: "1.4.0", downloads: { mac: { size: 5 * 1024 ** 3, sha256: SHA } } }),
      JSON.stringify({ ...MANIFEST, downloads: { ...MANIFEST.downloads, windows: null } }),
    ];
    for (const text of broken) {
      expect(parseRelease(text), text).toBeUndefined();
    }
  });
});

describe("isFeed", () => {
  it("takes Tauri's static JSON with a version and a system, and nothing else", () => {
    const feed = {
      version: "1.4.0",
      notes: "",
      pub_date: "2026-11-02T10:00:00Z",
      platforms: { "darwin-aarch64": { signature: "x", url: "https://example.com/a" } },
    };
    expect(isFeed(JSON.stringify(feed))).toBe(true);
    for (const text of ["", "{}", "[]", JSON.stringify({ ...feed, platforms: {} }), JSON.stringify({ ...feed, version: "v1.4.0" }), "{"]) {
      expect(isFeed(text), text).toBe(false);
    }
  });
});

describe("systemOf", () => {
  const agents: [string, Record<string, string>, string | undefined][] = [
    [
      "Safari on a Mac",
      { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15" },
      "mac",
    ],
    ["Firefox on Windows", { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:144.0) Gecko/20100101 Firefox/144.0" }, "windows"],
    ["Firefox on Ubuntu", { "user-agent": "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:144.0) Gecko/20100101 Firefox/144.0" }, "linux"],
    ["Chrome's client hint over its frozen User-Agent", { "user-agent": "Mozilla/5.0 (X11; Linux x86_64)", "sec-ch-ua-platform": '"Windows"' }, "windows"],
    ["Chrome on a Mac", { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "sec-ch-ua-platform": '"macOS"' }, "mac"],
    ["Chrome on Android, by its hint", { "user-agent": "Mozilla/5.0 (Linux; Android 10; K)", "sec-ch-ua-platform": '"Android"' }, undefined],
    ["Chrome OS", { "user-agent": "Mozilla/5.0 (X11; CrOS x86_64 16181.0.0)", "sec-ch-ua-platform": '"Chrome OS"' }, undefined],
    ["Chrome OS without the hint", { "user-agent": "Mozilla/5.0 (X11; CrOS x86_64 16181.0.0)" }, undefined],
    ["an Android phone", { "user-agent": "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Mobile Safari/537.36" }, undefined],
    ["an iPhone", { "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15" }, undefined],
    ["nothing at all", {}, undefined],
  ];
  for (const [who, headers, system] of agents) {
    it(`takes ${who} for ${system ?? "no desktop system"}`, () => {
      expect(systemOf(new Headers(headers))).toBe(system);
    });
  }
});

describe("the Linux key", () => {
  it("is named by the fingerprint gpg prints for it, from its armor alone", async () => {
    expect(await fingerprintOf(TEST_KEY_ARMORED)).toBe(TEST_FINGERPRINT);
    expect(await releaseKey(TEST_KEY_ARMORED)).toEqual({ armored: `${TEST_KEY_ARMORED.trim()}\n`, fingerprint: TEST_FINGERPRINT });
    expect(await releaseKey(`\n${TEST_KEY_ARMORED.replaceAll("\n", "\r\n")}\n\n`)).toMatchObject({ fingerprint: TEST_FINGERPRINT });
  });

  it("refuses armor that isn't one whole public key block: a line lost, a checksum off, a private block", async () => {
    const lines = TEST_KEY_ARMORED.split("\n");
    const broken = [
      lines.filter((_, index) => index !== 3).join("\n"),
      TEST_KEY_ARMORED.replace(/^=.*$/m, "=AAAA"),
      TEST_KEY_ARMORED.replaceAll("PUBLIC KEY BLOCK", "PRIVATE KEY BLOCK"),
      TEST_KEY_ARMORED.replace("-----END PGP PUBLIC KEY BLOCK-----", ""),
      "-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n=AAAA\n-----END PGP PUBLIC KEY BLOCK-----",
      "not a key",
    ];
    for (const armored of broken) {
      expect(await fingerprintOf(armored), armored.slice(0, 80)).toBeUndefined();
    }
    expect(await releaseKey("")).toBeUndefined();
    expect(await releaseKey("  \n")).toBeUndefined();
  });

  it("reads the committed key, once there is one: a key pasted wrong would name no fingerprint and serve nothing", async () => {
    if (RELEASE_KEY_ARMORED.trim() !== "") {
      expect(await releaseKey()).toBeDefined();
    } else {
      expect(await releaseKey()).toBeUndefined();
    }
  });
});

describe("the download page", () => {
  const release = parseRelease(JSON.stringify(MANIFEST)) as Release;
  const key = { armored: "", fingerprint: TEST_FINGERPRINT };

  it("sizes downloads in megabytes", () => {
    expect([megabytes(118_249_000), megabytes(99_960_000), megabytes(1_000), megabytes(1_234_567_890)]).toEqual(["118 MB", "100.0 MB", "0.0 MB", "1235 MB"]);
  });

  it("offers the asking system's installer first, with its version, size and sum, and the others behind Other systems", () => {
    const page = downloadPage({ release, system: "mac", key: undefined, signedSums: false });
    const [top, others] = (page.split("<main>")[1] ?? "").split('<details class="others">');
    expect(top).toContain("<h1>Sylo for Mac</h1>");
    expect(top).toContain("Version 1.4.0 · macOS 14 or later");
    expect(top).toContain('<a class="button primary" href="/download/desktop/releases/1.4.0/Sylo_1.4.0_universal.dmg" download>Download for Mac</a>');
    expect(top).toContain(`118 MB · SHA-256<code>${SHA}</code>`);
    expect(top).not.toContain("Windows");
    expect(others).toContain("<summary>Other systems</summary>");
    expect(others).toContain("<h2>Windows</h2>");
    expect(others).toContain("<h2>Linux</h2>");
    expect(others).toContain('<a class="button" href="/download/desktop/releases/1.4.0/Sylo_1.4.0_x64-setup.exe" download>Download for Windows</a>');
    expect(others).not.toContain("button primary");
  });

  it("gives Linux its two installers side by side, each with its sum, and the key line only beside signed sums", () => {
    const page = downloadPage({ release, system: "linux", key, signedSums: true });
    const top = page.split('<details class="others">')[0] ?? "";
    expect(top).toContain('<a class="button primary" href="/download/desktop/releases/1.4.0/Sylo_1.4.0_amd64.AppImage" download>AppImage (updates itself)</a>');
    expect(top).toContain('<a class="button" href="/download/desktop/releases/1.4.0/Sylo_1.4.0_amd64.deb" download>.deb (Ubuntu, Debian)</a>');
    expect(top).toContain(`<b>AppImage (updates itself)</b> · 120 MB · SHA-256<code>${"c".repeat(64)}</code>`);
    expect(top).toContain(`<b>.deb (Ubuntu, Debian)</b> · 80.1 MB · SHA-256<code>${"d".repeat(64)}</code>`);
    expect(top).toContain('<a href="/download/keys/sylo-release.asc">GPG key</a>, <code>148B 4DB7 3FD0 E479 F590 B4EC 0382 2F16 2BE3 5B0B</code>');
    expect(top).toContain("gpg --import sylo-release.asc &amp;&amp; gpg --verify SHA256SUMS.asc &amp;&amp; sha256sum -c --ignore-missing SHA256SUMS");
    expect(top).toContain('href="/download/desktop/releases/1.4.0/SHA256SUMS.asc"');
    for (const input of [
      { key, signedSums: false },
      { key: undefined, signedSums: true },
    ]) {
      expect(downloadPage({ release, system: "linux", ...input })).not.toContain("gpg");
    }
  });

  it("tells Windows what SmartScreen may say", () => {
    const top = downloadPage({ release, system: "windows", key: undefined, signedSums: false }).split('<details class="others">')[0] ?? "";
    // The first step, before anything is run.
    expect(top).toContain(
      "<li>Run the installer. Windows may say it protected your PC, because this installer is not signed yet: choose <strong>More info</strong>, then <strong>Run anyway</strong>.</li>",
    );
  });

  it("says how each system is updated, and calls a staging build a test build and a release not", () => {
    const staging = { ...release, version: "1.4.0-staging.57" };
    const mac = downloadPage({ release: staging, system: "mac", key: undefined, signedSums: false });
    expect(mac).toContain("Test build. This is its own app and runs beside any other Sylo.");
    expect(mac).toContain("Sylo updates itself. When an update is ready, choose Restart in Sylo&#39;s Settings.");
    expect(mac).toContain("<li>Open the download and drag Sylo to Applications.</li>");
    expect(downloadPage({ release, system: "mac", key: undefined, signedSums: false })).not.toContain("Test build");
    const linux = downloadPage({ release, system: "linux", key: undefined, signedSums: false });
    expect(linux).toContain(
      "The AppImage updates itself: when an update is ready, choose Restart in Sylo&#39;s Settings. The .deb tells you when a new version is ready and takes you to this page to download it.",
    );
    expect(linux).toContain("<code>sudo apt install ./Sylo*.deb</code>");
  });

  it("lists every system evenly when the request comes from none of them", () => {
    const page = downloadPage({ release, system: undefined, key: undefined, signedSums: false });
    expect(page).toContain("<h1>Sylo for your computer</h1>");
    expect(page).toContain("Open this page on your computer to download Sylo.");
    // biome-ignore lint/security/noSecrets: markup.
    expect(page).toContain('<details class="others"><summary>Version 1.4.0 for each system</summary>');
    expect(page).not.toContain("button primary");
    expect(page.match(/<h2>/g)).toHaveLength(3);
  });

  it("says the downloads are coming, and offers nothing, until a release is promoted", () => {
    for (const system of ["mac", "windows", "linux", undefined] as const) {
      const page = downloadPage({ release: undefined, system, key, signedSums: true });
      expect(page).toContain("Coming soon.");
      expect(page).not.toMatch(/href=|<details/);
    }
  });

  it("says the asking system's is coming when the release has only the others'", () => {
    const macOnly = parseRelease(JSON.stringify({ version: "1.4.0", downloads: { mac: MANIFEST.downloads.mac } })) as Release;
    const page = downloadPage({ release: macOnly, system: "windows", key: undefined, signedSums: false });
    // biome-ignore lint/security/noSecrets: markup.
    expect(page).toContain('<h1>Sylo for Windows</h1><p class="lede">Coming soon.</p>');
    expect(page).toContain("<summary>Other systems</summary>");
    expect(page).not.toContain("x64-setup.exe");
    expect(downloadPage({ release: macOnly, system: "mac", key: undefined, signedSums: false })).not.toContain('<details class="others">');
  });

  it("runs nothing and loads nothing", () => {
    for (const system of ["mac", "windows", "linux", undefined] as const) {
      const page = downloadPage({ release, system, key, signedSums: true });
      expect(page).not.toMatch(/<script|\son\w+=|javascript:|<img|<link|src=|url\((?!#)/i);
    }
  });
});
