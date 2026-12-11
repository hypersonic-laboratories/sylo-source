// The person's apps record on the wire, end to end in workerd on a dev user's own Durable Object (client protocol, rules 836 to 842): a device's change
// told to every connection of minor 85 or more, the sync after the profile, a record that survives a reconnect, and a connection of minor 84 that
// takes none of it.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { APPS_MINOR, type AppEntry, cappedApps, DEFAULT_APPS, DOCK_MINOR } from "@sylo/protocol/client/apps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { PlainStore } from "./plain-store.ts";
import { syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";

const HASH = "a".repeat(64);
const WITH_REMOTE = [...DEFAULT_APPS, { app: "remote", place: "sidebar" as const }];

async function joined(userId: string, minor = APPS_MINOR): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
  const device = await connect(userId);
  device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
  return { device, sync: await device.drain() };
}

const appsOf = (frames: readonly ServerFrame[]) => frames.filter((frame) => frame.type === "apps");

/** The record a wide window docked: eight apps in the rail, the Library below. */
const DOCKED: AppEntry[] = [
  ...["chat", "tasks", "feed", "ideas", "mepedia", "remote", "drive", "notes"].map((app) => ({ app, place: "tab" as const })),
  { app: "library", place: "sidebar" as const },
];
const tabs = (apps: readonly AppEntry[] | undefined) => (apps ?? []).filter((entry) => entry.place === "tab").map((entry) => entry.app);

