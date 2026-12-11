import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// `router-internals.ts` reaches into expo-router's build: a queue that `run` empties by giving it a new identity, and a readiness check that `assertIsReady`
// throws on. A different expo-router may change either without a type error here, and the app would go back to a white screen at a large text size. So these
// read the installed files for exactly what the wait depends on, and the version that was read.
const ROUTER = fileURLToPath(new URL("../../apps/app/node_modules/expo-router/", import.meta.url));
const read = (path: string): string => readFileSync(join(ROUTER, path), "utf8");

describe("what the wait for the navigator relies on in expo-router", () => {
  it("was read at this version: a newer one is read again before the wait is trusted with it", () => {
    const { version } = JSON.parse(read("package.json")) as { version: string };
    expect(version, "expo-router changed: re-read routingQueue.js and store.js against nav/held-links.ts, then update this version").toBe("57.0.24");
  });

  it("queues every link in one queue whose `run` gives it a new identity and runs what it held against the container ref", () => {
    const queue = read("build/global-state/routingQueue.js");
    expect(queue).toContain("exports.routingQueue = {");
    expect(queue).toMatch(/queue: \[\],/u);
    expect(queue).toContain("subscribers: new Set()");
    expect(queue).toMatch(/add\(action\) \{\s*exports\.routingQueue\.queue\.push\(action\);\s*for \(const callback of exports\.routingQueue\.subscribers\)/u);
    expect(queue).toMatch(/run\(ref\) \{[\s\S]*exports\.routingQueue\.queue = \[\];[\s\S]*ref\.current/u);
    // every router.* call and <Link> goes through `add`
    expect(read("build/global-state/router.js")).toContain("routingQueue_1.routingQueue.add(");
  });

  it("throws on a link made before the navigator is ready, by the readiness check the wait asks", () => {
    const store = read("build/global-state/store.js");
    expect(store).toMatch(/assertIsReady\(\) \{\s*if \(!exports\.storeRef\.current\.navigationRef\.isReady\(\)\)/u);
    expect(read("build/global-state/getNavigationAction.js")).toContain("store_1.store.assertIsReady()");
    // the container runs the queue from its mount effect, which is what the wait re-triggers
    expect(read("build/imperative-api.js")).toMatch(/routing_1\.routingQueue\.run\(ref\)/u);
  });

  it("hands every action that is not a link to the container as it is, and reads a link's address as the router does (a Settings page opens alone: nav/settings-links.ts)", () => {
    const queue = read("build/global-state/routingQueue.js");
    expect(queue).toMatch(/action\.type === 'ROUTER_LINK'[\s\S]*payload: \{ href, options \}[\s\S]*options\.event[\s\S]*options\.withAnchor/u);
    expect(queue).toMatch(/else \{\s*ref\.current\.dispatch\(action\);/u);
    // the address becomes a navigation state with the linking the container was given, as a link's own action does
    expect(read("build/global-state/getNavigationAction.js")).toContain("store_1.store.linking.getStateFromPath(href, store_1.store.linking.config)");
    // the root stack's state: a screen mounted ahead (a preload) is in `preloadedRoutes`, not `routes`
    expect(read("build/global-state/getNavigationAction.js")).toContain("navigationRef.getRootState()");
  });

  it("matches a push to a route, and to a preloaded one, by name and by the screen's id, which `dangerouslySingular` as a function makes (a sheet-only link to Settings: nav/settings-links.ts)", () => {
    const stack = read("build/layouts/StackClient.js");
    expect(stack).toMatch(
      /route = state\.routes\.findLast\(\(route\) => route\.name === action\.payload\.name && id === getId\?\.\(\{ params: route\.params \}\)\)/u,
    );
    expect(stack).toMatch(
      /route = state\.preloadedRoutes\.find\(\(route\) => route\.name === action\.payload\.name && id === getId\?\.\(\{ params: route\.params \}\)\)/u,
    );
    expect(stack).toMatch(/options\.routeGetIdList\[actionName\]/u);
    expect(read("build/useScreens.js")).toMatch(
      /typeof singular === 'function' && name\)[\s\S]*getId = \(options\) => singular\(name, options\.params \|\| \{\}\)/u,
    );
  });

  it("is reached by the paths the app imports", () => {
    expect(read("build/global-state/routing.js")).toContain("routingQueue");
    expect(read("build/global-state/store.js")).toContain("exports.store");
  });
});
