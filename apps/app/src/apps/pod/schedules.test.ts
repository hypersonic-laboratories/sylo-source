// Allow on a pod app: `app_grant` first, then one routine intent signed from the verified manifest for each schedule entry that has a signed form, each sent as `app_routine`. A
// device that cannot sign still sends the grant and nothing more; no card is asked for. The signer is a stub: the signing itself is tested against the real core in routines.
import { appManifest } from "@sylo/bundle/manifest";
import { routineTimes } from "@sylo/bundle/schedule";
import { describe, expect, it } from "vitest";

import { sheetCapabilities } from "./index";
import { allowApp, scheduleWords } from "./schedules";

const manifest = appManifest.parse({
  sylo: 1,
  kind: "app",
  id: "usage",
  version: 1,
  title: "Usage",
  subtitle: "Limits",
  description: "Shows limits.",
  by: "Me",
  can: ["Read"],
  cannot: ["Write"],
  app: {
    view: "view/index.html",
    capabilities: [
      { api: "background", why: "Refresh" },
      { api: "files", why: "Keep a picture" },
    ],
    server: {
      entry: "server/index.js",
      functions: ["refresh", "daily", "fast"],
      schedule: [
        { run: "refresh", every: "30m" },
        { run: "daily", at: ["08:00", "20:30"], days: [1, 2, 3, 4, 5] },
        { run: "fast", every: "15m" },
      ],
    },
  },
});

/** A chat and a signer that write what they were asked, in order. */
function rig(sign: "signs" | "cancelled" | "throws" = "signs") {
  const order: string[] = [];
  const drafts: { run: string; schedule: unknown; scopes: readonly string[] }[] = [];
  const chat = {
    appGrant: (app: string, version: number, capabilities: readonly string[]) => {
      order.push(`app_grant ${app} v${version} ${capabilities.join(",")}`);
      return true;
    },
  };
  const signer = async (app: string, version: number, run: string, draft: { schedule: unknown; scopes: readonly string[] }) => {
    if (sign === "throws") throw new Error("no key");
    if (sign === "cancelled") return false;
    drafts.push({ run, ...draft });
    order.push(`app_routine ${app} v${version} ${run}`);
    return true;
  };
  return { chat, signer, order, drafts };
}

const app = { id: "usage", version: 3, manifest, granted: ["background", "files"] };

describe("Allow on an app with a schedule", () => {
  it("sends app_grant, then signs and sends one routine for each entry with a signed form, built from the manifest", async () => {
    const r = rig();
    const allowed = allowApp(r.chat, r.signer, app, "Europe/Lisbon");
    const result = { granted: allowed.granted, schedules: await allowed.schedules };
    expect(r.order).toEqual(["app_grant usage v3 background,files", "app_routine usage v3 refresh", "app_routine usage v3 daily"]);
    expect(result).toEqual({
      granted: true,
      schedules: [
        { run: "refresh", sent: true },
        { run: "daily", sent: true },
      ],
    });
    expect(r.drafts[0]).toEqual({ run: "refresh", schedule: routineTimes({ run: "refresh", every: "30m" }, "Europe/Lisbon"), scopes: ["core", "files"] });
    expect(r.drafts[1]?.schedule).toEqual({ tz: "Europe/Lisbon", at: [480, 1230], days: [1, 2, 3, 4, 5] });
  });

  it("names core alone when files was not allowed, and signs nothing when background was not", async () => {
    const some = rig();
    await allowApp(some.chat, some.signer, { ...app, granted: ["background"] }, "UTC").schedules;
    expect(some.drafts.every((draft) => draft.scopes.join() === "core")).toBe(true);
    const none = rig();
    await allowApp(none.chat, none.signer, { ...app, granted: ["files"] }, "UTC").schedules;
    expect(none.order).toEqual(["app_grant usage v3 files"]);
  });

  it.each(["cancelled", "throws"] as const)("still sends app_grant, and no app_routine, when the device cannot sign (%s)", async (how) => {
    const r = rig(how);
    const allowed = allowApp(r.chat, r.signer, app, "UTC");
    const schedules = await allowed.schedules;
    expect(r.order).toEqual(["app_grant usage v3 background,files"]);
    expect(allowed.granted).toBe(true);
    expect(schedules.every((each) => !each.sent)).toBe(true);
  });

  it("sends nothing at all, and signs nothing, when the grant itself could not be sent", async () => {
    const r = rig();
    const allowed = allowApp({ appGrant: () => false }, r.signer, app, "UTC");
    expect(allowed.granted).toBe(false);
    expect(await allowed.schedules).toEqual([]);
    expect(r.order).toEqual([]);
  });
});

describe("the schedule in plain words", () => {
  it("says each entry, and that a signed form goes on while the phone is closed", () => {
    expect(scheduleWords(manifest.app)).toBe(
      "Checks every 30 minutes, also while your phone is closed. Runs at 08:00 and 20:30 on weekdays, also while your phone is closed. Checks every 15 minutes while Sylo is open",
    );
  });

  it("is absent for an app with no schedule", () => {
    expect(scheduleWords({ ...manifest.app, server: undefined })).toBeUndefined();
  });
});

describe("the grant sheet's background row", () => {
  it("carries the schedule in plain words, from the manifest", () => {
    const row = sheetCapabilities(manifest).find((each) => each.api === "background");
    expect(row?.note).toBe(scheduleWords(manifest.app));
    expect(row?.note).toContain("Checks every 30 minutes, also while your phone is closed");
  });
});
