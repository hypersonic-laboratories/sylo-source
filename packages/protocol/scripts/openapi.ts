// Writes the backend API's OpenAPI document from the route schemas. Run `pnpm --filter @sylo/protocol openapi`, then `pnpm format`.
// biome-ignore lint/correctness/noNodejsModules: a build step run only by Node, never part of what the package exports.
import { writeFileSync } from "node:fs";
import { buildOpenApi } from "../src/api/openapi.ts";

const target = new URL("../../../docs/specs/backend-api/v1.openapi.json", import.meta.url);
writeFileSync(target, `${JSON.stringify(buildOpenApi(), null, 2)}\n`);
