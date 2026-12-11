import { describe, expect, it } from "vitest";
import type { HubEntry } from "./catalogue";
import { seedFile as readSeedFile } from "./seed.testing";

import { installedSource, installedVersion, sourceLink } from "./source";

const seedFile = readSeedFile("staging");

describe("View source", () => {
  it("is hidden for an address inside the private repository, which answers 404", () => {
    expect(sourceLink("https://github.com/hypersonic-laboratories/sylo-cloud/tree/main/apps/hub/content/skills/book-a-table")).toBeUndefined();
  });

  it("opens an address in the public mirror", () => {
    const folder = "https://github.com/hypersonic-laboratories/sylo-hub-source/tree/main/skills/book-a-table/v5";
    expect(sourceLink(folder)).toBe(folder);
  });

  it("opens nothing else: another repository, another host, a look-alike, a scheme that is not https, an empty address", () => {
    expect(sourceLink("https://github.com/hypersonic-laboratories/sylo-hub/tree/main/skills/book-a-table")).toBeUndefined();
    expect(sourceLink("https://github.com/hypersonic-laboratories/sylo-hub-source-evil/tree/main/x")).toBeUndefined();
    expect(sourceLink("https://example.com/hypersonic-laboratories/sylo-hub-source/tree/main/x")).toBeUndefined();
    expect(sourceLink("javascript:alert(1)")).toBeUndefined();
    expect(sourceLink("http://github.com/hypersonic-laboratories/sylo-hub-source/tree/main/x")).toBeUndefined();
    expect(sourceLink("")).toBeUndefined();
  });

  it("opens out for every item of the catalogue a build carries, at the public mirror's folder of the version it holds, except a pod app, whose source is its bundle", () => {
    const { entries: all } = JSON.parse(seedFile.index.text) as { entries: { id: string; kind: string; version: number; source: string; pod?: string }[] };
    const entries = all.filter((entry) => entry.pod === undefined);
    const folder = { soul: "souls", skill: "skills", app: "apps" } as const;
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      const mirror = `https://github.com/hypersonic-laboratories/sylo-hub-source/tree/main/${folder[entry.kind as keyof typeof folder]}/${entry.id}/v${entry.version}`;
      expect(sourceLink(entry.source), `${entry.id} opens out`).toBe(mirror);
    }
  });

  describe("the version a person holds", () => {
    const MIRROR = "https://github.com/hypersonic-laboratories/sylo-hub-source/tree/main/apps";
    const app = (over: object = {}): HubEntry =>
      ({
        kind: "app",
        id: "meeting-notes",
        app: "meeting-notes",
        version: 3,
        source: `${MIRROR}/meeting-notes/v3`,
        isolate: {
          manifestHash: "m3",
          past: [
            { version: 2, manifestHash: "m2" },
            { version: 1, manifestHash: "m1" },
          ],
        },
        ...over,
      }) as unknown as HubEntry;
    const hub = (state: string, manifest: string) => ({ "meeting-notes": { state, manifest } }) as never;

    it("opens the folder of the earlier version an app runs, which is named by the manifest the Sylo runs", () => {
      expect(installedVersion(app(), hub("running", "m1"))).toBe(1);
      expect(installedSource(app(), hub("running", "m2"))).toBe(`${MIRROR}/meeting-notes/v2`);
      expect(sourceLink(installedSource(app(), hub("failing", "m1")))).toBe(`${MIRROR}/meeting-notes/v1`);
    });

    it("opens the index's folder where the app runs the index's version, is held, is not added, or runs a manifest no version has", () => {
      for (const status of [hub("running", "m3"), hub("held", "m3"), hub("held", "m1"), hub("running", "unknown"), undefined, {} as never]) {
        expect(installedSource(app(), status)).toBe(`${MIRROR}/meeting-notes/v3`);
      }
    });

    it("keeps the index's folder for a soul, a skill, an app this build ships and an address that is not a version folder", () => {
      const base = "https://github.com/hypersonic-laboratories/sylo-hub-source/tree/main";
      expect(installedSource({ kind: "skill", id: "s", version: 4, source: `${base}/skills/s/v4` } as unknown as HubEntry, hub("running", "m1"))).toBe(
        `${base}/skills/s/v4`,
      );
      expect(installedSource(app({ isolate: undefined }), hub("running", "m1"))).toBe(`${MIRROR}/meeting-notes/v3`);
      expect(installedSource(app({ source: "https://example.com/x" }), hub("running", "m1"))).toBe("https://example.com/x");
    });
  });
});
