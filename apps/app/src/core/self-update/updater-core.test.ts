import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHECK_EVERY_MS, type UpdateManifest } from "./manifest.ts";
import { type Downloader, type Installer, type Transfer, type TransferState, UpdaterCore, type UpdaterPorts } from "./updater-core.ts";

const ADDRESS = "https://m.example.com/update";
const SHA = "b".repeat(64);
const published = (versionCode: number, sha256 = SHA, size = 1000) => ({
  versionCode,
  versionName: "1.0.0",
  url: `/dl-x/sylo-dev-${versionCode}.apk`,
  sha256,
  size,
});

type Step = { state: TransferState; written: number };

/**
 * A phone that can be told what it has, with every call it receives kept. The system's transfer moves one step each time the machine
 * waits a poll (`steps`; once they are spent it is done), so a test says what the system did meanwhile: ran, paused, failed, finished.
 */
function device(overrides: Partial<UpdaterPorts> = {}, installerOverrides: Partial<Installer> = {}, steps: Step[] = [{ state: "running", written: 500 }]) {
  const calls: string[] = [];
  let clock = 1_000_000;
  let active = true;
  const system: { held: (Transfer & { steps: Step[] }) | null } = { held: null };
  const installer: Installer = {
    canInstallPackages: () => true,
    openInstallSettings: () => void calls.push("settings"),
    sha256: async () => SHA,
    installApk: async (path, sha) => void calls.push(`install ${path}${sha === SHA ? "" : " (wrong digest)"}`),
    ...installerOverrides,
  };
  const current = () => system.held?.steps[0] ?? { state: "done" as TransferState, written: 1000 };
  const downloader: Downloader = {
    start: (m: UpdateManifest) => {
      if (system.held !== null && system.held.versionCode === m.versionCode) {
        return system.held;
      }
      calls.push(`start ${m.url}`);
      // the steps are for the first transfer; one started again afterwards simply finishes
      const mine = calls.filter((c) => c.startsWith("start")).length === 1 ? [...steps] : [];
      system.held = {
        id: `t${m.versionCode}`,
        path: `file:///ext/sylo-dev-${m.versionCode}.apk`,
        versionCode: m.versionCode,
        meta: JSON.stringify(m),
        steps: mine,
      };
      return system.held;
    },
    status: () => ({ ...current(), total: 1000 }),
    current: () => system.held,
    cancel: () => {
      calls.push("cancel");
      system.held = null;
    },
    clean: (running) => void calls.push(`clean ${running}`),
    dismissNotice: () => void calls.push("dismiss"),
  };
  const ports: UpdaterPorts = {
    currentBuild: 13,
    manifestAddress: ADDRESS,
    installer,
    downloader,
    isActive: () => active,
    sleep: async () => {
      // one poll passes: the system moves on a step
      system.held?.steps.shift();
    },
    fetchJson: async () => published(14),
    now: () => clock,
    ...overrides,
  };
  return {
    core: new UpdaterCore(ports),
    calls,
    system,
    setActive: (value: boolean) => {
      active = value;
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("checking", () => {
  it("offers a build with a higher versionCode, and says nothing for the same or an older one", async () => {
    const newer = device();
    await newer.core.check({ launch: true });
    expect(newer.core.getSnapshot().phase).toBe("available");
    expect(newer.core.hasUpdate).toBe(true);

    const same = device({ fetchJson: async () => published(13) });
    await same.core.check({ launch: true });
    expect(same.core.getSnapshot().phase).toBe("current");
    expect(same.core.hasUpdate).toBe(false);
  });

  it("is unreadable, not newer, when the manifest is bad JSON or fails the rules", async () => {
    for (const answer of ["{", { versionCode: 14 }, { ...published(14), sha256: "nope" }]) {
      const { core } = device({
        fetchJson: async () => {
          if (answer === "{") {
            throw new SyntaxError("Unexpected end of JSON input");
          }
          return answer;
        },
      });
      await core.check({ launch: true });
      expect(core.getSnapshot().phase).toBe("idle");
      expect(core.getSnapshot().checkError).toMatch(/^Couldn't check: /);
      expect(core.hasUpdate).toBe(false);
    }
  });

  it("takes a 404 as nothing published", async () => {
    const { core } = device({
      fetchJson: async () => {
        throw Object.assign(new Error("not found"), { status: 404 });
      },
    });
    await core.check({ launch: true });
    expect(core.getSnapshot()).toMatchObject({ phase: "current", manifest: null, checkError: undefined });
  });

  it("asks at most every ten minutes when the app comes to the front, but always at launch and when asked", async () => {
    let asked = 0;
    const d = device({
      fetchJson: async () => {
        asked += 1;
        return published(13);
      },
    });
    await d.core.check({ launch: true });
    await d.core.check();
    expect(asked).toBe(1);
    d.advance(CHECK_EVERY_MS);
    await d.core.check();
    expect(asked).toBe(2);
    await d.core.check({ force: true });
    await d.core.check({ launch: true });
    expect(asked).toBe(4);
  });

  it("keeps a newer build it already knows on offer when a later check fails", async () => {
    const fetchJson = vi.fn(async () => published(14));
    const d = device({ fetchJson });
    await d.core.check({ launch: true });
    fetchJson.mockRejectedValueOnce(new Error("No signal."));
    await d.core.check({ force: true });
    expect(d.core.getSnapshot()).toMatchObject({ phase: "available", checkError: "Couldn't check: no signal." });
  });

  it("does nothing in a build with no installer, no address or no version", async () => {
    for (const none of [{ installer: null }, { manifestAddress: null }, { currentBuild: null }]) {
      const asked = vi.fn(async () => published(14));
      const { core } = device({ ...none, fetchJson: asked });
      expect(core.enabled).toBe(false);
      await core.check({ force: true });
      core.start();
      expect(asked).not.toHaveBeenCalled();
      expect(core.getSnapshot().phase).toBe("idle");
    }
  });
});

describe("updating", () => {
  it("hands the download to the system, follows it, verifies the digest and hands the file to the installer", async () => {
    const d = device();
    await d.core.check({ launch: true });
    const seen: number[] = [];
    d.core.subscribe(() => seen.push(d.core.getSnapshot().progress));
    await d.core.update();
    expect(d.calls).toEqual(["start https://m.example.com/dl-x/sylo-dev-14.apk", "dismiss", "install file:///ext/sylo-dev-14.apk"]);
    expect(d.core.getSnapshot().phase).toBe("installing");
    expect(seen).toContain(0.5);
  });

  it("refuses a download whose digest does not match, and removes it", async () => {
    const d = device({}, { sha256: async () => "c".repeat(64) });
    await d.core.check({ launch: true });
    await d.core.update();
    expect(d.core.getSnapshot()).toMatchObject({ phase: "error", error: "The download didn't match what was published. Try again." });
    expect(d.calls.some((c) => c.startsWith("install"))).toBe(false);
    expect(d.system.held).toBeNull();
  });

  it("downloads the newest build, not the one an hours-old check named, which the server may no longer hold", async () => {
    let newest = 14;
    const d = device({ fetchJson: async () => published(newest) });
    await d.core.check({ launch: true });
    newest = 16;
    await d.core.update();
    expect(d.calls[0]).toBe("start https://m.example.com/dl-x/sylo-dev-16.apk");
    expect(d.calls.at(-1)).toBe("install file:///ext/sylo-dev-16.apk");
  });

  it("falls back to the manifest it holds when the newest cannot be read", async () => {
    const fetchJson = vi.fn(async () => published(14));
    const d = device({ fetchJson });
    await d.core.check({ launch: true });
    fetchJson.mockRejectedValueOnce(new Error("offline"));
    await d.core.update();
    expect(d.calls[0]).toBe("start https://m.example.com/dl-x/sylo-dev-14.apk");
  });

  it("says a transfer the system gave up on in words, and a second press starts it again", async () => {
    const d = device({}, {}, [
      { state: "running", written: 300 },
      { state: "failed", written: 300 },
    ]);
    await d.core.check({ launch: true });
    await d.core.update();
    expect(d.core.getSnapshot()).toMatchObject({ phase: "error", error: "The download stopped. Try again." });
    expect(d.system.held).toBeNull();
    await d.core.update();
    expect(d.calls.filter((c) => c.startsWith("start"))).toHaveLength(2);
    expect(d.core.getSnapshot().phase).toBe("installing");
  });

  it("says so when the system cannot start the transfer", async () => {
    const broken = device({
      downloader: {
        start: () => {
          throw new Error("No storage to download the update to.");
        },
        status: () => ({ state: "gone", written: 0, total: -1 }),
        current: () => null,
        cancel: () => undefined,
        clean: () => undefined,
        dismissNotice: () => undefined,
      },
    });
    await broken.core.check({ launch: true });
    await broken.core.update();
    expect(broken.core.getSnapshot()).toMatchObject({ phase: "error", error: "No storage to download the update to." });
  });

  it("shows a transfer waiting for the network as waiting, and carries on when it is back", async () => {
    const d = device({}, {}, [
      { state: "running", written: 400 },
      { state: "paused", written: 400 },
      { state: "running", written: 700 },
    ]);
    await d.core.check({ launch: true });
    const seen: { waiting: boolean | undefined; progress: number }[] = [];
    d.core.subscribe(() => {
      const { waiting, progress } = d.core.getSnapshot();
      seen.push({ waiting, progress });
    });
    await d.core.update();
    expect(seen).toContainEqual({ waiting: true, progress: 0.4 });
    expect(seen).toContainEqual({ waiting: false, progress: 0.7 });
    expect(d.core.getSnapshot().phase).toBe("installing");
  });

  it("asks for the permission first when installs are not allowed, then installs by itself on coming back with it", async () => {
    let allowed = false;
    const d = device({}, { canInstallPackages: () => allowed });
    await d.core.check({ launch: true });
    await d.core.update();
    expect(d.core.getSnapshot().phase).toBe("permission");
    d.core.openPermission();
    expect(d.calls).toContain("settings");
    d.core.foreground();
    expect(d.core.getSnapshot().phase).toBe("permission");
    allowed = true;
    d.core.foreground();
    expect(d.core.getSnapshot().phase).toBe("installing");
    expect(d.calls.at(-1)).toBe("install file:///ext/sylo-dev-14.apk");
  });

  it("goes back to ready when the installer was closed without installing", async () => {
    const d = device();
    await d.core.check({ launch: true });
    await d.core.update();
    d.core.foreground();
    expect(d.core.getSnapshot().phase).toBe("ready");
    d.core.install();
    expect(d.core.getSnapshot().phase).toBe("installing");
  });

  it("does not let a background check push over a download that waits", async () => {
    const d = device({}, { canInstallPackages: () => false });
    await d.core.check({ launch: true });
    await d.core.update();
    d.advance(CHECK_EVERY_MS);
    await d.core.check();
    expect(d.core.getSnapshot().phase).toBe("permission");
  });
});

describe("the installer's copy", () => {
  it("says why when the copy is not the published build, and offers to try again", async () => {
    const d = device({}, { installApk: async () => Promise.reject(new Error("The download changed after it was checked. Try again.")) });
    await d.core.check({ launch: true });
    await d.core.update();
    await vi.waitFor(() => expect(d.core.getSnapshot().phase).toBe("error"));
    expect(d.core.getSnapshot().error).toBe("The download changed after it was checked. Try again.");
  });

  it("stays installing while the copy is made, and the card is not stuck on a thrown call", async () => {
    let finish: () => void = () => undefined;
    const d = device({}, { installApk: () => new Promise<void>((resolve) => (finish = resolve)) });
    await d.core.check({ launch: true });
    await d.core.update();
    expect(d.core.getSnapshot().phase).toBe("installing");
    finish();
    await Promise.resolve();
    expect(d.core.getSnapshot().phase).toBe("installing");
    const thrown = device(
      {},
      {
        installApk: () => {
          throw new Error("No installer.");
        },
      },
    );
    await thrown.core.check({ launch: true });
    await thrown.core.update();
    expect(thrown.core.getSnapshot()).toMatchObject({ phase: "error", error: "No installer." });
  });
});

describe("a download that finishes with the app in the background", () => {
  it("waits as ready, with its Install card, instead of opening the installer where Android would refuse it", async () => {
    const d = device();
    await d.core.check({ launch: true });
    d.setActive(false);
    await d.core.update();
    expect(d.core.getSnapshot().phase).toBe("ready");
    expect(d.calls.some((c) => c.startsWith("install"))).toBe(false);
    // back in front: the notification that said so goes, and the one tap installs
    d.setActive(true);
    d.core.foreground();
    expect(d.calls.at(-1)).toBe("dismiss");
    d.core.install();
    expect(d.calls.at(-1)).toBe("install file:///ext/sylo-dev-14.apk");
  });
});

describe("a transfer the system kept while the app was closed", () => {
  const kept = (versionCode: number) => ({ ...published(versionCode), url: `https://m.example.com/dl-x/sylo-dev-${versionCode}.apk` });
  const heldBy = (d: ReturnType<typeof device>, versionCode: number, steps: Step[]) => {
    d.system.held = { id: `t${versionCode}`, path: `file:///ext/sylo-dev-${versionCode}.apk`, versionCode, meta: JSON.stringify(kept(versionCode)), steps };
  };

  it("is picked up at launch from the system's own record, with nothing else remembered, and followed to Install without opening the installer by itself", async () => {
    const d = device();
    heldBy(d, 14, [{ state: "running", written: 200 }]);
    d.core.start();
    expect(d.core.getSnapshot()).toMatchObject({ phase: "downloading", manifest: { versionCode: 14 } });
    await vi.waitFor(() => expect(d.core.getSnapshot().phase).toBe("ready"));
    expect(d.calls.some((c) => c.startsWith("install"))).toBe(false);
    expect(d.calls).toContain("dismiss");
  });

  it("is picked up when the app comes to the front and the follower that ran before it is gone", async () => {
    const d = device();
    await d.core.check({ launch: true });
    heldBy(d, 14, []);
    d.core.foreground();
    await vi.waitFor(() => expect(d.core.getSnapshot().phase).toBe("ready"));
  });

  it("finished while the app was away is checked against the digest before it is offered", async () => {
    const d = device({}, { sha256: async () => "c".repeat(64) });
    heldBy(d, 14, []);
    d.core.start();
    await vi.waitFor(() => expect(d.core.getSnapshot().phase).toBe("error"));
    expect(d.core.getSnapshot().error).toMatch(/didn't match/);
    expect(d.system.held).toBeNull();
  });

  it("is dropped when it is for a build this one already is, or older", () => {
    const d = device();
    heldBy(d, 13, []);
    d.core.start();
    expect(d.core.getSnapshot().phase).not.toBe("downloading");
    expect(d.calls).toContain("cancel");
  });

  it("is dropped when it does not read as this host's manifest", () => {
    const d = device();
    d.system.held = {
      id: "t14",
      path: "file:///ext/x.apk",
      versionCode: 14,
      meta: JSON.stringify({ ...kept(14), url: "https://evil.example.com/dl-x/sylo-dev-14.apk" }),
      steps: [],
    };
    d.core.start();
    expect(d.core.getSnapshot().phase).not.toBe("downloading");
    expect(d.calls).toContain("cancel");
  });

  it("is dropped, and the newer offer stands, when a newer build has since been published", async () => {
    const d = device({ fetchJson: async () => published(15) });
    await d.core.check({ launch: true });
    heldBy(d, 14, [{ state: "running", written: 200 }]);
    d.core.foreground();
    expect(d.calls).toContain("cancel");
    expect(d.core.getSnapshot()).toMatchObject({ phase: "available", manifest: { versionCode: 15 } });
  });

  it("is not looked for twice at once", async () => {
    const d = device();
    heldBy(d, 14, [
      { state: "running", written: 200 },
      { state: "running", written: 300 },
    ]);
    d.core.start();
    d.core.foreground();
    d.core.resume();
    await vi.waitFor(() => expect(d.core.getSnapshot().phase).toBe("ready"));
    expect(d.calls.filter((c) => c === "dismiss")).toHaveLength(1);
  });

  it("leaves a transfer that has vanished from the system as the offer it was", async () => {
    const d = device();
    d.core.restoreKnown(kept(14));
    d.core.resume();
    expect(d.core.getSnapshot().phase).toBe("available");
  });
});

describe("a launch", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears a spent download and checks, and a failed launch check tries again twice before it leaves it to the next foreground", async () => {
    let asked = 0;
    const d = device({
      fetchJson: async () => {
        asked += 1;
        throw new Error("No signal.");
      },
    });
    d.core.start();
    expect(d.calls).toEqual(["clean 13"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toBe(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(asked).toBe(2);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(asked).toBe(3);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked).toBe(3);
    d.core.stop();
  });
});

describe("an offer kept from an earlier run", () => {
  const kept = (versionCode: number, url = `https://m.example.com/dl-x/sylo-dev-${versionCode}.apk`) => ({ ...published(versionCode), url });

  it("is offered before any check, so the strip is there from the first frame", () => {
    const d = device();
    d.core.restoreKnown(kept(14));
    expect(d.core.getSnapshot().phase).toBe("available");
    expect(d.core.getSnapshot().manifest?.url).toBe("https://m.example.com/dl-x/sylo-dev-14.apk");
  });

  it("is ignored when it is not newer, is from another host, or does not read as a manifest", () => {
    for (const raw of [
      kept(13),
      kept(14, "https://evil.example.com/dl-x/sylo-dev-14.apk"),
      kept(14, "https://x.example.com/dl-x/sylo-dev-14.apk"),
      { ...kept(14), sha256: "nope" },
      "14",
      null,
    ]) {
      const d = device();
      d.core.restoreKnown(raw);
      expect(d.core.getSnapshot().phase).toBe("idle");
    }
  });

  it("stays on offer, without a checking blink, while the launch check reads behind it", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const d = device({ fetchJson: () => new Promise((resolve) => (answer = resolve)) });
    d.core.restoreKnown(kept(14));
    const check = d.core.check({ launch: true });
    expect(d.core.getSnapshot().phase).toBe("available");
    answer(published(15));
    await check;
    expect(d.core.getSnapshot()).toMatchObject({ phase: "available", manifest: { versionCode: 15 } });
  });

  it("stays on offer each time the app comes to the front, and when a forced check finds the same build again", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const d = device({ fetchJson: () => new Promise((resolve) => (answer = resolve)) });
    d.core.restoreKnown(kept(14));
    const phases: string[] = [];
    d.core.subscribe(() => phases.push(d.core.getSnapshot().phase));
    d.advance(11 * 60_000);
    d.core.foreground();
    expect(d.core.getSnapshot().phase).toBe("available");
    answer(published(14));
    await Promise.resolve();
    await Promise.resolve();
    expect(d.core.getSnapshot().phase).toBe("available");
    // never a moment of anything else between the foreground check and its answer
    expect(phases.every((phase) => phase === "available")).toBe(true);
  });

  it("takes nothing once the machine has moved on from idle", async () => {
    const d = device();
    await d.core.check({ launch: true });
    d.core.restoreKnown(kept(20));
    expect(d.core.getSnapshot().manifest?.versionCode).toBe(14);
  });

  it("takes a press of Update made while a check reads: the strip turns busy at once and the download starts when the check ends", async () => {
    let answer: (value: unknown) => void = () => undefined;
    let reads = 0;
    const d = device({
      fetchJson: () => {
        reads += 1;
        return reads === 1 ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(published(14));
      },
    });
    d.core.restoreKnown(kept(14));
    const check = d.core.check({ launch: true });
    await d.core.update();
    // nothing runs beside the check, but the person sees the tap took
    expect(d.core.getSnapshot().phase).toBe("downloading");
    expect(d.calls.filter((c) => c.startsWith("start"))).toEqual([]);
    await d.core.update();
    answer(published(14));
    await check;
    // the check is over and the queued download reads the newest manifest: still busy, so a press now starts nothing
    expect(d.core.getSnapshot().phase).toBe("downloading");
    await d.core.update();
    await vi.waitFor(() => expect(d.core.getSnapshot().phase).toBe("installing"));
    await d.core.update();
    expect(d.calls.filter((c) => c.startsWith("start"))).toHaveLength(1);
    expect(d.calls.filter((c) => c.startsWith("install"))).toHaveLength(1);
  });

  it("drops a press made during a check when the check finds the offer is gone", async () => {
    let answer: (value: unknown) => void = () => undefined;
    const d = device({ fetchJson: () => new Promise((resolve) => (answer = resolve)) });
    d.core.restoreKnown(kept(14));
    const check = d.core.check({ launch: true });
    await d.core.update();
    answer(published(13));
    await check;
    expect(d.core.getSnapshot().phase).toBe("current");
    expect(d.calls.filter((c) => c.startsWith("start"))).toEqual([]);
  });
});
