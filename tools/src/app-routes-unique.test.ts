// Every page in apps/app/src/app answers to an address of its own. Groups like (app) and (onboarding) take no part in the address, so a step
// in one group and a tab in another can both land on /x without either file saying so: the sign-in's code step and the Code tab both answered
// to /code, and on the web the Code tab was drawn where the code step should have been. This reads the folder as Expo Router does
// and fails on any address two pages share.
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("../../apps/app/src/app/", import.meta.url));

/** A dynamic segment by its kind, not its name: [id] and [slug] are one address, [...rest] and [...all] another. */
function sameDynamic(p: string): string {
  if (p.startsWith("[...")) {
    return "[...]";
  }
  return p.startsWith("[") ? "[]" : p;
}

/** The address a route file answers to, with dynamic segments made alike ([id] and [slug] in one place are the same address). */
function addressOf(file: string): string | null {
  const parts = file
    .replace(/\.(tsx?|jsx?)$/, "")
    .replace(/\.(web|ios|android|native)$/, "")
    .split("/");
  const name = parts.at(-1) ?? "";
  // layouts and +not-found, +native-intent, +html: not pages of their own (any other _name, the sitemap too, is a page at /_name)
  if (name === "_layout" || name.startsWith("+")) {
    return null;
  }
  const segments = parts
    .filter((p) => !/^\(.*\)$/.test(p))
    .filter((p, i, all) => !(p === "index" && i === all.length - 1))
    .map(sameDynamic);
  return `/${segments.join("/")}`;
}

function routeFiles(dir: string, base = ""): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const rel = base ? `${base}/${entry}` : entry;
    if (statSync(join(dir, entry)).isDirectory()) {
      return routeFiles(join(dir, entry), rel);
    }
    return /\.(tsx?|jsx?)$/.test(entry) && !/\.test\.(tsx?|jsx?)$/.test(entry) ? [rel] : [];
  });
}

describe("the app's addresses", () => {
  it("reads a file's address as Expo Router does", () => {
    expect(addressOf("(onboarding)/phone-code.tsx")).toBe("/phone-code");
    expect(addressOf("(app)/code/index.tsx")).toBe("/code");
    expect(addressOf("(app)/code/[id].tsx")).toBe("/code/[]");
    expect(addressOf("remote/[...rest].tsx")).toBe("/remote/[...]");
    expect(addressOf("index.tsx")).toBe("/");
    expect(addressOf("(app)/_layout.tsx")).toBeNull();
    expect(addressOf("+not-found.tsx")).toBeNull();
    expect(addressOf("_sitemap.tsx")).toBe("/_sitemap");
  });

  it("gives every page one of its own", () => {
    const byAddress = new Map<string, Set<string>>();
    for (const file of routeFiles(APP)) {
      const address = addressOf(file);
      if (address === null) {
        continue;
      }
      // one page drawn per platform (x.tsx, x.web.tsx) is still one page
      const page = file.replace(/\.(web|ios|android|native)(?=\.(tsx?|jsx?)$)/, "");
      byAddress.set(address, (byAddress.get(address) ?? new Set()).add(page.replace(/\.(tsx?|jsx?)$/, "")));
    }
    const shared = [...byAddress].filter(([, pages]) => pages.size > 1).map(([address, pages]) => `${address}: ${[...pages].join(", ")}`);
    expect(shared).toEqual([]);
  });
});
