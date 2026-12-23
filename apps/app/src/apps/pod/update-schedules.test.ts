// Update on an app from the Hub whose new version adds a schedule (client protocol, rules 1087 and 1094): the sheet has no manifest of that version, so its schedules are signed once
// the version is installed and this device has checked its files, and only the ones the sheet showed. The real hook on a headless root, with a pod that installs what is allowed.
import { appManifest } from "@sylo/bundle/manifest";
import type { BundlesFrame } from "@sylo/protocol/client/frames";
import type { UpdateAdd } from "@sylo/protocol/client/pod-bundles";
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { podFilesHash } from "@/features/apps-host/bundle";
import { hookRoot } from "@/fx/test-hook-root";
import { dataEvents, usageFiles, usageFixtureChat } from "./fixture";
import { resetPodFetch } from "./index";
import type { AppRoutineSigner } from "./schedules";
import { type PodAppState, type PodChat, usePodApp } from "./use-pod-app";

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const base = JSON.parse(new TextDecoder().decode(usageFiles()["sylo.json"])) as { app: { capabilities: { api: string; why: string }[]; server?: object } };

/** The usage app's files with this schedule, as version `version`. */
function filesWith(version: number, schedule: readonly object[]): Record<string, Uint8Array> {
  const manifest = {
    ...base,
    version,
    app: {
      ...base.app,
      capabilities: [
        { api: "background", why: "Refresh" },
        { api: "files", why: "Keep a picture" },
      ],
      server: { entry: "server/index.js", functions: ["refresh", "daily", "sweep"], schedule },
    },
  };
  appManifest.parse(manifest);
  return { ...usageFiles(), "sylo.json": encode(manifest), "server/index.js": new TextEncoder().encode("export {}") };
}

const REFRESH = { run: "refresh", every: "1h" };
const DAILY = { run: "daily", at: ["08:00", "20:30"] };
const SWEEP = { run: "sweep", every: "30m" };
const DAILY_LINE: UpdateAdd = { kind: "run", what: "daily", to: "at 08:00, 20:30" };

/** A pod that holds version 1 with `REFRESH`, offers version 2, and installs it when the grant names it. */
function pod(adds: readonly UpdateAdd[], next: Record<string, Uint8Array>) {
  const scripted = usageFixtureChat();
  const item = scripted.bundles?.items[0];
  if (item === undefined) throw new Error("no app in the fixture");
  const first = filesWith(1, [REFRESH]);
  let files = first;
  let bundles: BundlesFrame = { type: "bundles", on: true, items: [{ ...item, hash: podFilesHash(first), update: { version: 2, adds: [...adds] } }] };
  let grants = [{ app: "usage", version: 1, capabilities: ["background"] }];
  let held: (() => void)[] | undefined;
  const registry = new Set<(frame: BundlesFrame) => void>();
  const events = new Set<Parameters<PodChat["onPodApp"]>[0]>();
  const chat = {
    get bundles() {
      return bundles;
    },
    get appGrants() {
      return { type: "app_grants" as const, apps: grants };
    },
    onBundles: (listener: (frame: BundlesFrame) => void) => {
      registry.add(listener);
      return () => void registry.delete(listener);
    },
    onPodApp: (listener: Parameters<PodChat["onPodApp"]>[0]) => {
      events.add(listener);
      return () => void events.delete(listener);
    },
    bundleGet: (id: string) => {
      const answer = dataEvents(id, files);
      const send = (): void => {
        for (const event of answer) for (const listener of events) listener(event);
      };
      if (held === undefined) queueMicrotask(send);
      else held.push(send);
      return true;
    },
    appGrant: vi.fn((app: string, version: number, capabilities: readonly string[]) => {
      grants = [{ app, version, capabilities: [...capabilities] }];
      files = next;
      const { update: _installed, ...rest } = bundles.items[0] as NonNullable<(typeof bundles.items)[0]>;
      bundles = { ...bundles, items: [{ ...rest, version, hash: podFilesHash(next) }] };
      queueMicrotask(() => {
        for (const listener of registry) listener(bundles);
        for (const listener of events) listener({ kind: "grants", grants: { type: "app_grants", apps: grants } });
      });
      return true;
    }),
  };
  /** Keeps what the pod answers `bundle_get` with from here on until `release`, in the order it was asked. */
  const holdFiles = () => {
    const waiting: (() => void)[] = [];
    held = waiting;
    return {
      held: () => waiting.length,
      release: () => {
        held = undefined;
        for (const send of waiting) send();
      },
    };
  };
  return Object.assign(chat as unknown as PodChat & { appGrant: typeof chat.appGrant }, { holdFiles });
}

