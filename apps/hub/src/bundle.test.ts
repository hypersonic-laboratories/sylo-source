import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { bundleOf, bundlePath, edgeBundleOf, edgeBundlePath, edgeFilesOf, wholeBundleOf } from "./bundle.ts";

describe("the seed as the apps carry it", () => {
  test("the committed bundle is the staging seed and its pinned keys, as `pnpm bundle` makes it", () => {
    expect(existsSync(bundlePath("staging"))).toBe(true);
    expect(readFileSync(bundlePath("staging"), "utf8")).toBe(bundleOf("staging"));
  });

  test("the edge's copy is as `pnpm bundle` makes it, and holds the skills' files and no picture", () => {
    expect(readFileSync(edgeBundlePath("staging"), "utf8")).toBe(edgeBundleOf("staging"));
    const whole = wholeBundleOf("staging");
    const text = edgeBundleOf("staging").match(/HUB_SEED_TEXT = (.*);\n/u)?.[1] ?? "";
    const edge = JSON.parse(JSON.parse(text) as string) as { index: { text: string }; blobs: Record<string, string> };
    const index = JSON.parse(edge.index.text) as { entries: { kind: string; body?: string; picture?: string }[] };
    expect(edge.index.text).toBe(whole.index.text);
    const skills = index.entries.filter((entry) => entry.kind === "skill");
    expect(skills.length).toBeGreaterThan(0);
    for (const skill of skills) {
      expect(edge.blobs[skill.body ?? ""]).toBe(whole.blobs[skill.body ?? ""]);
      expect(edge.blobs[skill.picture ?? ""]).toBeUndefined();
    }
  });

  test("the edge's copy holds the zip of a pod app, which the apps' copy leaves out", () => {
    const pods = (JSON.parse(wholeBundleOf("staging").index.text) as { entries: { pod?: string }[] }).entries.flatMap((entry) => entry.pod ?? []);
    expect(pods.length).toBeGreaterThan(0);
    const text = edgeBundleOf("staging").match(/HUB_SEED_TEXT = (.*);\n/u)?.[1] ?? "";
    const edge = JSON.parse(JSON.parse(text) as string) as { blobs: Record<string, string> };
    const app = JSON.parse(bundleOf("staging")) as { blobs: Record<string, string> };
    for (const pod of pods) {
      expect(edge.blobs[pod]).toBeTypeOf("string");
      expect(app.blobs[pod]).toBeUndefined();
    }
  });

  test("it holds the head, the index as text and every blob, and no private half of any key", () => {
    const bundle = JSON.parse(bundleOf("staging")) as { head: string; index: { hash: string; text: string }; blobs: Record<string, string>; keys: object[] };
    expect(bundle.head.length).toBeGreaterThan(0);
    expect(bundle.index.text).toContain('"entries"');
    expect(Object.keys(bundle.blobs).length).toBeGreaterThan(0);
    expect(JSON.stringify(bundle.keys)).not.toMatch(/private|secret|seed/i);
  });

  test("the edge's copy holds the code and manifest of an app that runs from a bundle, and no picture of it", () => {
    const entries = [
      { kind: "app", id: "tool", bundle: "b", manifest: "m", picture: "p" },
      { kind: "app", id: "page", picture: "q" },
    ];
    const whole = { index: { text: JSON.stringify({ entries }) }, blobs: { b: "code", m: "manifest", p: "pic", q: "pic" } };
    expect(edgeFilesOf(whole).blobs).toEqual({ b: "code", m: "manifest" });
  });

  test("the edge's copy holds none of an app's earlier versions, and still holds a skill's earlier bodies", () => {
    const entries = [
      { kind: "app", id: "tool", bundle: "b", manifest: "m", past: [{ version: 1, bundle: "old", manifest: "oldm" }] },
      { kind: "skill", id: "task", body: "s", past: ["older"] },
    ];
    const whole = { index: { text: JSON.stringify({ entries }) }, blobs: { b: "code", m: "manifest", old: "o", oldm: "om", s: "body", older: "older body" } };
    expect(edgeFilesOf(whole).blobs).toEqual({ b: "code", m: "manifest", older: "older body", s: "body" });
  });
});
