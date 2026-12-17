import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { USERS } from "./layout.ts";
import { POSTGRES_MAJOR } from "./postgres.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const DOCKERFILE = read("../Dockerfile");
const API_DOCKERFILE = read("../../api/Dockerfile");
const IGNORE = read("../Dockerfile.dockerignore");
const NOTICE = read("../NOTICE");

function arg(text: string, name: string): string | undefined {
  return text.match(new RegExp(`^ARG ${name}=(\\S+)$`, "m"))?.[1];
}

/** The supervisor's files the final stage carries: the package's sources less those the build stage removes, read from the Dockerfile itself. */
function shippedSources(): string[] {
  // The removal's continued lines joined, so a name on any of them counts.
  const removed =
    DOCKERFILE.replaceAll("\\\n", " ")
      .match(/&& rm ((?:\/out\/selfhost\/\S+\s+)+)/)?.[1]
      ?.trim()
      .split(/\s+/) ?? [];
  const names = removed.map((path) => path.slice("/out/selfhost/".length));
  const left = (name: string): boolean => !names.some((removedName) => (removedName === "*.test.ts" ? name.endsWith(".test.ts") : removedName === name));
  return readdirSync(new URL(".", import.meta.url)).filter((name) => name.endsWith(".ts") && left(name));
}

describe("the image's Dockerfile", () => {
  it("pins every image it starts from by digest", () => {
    const images = ["NODE_IMAGE", "RUST_IMAGE", "CADDY_IMAGE"].map((name) => arg(DOCKERFILE, name));
    for (const image of images) {
      expect(image).toMatch(/^[a-z0-9./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
    }
    // Every stage starts from one of those arguments or from an earlier stage.
    const stages = [...DOCKERFILE.matchAll(/^FROM (\S+)(?: AS (\S+))?$/gm)];
    const named = new Set<string>();
    for (const [, from = "", name] of stages) {
      expect(from.startsWith("${") || named.has(from)).toBe(true);
      if (name !== undefined) {
        named.add(name);
      }
    }
  });

  it("builds on the backend's own Node and Rust, so one pin moves both images", () => {
    expect(arg(DOCKERFILE, "NODE_IMAGE")).toBe(arg(API_DOCKERFILE, "NODE_IMAGE"));
    expect(arg(DOCKERFILE, "RUST_IMAGE")).toBe(arg(API_DOCKERFILE, "RUST_IMAGE"));
  });

  it("makes each process's user with the id the supervisor starts it as", () => {
    for (const user of Object.values(USERS)) {
      expect(DOCKERFILE).toContain(`groupadd --system --gid ${user.gid} ${user.name}`);
      expect(DOCKERFILE).toMatch(new RegExp(`useradd --system --uid ${user.uid} --gid ${user.gid} .* ${user.name}( |$)`, "m"));
    }
  });

  it("installs the Postgres major the start expects, with no cluster of its own", () => {
    expect(DOCKERFILE).toContain(` postgresql-${POSTGRES_MAJOR} `);
    expect(DOCKERFILE).toContain(`/usr/lib/postgresql/${POSTGRES_MAJOR}/bin/postgres --version`);
    expect(DOCKERFILE).toContain("create_main_cluster = false");
  });

  it("keeps no private key the packages make at install: removed in the layer that installs them, and the build stops on any left", () => {
    // One instruction, so no layer of the image ever holds the key: the install, the removal and the check, its continued lines joined.
    const instructions = DOCKERFILE.replaceAll("\\\n", " ").split("\n");
    const install = instructions.find((line) => line.startsWith("RUN ") && line.includes(`postgresql-${POSTGRES_MAJOR} `)) ?? "";
    expect(install).toContain("apt-get install");
    expect(install).toContain("rm -f /etc/ssl/private/ssl-cert-snakeoil.key /etc/ssl/certs/ssl-cert-snakeoil.pem");
    expect(install).toContain('find /etc/ssl/private -mindepth 1 -print -quit)" ]; then echo "a private key is left in /etc/ssl/private" >&2; exit 1; fi');
  });

  it("gives the backend the image's release as its own image does, in dist/RELEASE, from the one build argument", () => {
    expect(arg(DOCKERFILE, "SYLO_RELEASE")).toBe("unreleased");
    expect(API_DOCKERFILE).toMatch(/>dist\/RELEASE/);
    expect(DOCKERFILE).toContain(`printf '%s\\n' "\${SYLO_RELEASE}" >dist/RELEASE`);
    expect(DOCKERFILE).toContain(`--release "\${SYLO_RELEASE}"`);
  });

  it("builds the open edition alone, as the public copy has no other", () => {
    const removed = DOCKERFILE.indexOf("RUN rm -rf apps/api/src/commercial");
    expect(removed).toBeGreaterThan(0);
    expect(removed).toBeLessThan(DOCKERFILE.indexOf("typescript/bin/tsc -b"));
  });

  it("carries no deployment but standalone: the model trials' local variant stays in the repository, out of every file the image runs", () => {
    const shipped = shippedSources();
    expect(shipped).toEqual(expect.arrayContaining(["start.ts", "variables.ts", "deployment.ts", "workerd-config.ts", "processes.ts"]));
    expect(shipped).not.toContain("trial-deployment.ts");
    expect(shipped).not.toContain("trials.ts");
    expect(shipped).not.toContain("front-probe.ts");
    expect(shipped).not.toContain("model-stand-in.ts");
    for (const name of shipped) {
      const source = read(name);
      // The backend's other deployments are local, staging and production; the last two appear only as the signing environment's values.
      expect(source, name).not.toMatch(/["'`]local["'`]/);
      expect(source, name).not.toContain("DEV_SIGN_IN_KEYS");
      expect(source, name).not.toContain("127.0.0.1/32");
    }
    expect(read("deployment.ts")).toContain('name: "standalone"');
    expect(read("trial-deployment.ts")).toContain('name: "local"');
  });

  it("starts and checks with files the image carries", () => {
    expect(DOCKERFILE).toContain('ENTRYPOINT ["node", "/opt/sylo/selfhost/start.ts"]');
    expect(DOCKERFILE).toContain('CMD ["node", "/opt/sylo/selfhost/health.ts"]');
    for (const file of ["start.ts", "health.ts"]) {
      expect(existsSync(new URL(file, import.meta.url))).toBe(true);
    }
  });

  it("sends Docker nothing installed or built on the host, and no secret a checkout holds", () => {
    for (const line of [
      "**/node_modules",
      "**/dist",
      "**/.dev.vars*",
      "**/.env",
      "**/.env.*",
      "**/*.pem",
      "**/*.p8",
      "**/*.p12",
      "**/*.key",
      "**/*.provisionprofile",
      "**/*.keystore",
      "**/*.jks",
      "**/production-*.json",
      ".git",
    ]) {
      expect(IGNORE.split("\n")).toContain(line);
    }
  });

  it("names every program it bundles in the notices, at the versions it pins", () => {
    const caddy = arg(DOCKERFILE, "CADDY_IMAGE")?.match(/^caddy:([\d.]+)-/)?.[1];
    const node = arg(DOCKERFILE, "NODE_IMAGE")?.match(/^node:([\d.]+)-/)?.[1];
    expect(NOTICE).toContain(`caddy:${caddy}-alpine`);
    expect(NOTICE).toContain(`node:${node}-trixie-slim`);
    expect(NOTICE).toContain(`PostgreSQL ${POSTGRES_MAJOR}`);
    expect(NOTICE).toContain("workerd");
    expect(NOTICE).toContain("ca-certificates");
    expect(NOTICE).toContain("image-sandbox.LICENSE.txt");
  });
});
