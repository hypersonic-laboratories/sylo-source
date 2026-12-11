import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { buildOpenApi } from "./openapi.ts";
import { routes } from "./routes.ts";

const committed = new URL("../../../../docs/specs/backend-api/v1.openapi.json", import.meta.url);

// Compared as JSON, so formatting the file doesn't matter. Refresh it with `pnpm --filter @sylo/protocol openapi`, then `pnpm format`.
test("the committed OpenAPI document is the one the route schemas build", () => {
  expect(JSON.parse(readFileSync(committed, "utf8"))).toEqual(JSON.parse(JSON.stringify(buildOpenApi())));
});

test("the document has one operation per route, named after it", () => {
  const document = buildOpenApi() as { paths: Record<string, Record<string, { operationId: string }>> };
  const operations = Object.values(document.paths).flatMap((item) => Object.values(item).map((operation) => operation.operationId));
  expect(operations.sort()).toEqual(routes.map((route) => route.name).sort());
});
