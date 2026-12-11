// The export's `_headers` for the deployment a build is for: staging's file as committed for every build but production's, whose rewrite is
// held to exact swaps. What production's policy then promises is held with staging's, in tools/src/web-headers.test.ts.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_BACKEND, PRODUCTION_EDGE_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_EDGE_ORIGIN, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { afterEach, describe, expect, it } from "vitest";
import { PRODUCTION_GLITCHTIP_HOST } from "../src/core/errors/options.ts";
// @ts-expect-error: a plain ES module the build also runs, with no declaration file.
import { headersFor, productionErrorOrigin, productionSettingsProblem, writeHeaders } from "./web-headers.mjs";

const committed = readFileSync(fileURLToPath(new URL("../public/_headers", import.meta.url)), "utf8");
const TRACKER = `https://${PRODUCTION_GLITCHTIP_HOST}`;

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});
function exportWith(text: string): string {
  const dist = mkdtempSync(join(tmpdir(), "web-headers-"));
  roots.push(dist);
  writeFileSync(join(dist, "_headers"), text);
  return dist;
}

describe("web-headers", () => {
  it("leaves the file as committed for every build that is not production's", () => {
    for (const environment of ["staging", "local", "", undefined, "Production", "preview"]) {
      expect(headersFor(committed, environment), String(environment)).toBe(committed);
      const dist = exportWith(committed);
      expect(writeHeaders(dist, environment)).toBe(false);
      expect(readFileSync(join(dist, "_headers"), "utf8")).toBe(committed);
    }
  });

  it("takes production's error tracker from the app's own sender", () => {
    expect(productionErrorOrigin()).toBe(TRACKER);
    expect(() => productionErrorOrigin("export const OTHER = 1;\n")).toThrow("no longer names production's error tracker");
  });

  it("changes two lines for production, by swapping staging's addresses for production's and dropping what production never uses", () => {
    const production = headersFor(committed, "production") as string;
    const before = committed.split("\n");
    const after = production.split("\n");
    expect(after.length).toBe(before.length);
    const changed = after.flatMap((line, index) => (line === before[index] ? [] : [[before[index] ?? "", line] as const]));
    expect(changed.map(([was]) => was.trim().split(":")[0])).toEqual(["Permissions-Policy", "Content-Security-Policy"]);
    // Each changed line is the committed one with exactly these swaps, so nothing else in the policy can move with it.
    const expected = (line: string): string =>
      line
        .replaceAll(` "${STAGING_KEY_PAGE}"`, "")
        .replaceAll(" https://*.up.railway.app ", ` ${TRACKER} `)
        .replaceAll(STAGING_EDGE_ORIGIN, PRODUCTION_EDGE_ORIGIN)
        .replaceAll(STAGING_EDGE_ORIGIN.replace("https://", "wss://"), PRODUCTION_EDGE_ORIGIN.replace("https://", "wss://"))
        .replaceAll(` ${STAGING_KEY_PAGE}`, "");
    expect(changed.map(([, now]) => now)).toEqual(changed.map(([was]) => expected(was)));
    const served = after.filter((line) => !line.startsWith("#")).join("\n");
    expect(served).not.toMatch(/staging|railway/);
    expect(served).toContain(PRODUCTION_KEY_PAGE);
  });

  it("writes it into the export of a production build", () => {
    const dist = exportWith(committed);
    expect(writeHeaders(dist, "production")).toBe(true);
    expect(readFileSync(join(dist, "_headers"), "utf8")).toBe(headersFor(committed, "production"));
  });

  // Production's policy names production's backend and edge alone: a build told another would ship a page that can reach neither.
  it("stops a production build whose own backend or edge setting its policy would block, and no other build", () => {
    const edge = PRODUCTION_EDGE_ORIGIN.replace("https://", "wss://");
    const fits = [{}, { EXPO_PUBLIC_API_URL: "" }, { EXPO_PUBLIC_API_URL: PRODUCTION_BACKEND }, { EXPO_PUBLIC_API_URL: `${PRODUCTION_BACKEND}/` }];
    for (const settings of [...fits, { EXPO_PUBLIC_SYLO_API_URL: PRODUCTION_BACKEND, EXPO_PUBLIC_EDGE_URL: `${edge}/connect` }]) {
      expect(productionSettingsProblem(settings), JSON.stringify(settings)).toBeUndefined();
    }
    const blocked = [
      { EXPO_PUBLIC_API_URL: "https://api.example.up.railway.app" },
      { EXPO_PUBLIC_API_URL: PRODUCTION_BACKEND.replace("https://", "http://") },
      { EXPO_PUBLIC_API_URL: "not an address" },
      { EXPO_PUBLIC_SYLO_API_URL: "https://api.example.invalid" },
      { EXPO_PUBLIC_EDGE_URL: `${STAGING_EDGE_ORIGIN.replace("https://", "wss://")}/connect` },
    ];
    for (const settings of blocked) {
      const [name] = Object.keys(settings);
      expect(productionSettingsProblem(settings), JSON.stringify(settings)).toContain(`a production build takes ${name}=`);
      const dist = exportWith(committed);
      expect(() => writeHeaders(dist, "production", settings)).toThrow("lets it reach no other");
      expect(readFileSync(join(dist, "_headers"), "utf8")).toBe(committed);
      expect(writeHeaders(exportWith(committed), "staging", settings)).toBe(false);
    }
  });

  it("names the tracker it is given, and the app's own when given none", () => {
    expect(headersFor(committed, "production", "https://tracker.example.invalid")).toContain(" https://tracker.example.invalid ");
    expect(headersFor(committed, "production")).toContain(` ${TRACKER} `);
  });

  it("stops rather than serve production a policy it could not rewrite", () => {
    expect(() => headersFor(committed.replaceAll(STAGING_EDGE_ORIGIN, "https://edge.example.invalid"), "production")).toThrow("no longer names");
    expect(() => headersFor(committed.replaceAll(" https://*.up.railway.app", ""), "production")).toThrow("no longer names");
    expect(() => headersFor("/*\n  X-Frame-Options: DENY\n", "production")).toThrow("expected the app's one policy line");
    // A staging address somewhere the rewrite doesn't know is not served to production either.
    expect(() => headersFor(`${committed}\n/extra\n  Link: <${STAGING_EDGE_ORIGIN}>\n`, "production")).toThrow("still names a staging");
  });
});
