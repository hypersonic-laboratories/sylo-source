// Music taken out of the person's apps record, end to end in workerd: a record listing `music`, the app's own removal (the list without it, as `uninstallApp` writes
// it), the edge's `apps_set` and the `apps` frame back, and the record still without it after the Hub desk reads it again.
import { env } from "cloudflare:workers";
import { type AppEntry, DEFAULT_APPS, DOCK_MINOR } from "@sylo/protocol/client/apps";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { connect, type Device } from "./test-device.ts";

const WITH_MUSIC: AppEntry[] = [...DEFAULT_APPS, { app: "music", place: "tab" }];
const listed = (frame: ServerFrame | undefined) => ((frame as { apps?: AppEntry[] } | undefined)?.apps ?? []).map((entry) => entry.app);

async function joined(userId: string): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
  const device = await connect(userId);
  device.send({ type: "hello", minor: DOCK_MINOR, afterSeq: 0, client: "test/1.0" });
  return { device, sync: await device.drain() };
}

describe("Music taken out of the apps record", () => {
  it("is gone on the device that took it out, on another connection, and after the Hub desk reads the record again", async () => {
    void env;
    const userId = `music-record-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    const { device: other } = await joined(userId);
    device.send({ type: "apps_set", apps: WITH_MUSIC });
    expect(listed((await device.until((frame) => frame.type === "apps")).frame)).toContain("music");
    await other.until((frame) => frame.type === "apps");

    device.send({ type: "apps_set", apps: WITH_MUSIC.filter((entry) => entry.app !== "music") });
    const told = await device.until((frame) => frame.type === "apps" && !listed(frame).includes("music"));
    expect(listed(told.frame)).not.toContain("music");
    expect(listed((await other.until((frame) => frame.type === "apps" && !listed(frame).includes("music"))).frame)).not.toContain("music");

    // the Hub desk reads the record after a change; give it time to withdraw or re-add anything, then read the record fresh
    await new Promise((resolve) => setTimeout(resolve, 500));
    const { sync } = await joined(userId);
    const kept = sync.filter((frame) => frame.type === "apps");
    expect(kept.length).toBeGreaterThan(0);
    for (const frame of kept) {
      expect(listed(frame)).not.toContain("music");
    }
  });

  it("is kept in the record while it is listed, and is not taken for a Hub tool app", async () => {
    const userId = `music-record-kept-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    device.send({ type: "apps_set", apps: WITH_MUSIC });
    await device.until((frame) => frame.type === "apps" && listed(frame).includes("music"));
    await new Promise((resolve) => setTimeout(resolve, 500));
    const { sync } = await joined(userId);
    expect(listed(sync.find((frame) => frame.type === "apps"))).toContain("music");
  });
});
