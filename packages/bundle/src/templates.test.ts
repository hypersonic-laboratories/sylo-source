// The templates as text (templates.ts) are the folders the standard ships, and each is a valid bundle.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { checkBundle } from "./check.ts";
import { KINDS } from "./manifest.ts";
import { TEMPLATES } from "./templates.ts";

const root = fileURLToPath(new URL("../templates/", import.meta.url));

function texts(dir: string, prefix = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      Object.assign(out, texts(path, `${prefix}${name}/`));
    } else {
      out[`${prefix}${name}`] = readFileSync(path, "utf8");
    }
  }
  return out;
}

describe("the templates as text", () => {
  for (const kind of KINDS) {
    test(`${kind} is the folder templates/${kind}, file for file`, () => {
      expect(TEMPLATES[kind]).toEqual(texts(join(root, kind)));
    });

    test(`${kind} passes the checker`, async () => {
      const files = Object.fromEntries(Object.entries(TEMPLATES[kind]).map(([path, text]) => [path, new TextEncoder().encode(text)]));
      const result = await checkBundle(files);
      expect(result.ok).toBe(true);
    });
  }

  test("the app template is server-less: no server member, no server file", () => {
    expect(JSON.parse(TEMPLATES.app["sylo.json"] ?? "{}").app.server).toBeUndefined();
    expect(Object.keys(TEMPLATES.app).filter((path) => path.startsWith("server/"))).toEqual([]);
  });

  test("the app template has no README.md: its text would describe another app once shared", () => {
    expect(Object.keys(TEMPLATES.app)).not.toContain("README.md");
    expect(Object.keys(texts(join(root, "app")))).not.toContain("README.md");
  });
});
