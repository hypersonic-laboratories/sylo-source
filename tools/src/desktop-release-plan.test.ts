import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_EDGE_CONNECT, STAGING_EDGE_CONNECT } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import {
  crateVersion,
  hasProduction,
  LINUX,
  outputs,
  PRODUCTION_WITHOUT_LINUX,
  planRelease,
  Refused,
  type Run,
  WINDOWS_UNSIGNED,
} from "./desktop-release-plan.ts";

// The release workflow's plan job (.github/workflows/desktop-release.yml): which switches turn what on, and what production refuses.
const OFF = { macSigning: "", winSigning: "", publishStaging: "", publishProduction: "" };
const ON = { macSigning: "on", winSigning: "on", publishStaging: "on", publishProduction: "on" };
const PUSH: Run = {
  event: "push",
  channel: "staging",
  promote: "",
  ref: "refs/heads/main",
  run: "4321",
  actor: "someone",
  triggeringActor: "someone",
  releasers: "",
  switches: OFF,
  crateVersion: "1.4.0",
  releaseTags: [],
  appHasProduction: false,
};
const PRODUCTION: Run = {
  ...PUSH,
  event: "workflow_dispatch",
  channel: "production",
  ref: "refs/tags/desktop-v1.4.0",
  run: "12",
  actor: "owner",
  triggeringActor: "owner",
  releasers: "owner, lead",
  switches: ON,
  releaseTags: ["desktop-v1.3.0", "desktop-v1.3.9", "desktop-v1.4.0"],
  appHasProduction: true,
};

const refusal = (run: Run): string => {
  try {
    planRelease(run);
  } catch (error) {
    expect(error).toBeInstanceOf(Refused);
    return (error as Error).message;
  }
  throw new Error("the plan didn't refuse");
};

describe("main's staging release", () => {
  it("publishes unless its switch is off, with the version of this run, signed as the switches say", () => {
    const plan = planRelease({ ...PUSH, switches: { ...OFF, macSigning: "on" } });
    expect(plan).toMatchObject({
      mode: "release",
      channel: "staging",
      version: "1.4.0-staging.4321",
      run: "4321",
      macSign: true,
      winSign: false,
      linux: true,
      publish: true,
      edgeUrl: STAGING_EDGE_CONNECT,
    });
    expect(plan.notices).toEqual(["WIN_SIGNING isn't on: Windows' setup isn't signed (staging calls it a test build)"]);
    expect(plan.warnings).toEqual([]);
  });

  it("builds and publishes Linux as it always has, whatever its switches, and says nothing of it", () => {
    expect(LINUX.staging).toBe(true);
    for (const switches of [ON, { ...OFF, macSigning: "on" }, { ...OFF, publishStaging: "off" }, { ...ON, publishStaging: "off" }]) {
      for (const event of ["push", "workflow_dispatch"]) {
        const plan = planRelease({ ...PUSH, event, switches });
        const said = JSON.stringify(switches);
        expect(plan.linux, `${event} ${said}`).toBe(true);
        expect(outputs(plan).split("\n"), `${event} ${said}`).toContain("linux=true");
        expect([...plan.notices, ...plan.warnings].join("\n"), `${event} ${said}`).not.toMatch(/Linux/);
      }
    }
  });

  it("warns of nothing, whatever its switches: an unsigned setup is a notice there, as it always was", () => {
    for (const winSigning of ["", "on"]) {
      for (const publishStaging of ["", "off"]) {
        const switches = { ...OFF, macSigning: "on", winSigning, publishStaging };
        expect(planRelease({ ...PUSH, switches }).warnings, `${winSigning} ${publishStaging}`).toEqual([]);
        expect(planRelease({ ...PUSH, event: "workflow_dispatch", switches }).warnings, `by hand ${winSigning} ${publishStaging}`).toEqual([]);
      }
    }
  });

  it("publishes with its switch unset or anything but off, and is a dry run only with it off, which goes end to end unsigned", () => {
    for (const publishStaging of ["", "on", "yes", "OFF"]) {
      expect(planRelease({ ...PUSH, switches: { ...OFF, macSigning: "on", publishStaging } }).publish, publishStaging).toBe(true);
    }
    const plan = planRelease({ ...PUSH, switches: { ...OFF, publishStaging: "off" } });
    expect(plan).toMatchObject({ publish: false, macSign: false, winSign: false });
    expect(plan.notices).toEqual([
      "DESKTOP_PUBLISH_STAGING is off: a dry run, whose bucket layout is kept, and nothing is published",
      "MAC_SIGNING isn't on: the Mac's build is signed ad hoc and not notarized",
      "WIN_SIGNING isn't on: Windows' setup isn't signed (staging calls it a test build)",
    ]);
  });

  it("never publishes a Mac build that isn't Developer ID signed and notarized", () => {
    expect(refusal(PUSH)).toContain("staging publishes only a Developer ID signed");
    expect(refusal({ ...PUSH, switches: { ...OFF, publishStaging: "on" } })).toContain("or set DESKTOP_PUBLISH_STAGING to off");
  });

  it("is staging's alone from a push, and from main alone", () => {
    expect(refusal({ ...PUSH, channel: "production" })).toContain("a push runs staging's release from main alone");
    expect(refusal({ ...PUSH, promote: "1.4.0" })).toContain("a push runs staging's release from main alone");
    expect(refusal({ ...PUSH, ref: "refs/heads/other" })).toContain("a push runs staging's release from main alone");
    expect(refusal({ ...PUSH, event: "pull_request" })).toContain("not on pull_request");
  });
});

