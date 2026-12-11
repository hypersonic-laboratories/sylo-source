// What the web build puts in the chunk every page loads (Expo's `__common`: each module two async chunks share) that only one screen needs.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { bundledDependencies, resolveDependency } from "./metro-modules.mts";

const app = join(import.meta.dirname, "..");
const appRequire = createRequire(join(app, "package.json"));
const babel = appRequire("@babel/core") as {
  transformSync(code: string, options: object): { code?: string | null } | null;
  loadPartialConfigSync(options: object): unknown;
};

/** The app's Babel config (babel.config.js) as Metro loads it: its plugins that are functions (the Lingui macro is named by a string and needs its own config). */
function ownPlugins(): unknown[] {
  const config = appRequire(join(app, "babel.config.js")) as (api: { cache: (on: boolean) => void }) => { plugins: unknown[] };
  return config({ cache: () => undefined }).plugins.filter((plugin) => typeof plugin === "function");
}

/** A file with the config's own plugins applied, as Metro's transformer for the web applies them. */
function forWeb(file: string): string {
  return (
    babel.transformSync(readFileSync(file, "utf8"), {
      filename: file,
      cwd: app,
      root: app,
      configFile: false,
      babelrc: false,
      sourceType: "unambiguous",
      plugins: ownPlugins(),
    })?.code ?? ""
  );
}

/** A file's dependencies in src, as the web bundle collects them. */
function dependenciesInSrc(file: string): { found: string; async: boolean }[] {
  return bundledDependencies(file, "web").flatMap((dep) => {
    const found = resolveDependency(dep.name, file, "web");
    return found === undefined ? [] : [{ found, async: dep.async }];
  });
}

describe("the web's shared chunk", () => {
  // breaks when luma's WebGL adapter asks for its device with import(): Metro makes the device a chunk of its own, which shares luma's core with the
  // Mepedia graph's chunk, so Expo hoists that core (with probe.gl and the WebGL constants, ~250 KB) into the chunk every page loads
  it("keeps luma's WebGL device in the graph's chunk", () => {
    // the package's own folder, found from its entry (its exports name no deeper file)
    const adapter = join(appRequire.resolve("@luma.gl/webgl").replace(/\/dist\/.*$/, ""), "dist/adapter/webgl-adapter.js");
    const code = forWeb(adapter);
    expect(code).toContain("webgl-device.js");
    expect(code).not.toMatch(/\bimport\s*\(/);
  });

  // breaks when the config names files to act on (`overrides` with a `test`): Expo's transformer loads it with no file for its cache key, and the export stops
  it("loads with no file, as Metro's cache key loads it", () => {
    expect(() =>
      babel.loadPartialConfigSync({ cwd: app, root: app, configFile: join(app, "babel.config.js"), caller: { name: "metro", platform: "web" } }),
    ).not.toThrow();
  });

  // breaks when the glyph module imports the pod glyph pack (252 KB of drawings) statically: the web carries it in the chunk every page loads, though only the
  // pod apps' glyphs need it
  it("fetches the pod glyph pack as a chunk of its own", () => {
    const sync = new Set<string>();
    const async = new Set<string>();
    const walk = (file: string) => {
      sync.add(file);
      for (const { found, async: isAsync } of dependenciesInSrc(file)) {
        if (isAsync) {
          async.add(found.slice(found.indexOf("/src/") + 1));
        } else if (found.includes("/src/design/glyphs/") && !sync.has(found)) {
          walk(found);
        }
      }
    };
    walk(join(app, "src/design/glyphs/pod-glyph.ts"));
    expect([...sync].map((file) => file.slice(file.indexOf("/src/") + 1))).not.toContain("src/design/glyphs/pod-pack.ts");
    expect([...async]).toEqual(["src/design/glyphs/pod-pack.ts"]);
  });
});

/** Every file under `dir`, tests aside. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return filesUnder(path);
    }
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The files of src the web's first load runs from `roots`, by their imports and requires; a module asked for with `import()` is a chunk of its own and not followed. */
function firstLoad(roots: string[], seen = new Map<string, string[]>()): Set<string> {
  const reached = new Set<string>();
  const stack = [...roots];
  for (let file = stack.pop(); file !== undefined; file = stack.pop()) {
    if (reached.has(file)) {
      continue;
    }
    reached.add(file);
    let next = seen.get(file);
    if (next === undefined) {
      next = dependenciesInSrc(file).flatMap(({ found, async }) => (async || !/\.[jt]sx?$/.test(found) ? [] : [found]));
      seen.set(file, next);
    }
    stack.push(...next.filter((found) => !reached.has(found)));
  }
  return reached;
}

describe("the web's first load, signed in", () => {
  // The entry, the app's chunk, and every route file: expo-router's table of routes reads all of src/app with the app, the sign-in walk's group included.
  const src = join(app, "src");
  const routes = filesUnder(join(src, "app"));
  const entry = [join(src, "boot/start.web.ts"), join(src, "boot/app.ts")];
  let reach: { all: Set<string>; withoutWalk: Set<string> } | undefined;
  const reached = () => {
    if (reach === undefined) {
      const seen = new Map<string, string[]>();
      const all = firstLoad([...entry, ...routes], seen);
      const withoutWalk = firstLoad([...entry, ...routes.filter((file) => !file.includes("/app/(onboarding)/"))], seen);
      reach = { all, withoutWalk };
    }
    return reach;
  };
  const underSrc = (files: Iterable<string>) => [...files].map((file) => relative(src, file)).sort();

  // breaks when a route file of the walk imports its screen: the route table brings every route file in with the app, so the walk's screens and all only they
  // use (the egg's simulation, the forge, the sign-in's fields) are read before a signed-in person's first frame, though only someone signed out sees them
  it("carries nothing that only the sign-in walk's routes need", () => {
    const { all, withoutWalk } = reached();
    const onlyWalk = underSrc([...all].filter((file) => !withoutWalk.has(file)));
    expect(onlyWalk.filter((file) => !file.startsWith("app/(onboarding)/"))).toEqual([]);
  }, 600_000);

  // breaks when a module of the signed-in app imports one of the walk's screens directly (the root layout, Chat, Settings): it is in the first load again
  it("reaches none of the walk's screens", () => {
    const screens = [
      "core/auth/phone-step-screen.tsx",
      "features/keys/PrototypeKeys.tsx",
      "features/onboarding/arrival/Arrival.tsx",
      "features/onboarding/egg/Egg.tsx",
      "features/onboarding/guide/Guide.tsx",
      "features/onboarding/join/Join.tsx",
      "features/onboarding/keys/Keys.tsx",
      "features/onboarding/name/NameStage.tsx",
      "features/onboarding/signin/SignIn.tsx",
    ];
    const all = underSrc(reached().all);
    expect(screens.filter((file) => all.includes(file))).toEqual([]);
    expect(all.filter((file) => file.startsWith("screens/(onboarding)/"))).toEqual([]);
  }, 600_000);
});
