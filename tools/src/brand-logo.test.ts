import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The logo is one file, assets/brand/sylo-logo.svg, and tools/make-logo.py draws every copy of it (assets/brand/LOGO-MAP.md says where). These tests
// fail when a copy is edited by hand, when the source is swapped and the script not run, and when a file of the retired shield-cube comes back.
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BRAND = join(ROOT, "assets/brand");

type Entry = { path: string; kind: "file" | "block"; format: string; size: string; sha256: string; block?: string };
type LogoMap = {
  source: { path: string; sha256: string };
  incomplete: string[];
  targets: Entry[];
  retired: { sha256: Record<string, string>; signatures: string[] };
};

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const map: LogoMap = JSON.parse(readFileSync(join(BRAND, "LOGO-MAP.json"), "utf8"));

function block(text: string, id: string): string | undefined {
  return text.match(new RegExp(`^[^\\n]*BEGIN GENERATED logo:${id}[^\\n]*\\n([\\s\\S]*?)^[^\\n]*END GENERATED logo:${id}`, "m"))?.[1];
}

function pngSize(bytes: Buffer): [number, number] {
  expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

function tracked(): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 }).toString("utf8");
  return out.split("\0").filter((name) => name !== "" && existsSync(join(ROOT, name)));
}

describe("the logo source", () => {
  it("is the file the map was drawn from", () => {
    expect(map.source.path).toBe("assets/brand/sylo-logo.svg");
    expect(sha256(readFileSync(join(ROOT, map.source.path)))).toBe(map.source.sha256);
  });

  it("was drawn in full (no target skipped for want of iconutil)", () => {
    expect(map.incomplete).toEqual([]);
  });
});

describe("every target in the logo map", () => {
  it("is listed once", () => {
    const paths = map.targets.map((entry) => `${entry.path}#${entry.block ?? ""}`);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it.each(map.targets.map((entry) => [`${entry.path}${entry.block ? ` (${entry.block})` : ""}`, entry] as const))(
    "%s is what the script drew",
    (_name, entry) => {
      const bytes = readFileSync(join(ROOT, entry.path));
      if (entry.kind === "block") {
        const text = block(bytes.toString("utf8"), entry.block ?? "");
        expect(text, `${entry.path} lost its BEGIN/END GENERATED logo:${entry.block} lines`).toBeDefined();
        expect(sha256(text ?? "")).toBe(entry.sha256);
        return;
      }
      expect(sha256(bytes)).toBe(entry.sha256);
      const size = /^(\d+)x(\d+)$/.exec(entry.size);
      if (entry.format.startsWith("PNG") && size) {
        expect(pngSize(bytes)).toEqual([Number(size[1]), Number(size[2])]);
      }
    },
  );

  it("covers every generated block in the tree", () => {
    const listed = new Set(map.targets.filter((entry) => entry.kind === "block").map((entry) => `${entry.path}#${entry.block}`));
    for (const name of tracked()) {
      if (!/\.(ts|tsx|rs|html)$/.test(name)) {
        continue;
      }
      for (const found of readFileSync(join(ROOT, name), "utf8").matchAll(/BEGIN GENERATED logo:(\w+)/g)) {
        expect(listed.has(`${name}#${found[1]}`), `${name} has a generated block the logo map does not list`).toBe(true);
      }
    }
  });
});

describe("the retired shield-cube", () => {
  const files = tracked();
  const generated = new Set(map.targets.map((entry) => entry.path));

  it("is kept track of", () => {
    expect(Object.keys(map.retired.sha256).length).toBeGreaterThan(0);
    expect(map.retired.signatures.length).toBeGreaterThan(0);
  });

  it("is in no file of the repository, by hash", () => {
    const back = files.filter((name) => map.retired.sha256[sha256(readFileSync(join(ROOT, name)))] !== undefined);
    expect(back).toEqual([]);
    // Hashes every tracked file, which a loaded CI runner took over 5 s to do where a laptop takes 0.4 s.
  }, 30_000);

  it("is in no text file of the repository, by its path data", () => {
    const skip = new Set(["assets/brand/LOGO-MAP.json", "assets/brand/LOGO-MAP.md", "tools/src/brand-logo.test.ts"]);
    const back: string[] = [];
    for (const name of files) {
      if (skip.has(name) || generated.has(name)) {
        continue;
      }
      const bytes = readFileSync(join(ROOT, name));
      if (bytes.length > 2_000_000 || bytes.subarray(0, 8000).includes(0)) {
        continue;
      }
      const text = bytes.toString("utf8");
      if (map.retired.signatures.some((signature) => text.includes(signature))) {
        back.push(name);
      }
    }
    expect(back).toEqual([]);
  }, 30_000);
});

describe("a fresh drawing", () => {
  const python = spawnSync("python3", ["-I", "-c", "import PIL, numpy"], { encoding: "utf8" });

  // Skipped where Pillow and numpy are not installed; the hash checks above still hold the files to the map.
  it.skipIf(python.status !== 0)(
    "matches every checked-in target",
    () => {
      const run = spawnSync("python3", ["-I", join(ROOT, "tools/make-logo.py"), "--check"], { encoding: "utf8" });
      expect(run.stderr + run.stdout).toContain("targets match the source");
      expect(run.status).toBe(0);
    },
    120_000,
  );
});