let root: ReturnType<typeof hookRoot>;
let state: PodAppState;
let signed: { version: number; run: string; schedule: unknown; scopes: readonly string[] }[];
const sign: AppRoutineSigner = async (_app, version, run, draft) => {
  signed.push({ version, run, schedule: draft.schedule, scopes: draft.scopes });
  return true;
};

function open(chat: PodChat): void {
  const Probe = () => {
    state = usePodApp(chat, "usage", sign);
    return null;
  };
  root.render(createElement(Probe));
}
const settled = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) {
    await new Promise((done) => setTimeout(done, 0));
    root.flush();
  }
};
const accept = (): void => {
  if (state.phase !== "update") throw new Error(`not the update sheet: ${state.phase}`);
  state.accept();
};

beforeEach(() => {
  resetPodFetch();
  signed = [];
  root = hookRoot();
});
afterEach(() => root.unmount());

describe("Update on an app whose new version adds a schedule", () => {
  it("signs the schedule the sheet showed once the version is here, for that version, and not the one that was signed before", async () => {
    const chat = pod([DAILY_LINE], filesWith(2, [REFRESH, DAILY]));
    open(chat);
    await settled();
    expect(signed).toEqual([]);
    accept();
    // nothing is signed from the version that is still installed
    expect(signed).toEqual([]);
    await settled();
    expect(signed).toEqual([{ version: 2, run: "daily", schedule: expect.objectContaining({ at: [480, 1230] }), scopes: ["core"] }]);
    expect(chat.appGrant).toHaveBeenCalledTimes(1);
  });

  it("names files only when the update asked for it and the person allowed it", async () => {
    open(pod([DAILY_LINE, { kind: "use", what: "files" }], filesWith(2, [REFRESH, DAILY])));
    accept();
    await settled();
    expect(signed.map((each) => each.scopes)).toEqual([["core", "files"]]);
  });

  it("signs nothing the sheet did not show: an entry the pod left out, or one at other times", async () => {
    open(
      pod(
        [
          { ...DAILY_LINE, to: "at 08:00" },
          { kind: "use", what: "files" },
        ],
        filesWith(2, [REFRESH, DAILY, SWEEP]),
      ),
    );
    accept();
    await settled();
    expect(state.phase).toBe("ready");
    expect(signed).toEqual([]);
  });

  it("signs an entry on some days only when the sheet showed those days", async () => {
    const weekend = { ...DAILY, days: [6, 7] };
    open(pod([DAILY_LINE, { kind: "use", what: "files" }], filesWith(2, [REFRESH, weekend])));
    accept();
    await settled();
    expect(signed).toEqual([]);
    root.unmount();
    resetPodFetch();
    root = hookRoot();
    open(pod([{ ...DAILY_LINE, to: "at 08:00, 20:30 on Sat, Sun" }], filesWith(2, [REFRESH, weekend])));
    accept();
    await settled();
    expect(signed.map((each) => each.schedule)).toEqual([expect.objectContaining({ at: [480, 1230], days: [6, 7] })]);
  });

  it("signs nothing when the person leaves before the new version's files are here", async () => {
    const chat = pod([DAILY_LINE], filesWith(2, [REFRESH, DAILY]));
    open(chat);
    await settled();
    const answer = chat.holdFiles();
    accept();
    await settled();
    expect(answer.held()).toBe(1);
    root.unmount();
    answer.release();
    await settled();
    expect(signed).toEqual([]);
  });

  it("signs from the new version's files though the old version's are still on their way", async () => {
    const chat = pod([DAILY_LINE], filesWith(2, [REFRESH, DAILY]));
    const answer = chat.holdFiles();
    open(chat);
    await settled();
    accept();
    await settled();
    expect(answer.held()).toBe(2);
    answer.release();
    await settled();
    expect(signed.map((each) => each.run)).toEqual(["daily"]);
  });

  it("signs once, though the registry says the same again", async () => {
    const chat = pod([DAILY_LINE], filesWith(2, [REFRESH, DAILY]));
    open(chat);
    accept();
    await settled();
    root.unmount();
    root = hookRoot();
    open(chat);
    await settled();
    expect(signed).toHaveLength(1);
  });

  it("signs nothing for Not now", async () => {
    open(pod([DAILY_LINE], filesWith(2, [REFRESH, DAILY])));
    if (state.phase === "update") state.notNow();
    await settled();
    expect(signed).toEqual([]);
  });
});