describe("a record that docks more than five apps (client protocol 1.232)", () => {
  it("is told whole at 232 and as the first five docked below 232, in the broadcast and in the sync", async () => {
    const userId = `apps-dock-${crypto.randomUUID()}`;
    const { device: desktop } = await joined(userId, DOCK_MINOR);
    const { device: phone } = await joined(userId, DOCK_MINOR - 1);
    desktop.send({ type: "apps_set", apps: DOCKED, saved: ["gentle"] });
    const whole = await desktop.until((frame) => frame.type === "apps");
    const capped = await phone.until((frame) => frame.type === "apps");
    expect(whole.frame).toMatchObject({ type: "apps", apps: DOCKED, saved: ["gentle"] });
    expect(capped.frame).toMatchObject({ type: "apps", apps: cappedApps(DOCKED), saved: ["gentle"] });
    expect(tabs((capped.frame as { apps?: AppEntry[] }).apps)).toEqual(["chat", "tasks", "feed", "ideas", "mepedia"]);
    // a connection that comes later has the same view in its sync
    expect(appsOf((await joined(userId, DOCK_MINOR - 1)).sync)).toMatchObject([{ apps: cappedApps(DOCKED), saved: ["gentle"] }]);
    expect(appsOf((await joined(userId, DOCK_MINOR)).sync)).toMatchObject([{ apps: DOCKED }]);
  });

  it("keeps the docked apps a connection below 232 was not shown docked when it writes the record back", async () => {
    const userId = `apps-dock-back-${crypto.randomUUID()}`;
    const { device: desktop } = await joined(userId, DOCK_MINOR);
    const { device: phone } = await joined(userId, DOCK_MINOR - 1);
    desktop.send({ type: "apps_set", apps: DOCKED, saved: ["gentle"] });
    await phone.until((frame) => frame.type === "apps");
    // the phone saves a skill and writes back the list it was shown, then moves Feed after Mepedia
    phone.send({ type: "apps_set", apps: cappedApps(DOCKED), saved: ["gentle", "more"] });
    await phone.until((frame) => frame.type === "apps" && frame.saved.length === 2);
    const kept = (await joined(userId, DOCK_MINOR)).sync;
    expect(appsOf(kept)).toMatchObject([{ apps: DOCKED, saved: ["gentle", "more"] }]);
    const reordered = cappedApps(DOCKED).filter((entry) => entry.app !== "feed");
    reordered.splice(3, 0, { app: "feed", place: "tab" });
    phone.send({ type: "apps_set", apps: reordered });
    const shown = await phone.until((frame) => frame.type === "apps" && frame.apps?.[2]?.app === "ideas");
    expect(tabs((shown.frame as { apps?: AppEntry[] }).apps)).toEqual(["chat", "tasks", "ideas", "feed", "mepedia"]);
    expect(tabs(appsOf((await joined(userId, DOCK_MINOR)).sync)[0]?.apps)).toEqual(["chat", "tasks", "ideas", "feed", "mepedia", "remote", "drive", "notes"]);
  });

  it("refuses a sixth docked app from a connection below 232, and keeps the record as it was, while a device at 232 docks it", async () => {
    const userId = `apps-dock-refuse-${crypto.randomUUID()}`;
    const { device: desktop } = await joined(userId, DOCK_MINOR);
    const { device: phone } = await joined(userId, DOCK_MINOR - 1);
    desktop.send({ type: "apps_set", apps: cappedApps(DOCKED), saved: ["gentle"] });
    await phone.until((frame) => frame.type === "apps");
    phone.send({ type: "apps_set", apps: DOCKED, saved: ["gentle", "more"] });
    expect((await phone.until((frame) => frame.type === "error")).frame).toMatchObject({ code: "invalid_frame" });
    expect(appsOf((await joined(userId, DOCK_MINOR)).sync)).toMatchObject([{ apps: cappedApps(DOCKED), saved: ["gentle"] }]);
    desktop.send({ type: "apps_set", apps: DOCKED });
    await phone.until((frame) => frame.type === "apps" && frame.apps?.[5]?.place === "sidebar");
    expect(tabs(appsOf((await joined(userId, DOCK_MINOR)).sync)[0]?.apps)).toEqual(tabs(DOCKED));
  });

  it("settles an older phone's unpin in one send: the list it sent is what it is shown, and sending it again after a fresh sync changes nothing", async () => {
    const userId = `apps-dock-settle-${crypto.randomUUID()}`;
    const { device: desktop } = await joined(userId, DOCK_MINOR);
    const { device: phone } = await joined(userId, DOCK_MINOR - 1);
    desktop.send({ type: "apps_set", apps: DOCKED, saved: ["gentle"] });
    await phone.until((frame) => frame.type === "apps");
    // the phone unpins Mepedia, its fifth, and sends the list it was shown with Mepedia in the sidebar
    const sent: AppEntry[] = [...cappedApps(DOCKED).filter((entry) => entry.app !== "mepedia"), { app: "mepedia", place: "sidebar" }];
    phone.send({ type: "apps_set", apps: sent, saved: ["gentle"] });
    const shown = await phone.until(
      (frame) => frame.type === "apps" && frame.apps?.some((entry) => entry.app === "mepedia" && entry.place === "sidebar") === true,
    );
    expect((shown.frame as { apps?: AppEntry[] }).apps).toEqual(sent);
    const kept = tabs(appsOf((await joined(userId, DOCK_MINOR)).sync)[0]?.apps);
    expect(kept).toEqual(["chat", "tasks", "feed", "ideas", "remote", "drive", "notes"]);
    // another device saves a skill, then the phone reconnects and its client sends the same list again with the skills it last saw
    desktop.send({ type: "apps_set", saved: ["gentle", "from-the-desktop"] });
    await desktop.until((frame) => frame.type === "apps" && frame.saved.length === 2);
    for (let again = 0; again < 3; again += 1) {
      const { device: later, sync } = await joined(userId, DOCK_MINOR - 1);
      expect(appsOf(sync)[0]?.apps).toEqual(sent);
      later.send({ type: "apps_set", apps: sent });
      const echo = await later.until((frame) => frame.type === "apps");
      expect((echo.frame as { apps?: AppEntry[] }).apps).toEqual(sent);
      expect(tabs(appsOf((await joined(userId, DOCK_MINOR)).sync)[0]?.apps)).toEqual(kept);
    }
    expect(appsOf((await joined(userId, DOCK_MINOR)).sync)).toMatchObject([{ saved: ["gentle", "from-the-desktop"] }]);
  });

  it("lets a connection below 232 hide or leave out an app it was shown, and a connection at 232 write its own list as it is", async () => {
    const userId = `apps-dock-own-${crypto.randomUUID()}`;
    const { device: desktop } = await joined(userId, DOCK_MINOR);
    const { device: phone } = await joined(userId, DOCK_MINOR - 1);
    desktop.send({ type: "apps_set", apps: DOCKED });
    await phone.until((frame) => frame.type === "apps");
    phone.send({ type: "apps_set", apps: cappedApps(DOCKED).map((entry) => (entry.app === "mepedia" ? { ...entry, place: "hidden" as const } : entry)) });
    await phone.until((frame) => frame.type === "apps" && frame.apps?.some((entry) => entry.app === "mepedia" && entry.place === "hidden") === true);
    expect(tabs(appsOf((await joined(userId, DOCK_MINOR)).sync)[0]?.apps)).toEqual(["chat", "tasks", "feed", "ideas", "remote", "drive", "notes"]);
    desktop.send({ type: "apps_set", apps: DOCKED.map((entry) => (entry.app === "notes" ? { ...entry, place: "sidebar" as const } : entry)) });
    await desktop.until((frame) => frame.type === "apps" && frame.apps?.some((entry) => entry.app === "notes" && entry.place === "sidebar") === true);
    expect(tabs(appsOf((await joined(userId, DOCK_MINOR)).sync)[0]?.apps)).toEqual(["chat", "tasks", "feed", "ideas", "mepedia", "remote", "drive"]);
  });
});

