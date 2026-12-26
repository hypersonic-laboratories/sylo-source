// What differs between the cloud and a person's computer lives behind one seam (apps/edge/src/services), so feature code never asks where it runs. This
// check is how that stays true. `TODAY` holds the checks from before the seam, by file: it only shrinks, and a new one anywhere fails here. See AGENTS.md.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

// Asking where this Sylo runs (a home, or a standalone server by its name), or reading a Cloudflare resource directly. `#atHome` is not among them: it is
// the home's own lifecycle object, which does nothing in the cloud, and no feature's answer depends on it.
const ASKS = /\bisHome\(|\binstanceof HomeBackend\b|\bHOME_GATEWAY\b|\benv\??\.(?:IMAGES|AI|NEWS_POOL|PHONE_CALL|CHAT|BOX_BACKUPS)\b|["']standalone["']/g;

/** Where asking is the point: the seam, a home's own code and the relay's, and what defines the answer. */
const SEAM = ["apps/edge/src/services/", "apps/edge/src/at-home/", "apps/edge/src/home/", "apps/edge/src/env.ts", "apps/edge/src/images.ts"];

/** The checks from before the seam, each to move behind it. Lower a number when one goes; never raise one. */
const TODAY: Readonly<Record<string, number>> = {
  "apps/edge/src/box/home-route.ts": 1,
  "apps/edge/src/box/sylo-box.ts": 2,
  "apps/edge/src/cli/catalog.ts": 1,
  "apps/edge/src/main.ts": 1,
  "apps/edge/src/model/config.ts": 3,
  "apps/edge/src/model/embed.ts": 2,
  "apps/edge/src/model/home-gateway.ts": 1,
  "apps/edge/src/model/news-search.ts": 2,
  "apps/edge/src/model/picture-make.ts": 4,
  "apps/edge/src/model/transcribe.ts": 2,
  "apps/edge/src/model/video-make.ts": 1,
  "apps/edge/src/model/web-search.ts": 2,
  "apps/edge/src/phone/routes.ts": 4,
  "apps/edge/src/phone/sylo-media.ts": 2,
  "apps/edge/src/sylo.ts": 31,
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (["node_modules", "dist"].includes(entry.name)) {
      return [];
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return sources(path);
    }
    return /\.tsx?$/.test(entry.name) && !/\.test\.|\.d\.ts$/.test(entry.name) ? [path] : [];
  });
}

function asked(): Record<string, number> {
  const packages = readdirSync(join(ROOT, "packages")).map((name) => join(ROOT, "packages", name, "src"));
  const found: Record<string, number> = {};
  for (const path of [join(ROOT, "apps/edge/src"), ...packages.filter((folder) => existsSync(folder))].flatMap(sources)) {
    const name = relative(ROOT, path).split(sep).join("/");
    const count = readFileSync(path, "utf8").match(ASKS)?.length ?? 0;
    if (count > 0 && !SEAM.some((owner) => name === owner || (owner.endsWith("/") && name.startsWith(owner)))) {
      found[name] = count;
    }
  }
  return found;
}

describe("the cloud and a home differ behind one seam", () => {
  it("asks where it runs nowhere new, and TODAY lists exactly what is left", () => {
    const found = asked();
    const raised = Object.entries(found).filter(([name, count]) => count > (TODAY[name] ?? 0));
    expect(
      raised.map(([name]) => name),
      "New code asks whether it runs at home or reads a Cloudflare binding. Give it a field in apps/edge/src/services instead, filled in by both places.",
    ).toEqual([]);
    expect(found, "One of the old checks went: lower its number in TODAY, or take its file out.").toEqual(TODAY);
  });

  it("keeps custom connectors out of the places that ask where they run: the seam's customRuns says it", () => {
    const found = Object.keys(asked()).filter((name) => /\/custom\//.test(name) && !name.startsWith("apps/edge/src/services/"));
    expect(found).toEqual([]);
  });

  it("keeps the picture library in a home's bundle: nothing the edge's Worker is built from names it", () => {
    const library = /magick/i;
    const manifests = readdirSync(join(ROOT, "packages")).map((name) => join("packages", name, "package.json"));
    for (const manifest of ["apps/edge/package.json", ...manifests].filter((name) => existsSync(join(ROOT, name)))) {
      expect(readFileSync(join(ROOT, manifest), "utf8"), manifest).not.toMatch(library);
    }
    const packages = readdirSync(join(ROOT, "packages")).map((name) => join(ROOT, "packages", name, "src"));
    const named = [join(ROOT, "apps/edge/src"), ...packages.filter((folder) => existsSync(folder))]
      .flatMap(sources)
      .filter((path) => /(?:from|import\()\s*["'][^"']*magick/i.test(readFileSync(path, "utf8")));
    expect(named).toEqual([]);
  });

  it("counts what it means to", () => {
    const hits = (text: string) => text.match(ASKS)?.length ?? 0;
    expect(hits("if (isHome(deployment)) {")).toBe(1);
    expect(hits("backend instanceof HomeBackend")).toBe(1);
    expect(hits("const gateway = this.env.HOME_GATEWAY;")).toBe(1);
    expect(hits("env?.IMAGES; this.env.NEWS_POOL; env.PHONE_CALL; env.CHAT; env.BOX_BACKUPS; env.AI")).toBe(6);
    expect(hits("isHomeScreen(); this.#atHome?.ready(); AI; env.SYLO_ENV")).toBe(0);
    expect(hits(`deployment === "standalone"; case 'standalone':`)).toBe(2);
    expect(hits("a standalone server; standaloneServices(env); STANDALONE_ENVIRONMENT")).toBe(0);
  });
});
