import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { routes } from "@sylo/protocol/api/routes";
import { describe, expect, it } from "vitest";

// The desktop app's keeper signs host requests for exactly the routes the backend lists for a host (backend API spec, rule 159; home spec,
// rule 34), with each route's method, path, query names and body limit. Its list is Rust (apps/desktop/src-tauri/src/home/keeper/host.rs):
// this holds it to the protocol package's table, so a route added for hosts there, or taken away, fails here until the keeper follows.
const HOST_RS = fileURLToPath(new URL("../../apps/desktop/src-tauri/src/home/keeper/host.rs", import.meta.url));

interface Listed {
  readonly name: string;
  readonly method: string;
  readonly path: string;
  readonly query: readonly string[];
  readonly body: number;
}

function keepersList(): Listed[] {
  const text = readFileSync(HOST_RS, "utf8");
  const table = text.slice(text.indexOf("pub const ROUTES"), text.indexOf("];", text.indexOf("pub const ROUTES")));
  const row = /Route \{ name: "([a-z_]+)", method: "([A-Z]+)", path: &\[([^\]]*)\], query: &\[([^\]]*)\], body: ([0-9_]+) \}/g;
  const strings = (list: string) => [...list.matchAll(/"([^"]*)"/g)].map((found) => found[1] ?? "");
  return [...table.matchAll(row)].map((found) => ({
    name: found[1] ?? "",
    method: found[2] ?? "",
    path: `/${strings(found[3] ?? "").join("/")}`,
    query: strings(found[4] ?? "").sort(),
    body: Number((found[5] ?? "").replaceAll("_", "")),
  }));
}

describe("the keeper's host routes", () => {
  it("are the routes whose callers include host, with their methods, paths, query names and body limits", () => {
    const listed = keepersList();
    const expected = routes
      .filter((route) => route.callers.includes("host"))
      .map((route) => ({
        name: route.name,
        method: route.method,
        path: route.path.replaceAll(/\{[a-z]+\}/g, "{}"),
        query: Object.keys(route.query).sort(),
        body: route.bodyLimit,
      }));
    expect(listed.length).toBeGreaterThan(0);
    expect([...listed].sort((a, b) => a.name.localeCompare(b.name))).toEqual([...expected].sort((a, b) => a.name.localeCompare(b.name)));
  });
});