describe("a staging run by hand", () => {
  it("is a rehearsal whatever the switch says: built, signed as the switches say, never published", () => {
    const plan = planRelease({ ...PUSH, event: "workflow_dispatch", run: "7", switches: ON });
    expect(plan).toMatchObject({ publish: false, macSign: true, winSign: true, linux: true, version: "1.4.0-staging.7" });
    expect(plan.notices[0]).toContain("a staging run by hand is a rehearsal");
  });

  it("can't promote: staging promotes what it publishes", () => {
    expect(refusal({ ...PUSH, event: "workflow_dispatch", promote: "1.4.0" })).toContain("promote is production's");
  });
});

describe("a production release", () => {
  it("runs from its tag, by a releaser, and publishes signed builds", () => {
    const plan = planRelease(PRODUCTION);
    expect(plan).toMatchObject({
      mode: "release",
      channel: "production",
      version: "1.4.0",
      macSign: true,
      winSign: true,
      linux: false,
      publish: true,
      edgeUrl: PRODUCTION_EDGE_CONNECT,
    });
    expect(plan.notices).toEqual([PRODUCTION_WITHOUT_LINUX]);
    expect(plan.warnings).toEqual([]);
  });

  it("builds and publishes no Linux yet, whatever its switches, and says so as a notice, never a warning", () => {
    expect(LINUX.production).toBe(false);
    for (const switches of [ON, OFF, { ...ON, winSigning: "" }, { ...ON, publishProduction: "" }, { ...OFF, macSigning: "on" }]) {
      const plan = planRelease({ ...PRODUCTION, switches });
      const said = JSON.stringify(switches);
      expect(plan.linux, said).toBe(false);
      expect(outputs(plan).split("\n"), said).toContain("linux=false");
      const linuxNotices = plan.notices.filter((notice) => notice === PRODUCTION_WITHOUT_LINUX);
      expect(linuxNotices, said).toHaveLength(1);
      expect(plan.warnings.join("\n"), said).not.toMatch(/Linux/);
    }
    expect(PRODUCTION_WITHOUT_LINUX).toMatch(/^Linux isn't part of production's release yet/);
    expect(PRODUCTION_WITHOUT_LINUX).toContain("no GPG key is needed");
  });

  it("publishes Windows' setup unsigned while WIN_SIGNING is off, with the Mac's signed, and says so as a warning", () => {
    for (const winSigning of ["", "off", "ON", "true"]) {
      const plan = planRelease({ ...PRODUCTION, switches: { ...ON, winSigning } });
      expect(plan, winSigning).toMatchObject({ mode: "release", channel: "production", version: "1.4.0", macSign: true, winSign: false, publish: true });
      expect(plan.warnings, winSigning).toEqual([WINDOWS_UNSIGNED]);
      expect(plan.notices, winSigning).toEqual([PRODUCTION_WITHOUT_LINUX]);
      expect(outputs(plan).split("\n"), winSigning).toEqual(expect.arrayContaining(["mac-sign=true", "win-sign=false", "publish=true"]));
    }
    expect(WINDOWS_UNSIGNED).toContain("NOT signed");
    expect(WINDOWS_UNSIGNED).toContain("Windows shows its own warning");
  });

  it("takes its version from its tag, whatever the crate's says, so a release changes no file", () => {
    for (const crate of ["0.0.0", "1.4.0", "9.9.9"]) {
      const plan = planRelease({
        ...PRODUCTION,
        crateVersion: crate,
        ref: "refs/tags/desktop-v2.0.13",
        releaseTags: [...PRODUCTION.releaseTags, "desktop-v2.0.13"],
      });
      expect(plan, crate).toMatchObject({ mode: "release", channel: "production", version: "2.0.13", publish: true });
      expect(outputs(plan).split("\n"), crate).toEqual(expect.arrayContaining(["version=2.0.13", "release-version=2.0.13"]));
    }
    // The first release there is, with no other tag to be above.
    expect(planRelease({ ...PRODUCTION, ref: "refs/tags/desktop-v0.1.0", releaseTags: ["desktop-v0.1.0"] }).version).toBe("0.1.0");
  });

  it("refuses any ref but a tag that names a version, X.Y.Z and nothing more", () => {
    const refs = [
      "refs/heads/main",
      "refs/heads/desktop-v1.4.0",
      "refs/tags/prod-2026-01-01-1",
      "refs/tags/desktop-v",
      "refs/tags/desktop-v1.4",
      "refs/tags/desktop-v1.4.0.1",
      "refs/tags/desktop-v1.4.0-rc.1",
      "refs/tags/desktop-v01.4.0",
      "refs/tags/desktop-v1.4.10000",
      "refs/tags/desktop-v1.4.0/x",
      "refs/tags/desktop-v1.4.0\n",
      "refs/tags/v1.4.0",
    ];
    for (const ref of refs) {
      const tag = ref.replace("refs/tags/", "");
      expect(refusal({ ...PRODUCTION, ref, releaseTags: [...PRODUCTION.releaseTags, tag] }), ref).toContain(
        "a production release runs from its tag, refs/tags/desktop-vX.Y.Z",
      );
    }
  });

  it("refuses a tag that isn't above every other release tag: a version is never reused and never goes down", () => {
    const tagged = (version: string, others: readonly string[]): Run => ({
      ...PRODUCTION,
      ref: `refs/tags/desktop-v${version}`,
      releaseTags: [...others, `desktop-v${version}`],
    });
    expect(refusal(tagged("1.3.8", ["desktop-v1.3.9"]))).toContain("desktop-v1.3.8 isn't above every other release tag (desktop-v1.3.9)");
    expect(refusal(tagged("1.9.0", ["desktop-v1.10.0"]))).toContain("isn't above every other release tag (desktop-v1.10.0)");
    expect(refusal(tagged("9.0.0", ["desktop-v10.0.0", "desktop-v2.0.0"]))).toContain("(desktop-v10.0.0)");
    expect(refusal(tagged("0.0.0", ["desktop-v0.0.1", "desktop-v0.1.0"]))).toContain("(desktop-v0.0.1, desktop-v0.1.0)");
    // Numbers, not text: 1.10.0 is above 1.9.0, and 10.0.0 above 9.9.9.
    expect(planRelease(tagged("1.10.0", ["desktop-v1.9.0", "desktop-v1.9.9999"])).version).toBe("1.10.0");
    expect(planRelease(tagged("10.0.0", ["desktop-v9.9.9"])).version).toBe("10.0.0");
    // A tag that names no version is no release's, and is not counted.
    expect(planRelease(tagged("1.4.1", ["desktop-v1.4.0", "desktop-vnext", "desktop-v9.9", "prod-2026-01-01-1"])).version).toBe("1.4.1");
  });

  it("refuses when the checkout doesn't hold the run's own tag, so a checkout without tags never passes with nothing to compare", () => {
    expect(refusal({ ...PRODUCTION, releaseTags: [] })).toContain("the checkout holds no tag desktop-v1.4.0");
    expect(refusal({ ...PRODUCTION, releaseTags: ["desktop-v1.3.9"] })).toContain("the checkout holds no tag desktop-v1.4.0");
  });

  it("refuses anyone outside DESKTOP_RELEASERS, as actor or as the one who re-ran it, and everyone while the list is unset", () => {
    expect(refusal({ ...PRODUCTION, actor: "stranger" })).toContain("DESKTOP_RELEASERS");
    expect(refusal({ ...PRODUCTION, triggeringActor: "stranger" })).toContain("DESKTOP_RELEASERS");
    expect(refusal({ ...PRODUCTION, releasers: "" })).toContain("an unset list refuses everyone");
    expect(planRelease({ ...PRODUCTION, actor: "lead", triggeringActor: "lead" }).publish).toBe(true);
  });

  it("refuses to publish a Mac build that isn't signed, whatever Windows' switch says, and is a dry run with its publishing off", () => {
    const refused = "production publishes only a Developer ID signed, notarized Mac build: MAC_SIGNING must be on";
    expect(refusal({ ...PRODUCTION, switches: { ...ON, macSigning: "" } })).toContain(refused);
    expect(refusal({ ...PRODUCTION, switches: { ...ON, macSigning: "", winSigning: "" } })).toContain(refused);
    expect(refusal({ ...PRODUCTION, switches: { ...ON, macSigning: "off" } })).toContain(refused);
    const dry = planRelease({ ...PRODUCTION, switches: OFF });
    expect(dry.publish).toBe(false);
    expect(dry.notices).toEqual([
      "DESKTOP_PUBLISH_PRODUCTION isn't on: a dry run, whose bucket layout is kept, and nothing is published",
      "MAC_SIGNING isn't on: the Mac's build is signed ad hoc and not notarized",
      "WIN_SIGNING isn't on: Windows' setup isn't signed",
      PRODUCTION_WITHOUT_LINUX,
    ]);
    expect(dry.warnings).toEqual([]);
  });

  it("waits for the app's production environment", () => {
    expect(refusal({ ...PRODUCTION, appHasProduction: false })).toContain("the app has no production environment yet");
  });
});