describe("a record kept with a server-only member this build does not know (a later build wrote it, then this one was rolled back to)", () => {
  it("is told as it is kept, to each minor, and what a device changes next keeps the skills, the soul and the docked apps", async () => {
    const userId = `apps-later-${crypto.randomUUID()}`;
    await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      const later = {
        v: 1,
        apps: DOCKED.map((entry) => ({ ...entry, futureMarker: entry.app })),
        saved: ["gentle"],
        soul: { entry: "warm", hash: HASH, futureMarker: { deeper: true } },
        seeded: ["audit"],
        pastBar: ["remote", "drive", "notes"],
        futureMarker: ["drive"],
        at: 1_791_000_000_000,
      };
      state.storage.sql.exec("INSERT OR REPLACE INTO apps_record (id, version, state) VALUES (1, 1, ?)", JSON.stringify(later));
    });
    // the object reads its record when it starts, so it starts again over the row
    await runInDurableObject(syloStub(env, userId), (_instance, state) => state.abort("read the record again")).catch(() => undefined);
    const { device, sync } = await joined(userId, DOCK_MINOR);
    expect(appsOf(sync)).toMatchObject([{ apps: DOCKED, saved: ["gentle"], soul: { entry: "warm", hash: HASH } }]);
    expect(appsOf((await joined(userId, DOCK_MINOR - 1)).sync)).toMatchObject([
      { apps: cappedApps(DOCKED), saved: ["gentle"], soul: { entry: "warm", hash: HASH } },
    ]);
    device.send({ type: "apps_set", saved: ["gentle", "more"] });
    await device.until((frame) => frame.type === "apps" && frame.saved.length === 2);
    expect(appsOf((await joined(userId, DOCK_MINOR)).sync)).toMatchObject([{ apps: DOCKED, saved: ["gentle", "more"], soul: { entry: "warm", hash: HASH } }]);
  });
});

describe("on the wire", () => {
  it("sends no record in the sync until a device sets one", async () => {
    const { sync } = await joined(`apps-none-${crypto.randomUUID()}`);
    expect(appsOf(sync)).toEqual([]);
  });

  it("tells every connection of minor 85 or more the whole record, the sender's included, and a later connection in its sync after the profile", async () => {
    const userId = `apps-${crypto.randomUUID()}`;
    const { device: phone } = await joined(userId);
    const { device: web } = await joined(userId);
    phone.send({ type: "apps_set", apps: WITH_REMOTE, saved: ["gentle"], soul: { entry: "gentle", hash: HASH } });
    const mine = await phone.until((frame) => frame.type === "apps");
    const theirs = await web.until((frame) => frame.type === "apps");
    expect(mine.frame).toMatchObject({ type: "apps", apps: WITH_REMOTE, saved: ["gentle"], soul: { entry: "gentle", hash: HASH } });
    expect(theirs.frame).toEqual(mine.frame);
    // a connection that comes later has it in its sync, after the profile
    const { sync } = await joined(userId);
    const kinds = sync.map((frame) => frame.type);
    expect(kinds).toContain("apps");
    expect(kinds.indexOf("apps")).toBeGreaterThan(kinds.indexOf("profile"));
    expect(appsOf(sync)).toEqual([mine.frame]);
  });

  it("keeps the last change that came, and leaves the members a change left out", async () => {
    const userId = `apps-last-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    device.send({ type: "apps_set", saved: ["one"] }, { type: "apps_set", saved: ["two"] }, { type: "apps_set", apps: WITH_REMOTE });
    await waitForApps(device, 3);
    const { sync } = await joined(userId);
    expect(appsOf(sync)).toMatchObject([{ apps: WITH_REMOTE, saved: ["two"] }]);
  });

  it("survives the object's storage being read again, as after a restart", async () => {
    const userId = `apps-restart-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    device.send({ type: "apps_set", saved: ["gentle"] });
    await device.until((frame) => frame.type === "apps");
    await runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      expect(await new PlainStore(state.storage, "local").appsRecord.get()).toMatchObject({ v: 1, saved: ["gentle"] });
    });
  });

  it("is told to no connection of minor 84, whose own apps_set is refused as an unknown frame", async () => {
    const userId = `apps-old-${crypto.randomUUID()}`;
    const { device: old } = await joined(userId, APPS_MINOR - 1);
    const { device: current } = await joined(userId);
    current.send({ type: "apps_set", saved: ["gentle"] });
    await current.until((frame) => frame.type === "apps");
    old.sendText(JSON.stringify({ v: 1, type: "apps_set", saved: ["gentle"] }));
    const refused = await old.until((frame) => frame.type === "error");
    expect(refused.frame).toMatchObject({ type: "error", code: "unknown_frame" });
    expect(appsOf(await old.drain())).toEqual([]);
    expect(old.arrivals.map((arrival) => arrival.frame.type)).not.toContain("apps");
  });

  it("logs counts and outcomes alone", async () => {
    const logged = vi.spyOn(console, "log");
    const userId = `apps-log-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    device.send({ type: "apps_set", apps: WITH_REMOTE, saved: ["canary-skill-zqxk"] });
    await device.until((frame) => frame.type === "apps");
    const mine = logged.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('"apps.'));
    expect(mine).toEqual(['{"event":"apps.set","outcome":"kept","entries":7,"saved":1}']);
    logged.mockRestore();
  });
});

async function waitForApps(device: Device, count: number): Promise<void> {
  await vi.waitFor(() => {
    if (device.arrivals.filter((arrival) => arrival.frame.type === "apps").length < count) {
      throw new Error("not yet");
    }
  });
}