describe("a production promote", () => {
  const Promote: Run = { ...PRODUCTION, promote: "1.3.0", ref: "refs/tags/desktop-v1.4.0" };

  it("names the version to put on offer, from any ref, by a releaser, with production's bucket switched on", () => {
    expect(planRelease(Promote)).toMatchObject({ mode: "promote", channel: "production", version: "1.3.0", publish: true });
  });

  it("builds nothing, Linux included, and says nothing of Linux: promote judges the release it finds", () => {
    const plan = planRelease(Promote);
    expect(plan).toMatchObject({ macSign: false, winSign: false, linux: false, notices: [], warnings: [] });
    expect(outputs(plan).split("\n")).toContain("linux=false");
  });

  it("refuses a version that isn't production's, a stranger, and an unswitched bucket", () => {
    expect(refusal({ ...Promote, promote: "1.3.0-staging.2" })).toContain("isn't a production version");
    expect(refusal({ ...Promote, actor: "stranger" })).toContain("A production promote is started only by a login in DESKTOP_RELEASERS");
    for (const ref of ["refs/heads/main", "refs/heads/production", "refs/tags/prod-2026-01-01-1", "refs/tags/desktop-v1.4.0/x", "refs/tags/desktop-v"]) {
      expect(refusal({ ...Promote, ref }), ref).toContain("a production promote runs from a release tag");
    }
    expect(refusal({ ...Promote, switches: { ...ON, publishProduction: "" } })).toContain("DESKTOP_PUBLISH_PRODUCTION isn't on");
  });
});

describe("the plan's inputs", () => {
  it("refuses a channel or run it doesn't know, and a crate version that isn't X.Y.Z", () => {
    expect(refusal({ ...PUSH, channel: "beta" })).toContain("no channel named 'beta'");
    expect(refusal({ ...PUSH, run: "0" })).toContain("not 1 to 65535");
    expect(refusal({ ...PUSH, run: "65536" })).toContain("not 1 to 65535");
    expect(refusal({ ...PUSH, crateVersion: "1.4" })).toContain("not X.Y.Z");
  });

  it("reads the crate's version from its [package] table, and production from the app's environments", () => {
    expect(crateVersion('[package]\nname = "x"\nversion = "2.1.0"\n\n[dependencies]\nversion = "9.9.9"\n')).toBe("2.1.0");
    expect(crateVersion('[dependencies]\nversion = "9.9.9"\n')).toBe("");
    expect(hasProduction('export const ENVIRONMENTS = ["local", "staging"] as const;')).toBe(false);
    expect(hasProduction('export const ENVIRONMENTS = ["local", "staging", "production"] as const;')).toBe(true);
    // As the repository is today: the crate's version is one, and the app has no production yet, so production releases wait.
    const root = new URL("../../", import.meta.url);
    expect(crateVersion(readFileSync(fileURLToPath(new URL("apps/desktop/src-tauri/Cargo.toml", root)), "utf8"))).toMatch(/^\d+\.\d+\.\d+$/);
    expect(typeof hasProduction(readFileSync(fileURLToPath(new URL("apps/app/src/core/config/endpoints.ts", root)), "utf8"))).toBe("boolean");
  });

  it("prints the outputs the jobs read, and from the command line refuses with a workflow error", () => {
    expect(outputs(planRelease({ ...PUSH, switches: { ...OFF, macSigning: "on", publishStaging: "on" } }))).toBe(
      `mode=release\nchannel=staging\nversion=1.4.0-staging.4321\nrelease-version=\nrun=4321\nmac-sign=true\nwin-sign=false\nlinux=true\npublish=true\nedge-url=${STAGING_EDGE_CONNECT}\n`,
    );
    const script = fileURLToPath(new URL("./desktop-release-plan.ts", import.meta.url));
    const run = (env: Record<string, string>) => spawnSync("node", [script], { encoding: "utf8", env: { ...process.env, ...env } });
    const ok = run({ EVENT: "push", CHANNEL: "staging", REF: "refs/heads/main", RUN: "9", MAC_SIGNING: "", DESKTOP_PUBLISH_STAGING: "off" });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain("publish=false\n");
    expect(ok.stdout).toContain(`edge-url=${STAGING_EDGE_CONNECT}\n`);
    expect(ok.stderr).toContain("::notice::DESKTOP_PUBLISH_STAGING is off");
    const refused = run({ EVENT: "workflow_dispatch", CHANNEL: "production", REF: "refs/heads/main", RUN: "9", DESKTOP_RELEASERS: "" });
    expect(refused.status).toBe(1);
    expect(refused.stdout).toBe("");
    expect(refused.stderr).toContain("::error::Refused: A production release is started only by a login in DESKTOP_RELEASERS");
    // The tags come as `git tag --list` prints them, one a line: the run's own must be among them, and none of the others above it.
    const tagged = { EVENT: "workflow_dispatch", CHANNEL: "production", RUN: "9", ACTOR: "owner", TRIGGERING_ACTOR: "owner", DESKTOP_RELEASERS: "owner" };
    const listed = run({ ...tagged, REF: "refs/tags/desktop-v0.2.0", RELEASE_TAGS: "desktop-v0.1.0\ndesktop-v0.2.0\ndesktop-v0.3.0\n" });
    expect(listed.status).toBe(1);
    expect(listed.stderr).toContain("::error::Refused: desktop-v0.2.0 isn't above every other release tag (desktop-v0.3.0)");
    // A tag whose name holds a space other than a line's end is one tag, never two: its second half names no release.
    const spaced = run({ ...tagged, REF: "refs/tags/desktop-v0.2.0", RELEASE_TAGS: "desktop-v0.1.0 desktop-v5.0.0\r\ndesktop-v0.2.0\r\n" });
    expect(spaced.status).toBe(0);
    expect(spaced.stdout).toContain("release-version=0.2.0\n");
    const unlisted = run({ ...tagged, REF: "refs/tags/desktop-v0.2.0", RELEASE_TAGS: "" });
    expect(unlisted.status).toBe(1);
    expect(unlisted.stderr).toContain("::error::Refused: the checkout holds no tag desktop-v0.2.0");
    expect(`${ok.stderr}${refused.stderr}`).not.toContain("::warning::");
  });

  it("from the command line says an unsigned production setup as a workflow warning and in the run's summary, and staging's in neither", () => {
    const script = fileURLToPath(new URL("./desktop-release-plan.ts", import.meta.url));
    const root = new URL("../../", import.meta.url);
    const version = crateVersion(readFileSync(fileURLToPath(new URL("apps/desktop/src-tauri/Cargo.toml", root)), "utf8"));
    const production = hasProduction(readFileSync(fileURLToPath(new URL("apps/app/src/core/config/endpoints.ts", root)), "utf8"));
    const dir = mkdtempSync(join(tmpdir(), "sylo-plan-"));
    try {
      const run = (name: string, env: Record<string, string>) => {
        const summary = join(dir, name);
        const result = spawnSync("node", [script], { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: summary, ...env } });
        let written = "";
        try {
          written = readFileSync(summary, "utf8");
        } catch {
          written = "";
        }
        return { ...result, written };
      };
      const tagged = {
        EVENT: "workflow_dispatch",
        CHANNEL: "production",
        REF: `refs/tags/desktop-v${version}`,
        RELEASE_TAGS: `desktop-v${version}\n`,
        RUN: "9",
        ACTOR: "owner",
        TRIGGERING_ACTOR: "owner",
        DESKTOP_RELEASERS: "owner",
        MAC_SIGNING: "on",
        DESKTOP_PUBLISH_PRODUCTION: "on",
      };
      const unsigned = run("unsigned", { ...tagged, WIN_SIGNING: "" });
      const signed = run("signed", { ...tagged, WIN_SIGNING: "on" });
      if (production) {
        expect(unsigned.status).toBe(0);
        expect(unsigned.stdout.split("\n")).toEqual(expect.arrayContaining(["win-sign=false", "linux=false", "publish=true"]));
        expect(unsigned.stderr).toContain(`::warning::${WINDOWS_UNSIGNED}`);
        // Linux left out is the intended state: a notice in the run, never a warning or a line of the summary.
        expect(unsigned.written).toBe(`> [!WARNING]\n> ${WINDOWS_UNSIGNED}\n\n`);
        expect(signed.status).toBe(0);
        expect(signed.stdout.split("\n")).toEqual(expect.arrayContaining(["win-sign=true", "linux=false", "publish=true"]));
        expect(signed.stderr).toBe(`::notice::${PRODUCTION_WITHOUT_LINUX}\n`);
      } else {
        expect(unsigned.stderr).toContain("the app has no production environment yet");
      }
      expect(signed.stderr).not.toContain("::warning::");
      expect(signed.written).toBe("");
      const staging = run("staging", { EVENT: "push", CHANNEL: "staging", REF: "refs/heads/main", RUN: "9", MAC_SIGNING: "on", WIN_SIGNING: "" });
      expect(staging.status).toBe(0);
      expect(staging.stdout.split("\n")).toContain("linux=true");
      expect(staging.stderr).toBe("::notice::WIN_SIGNING isn't on: Windows' setup isn't signed (staging calls it a test build)\n");
      expect(staging.written).toBe("");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
