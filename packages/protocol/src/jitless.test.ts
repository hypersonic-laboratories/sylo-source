import { expect, test } from "vitest";
import * as z from "zod";
import "./jitless.ts";

test("zod parses without compiling schemas", () => {
  expect(z.config().jitless).toBe(true);
  const schema = z.object({ id: z.string(), items: z.array(z.object({ n: z.number() })) });
  expect(schema.parse({ id: "a", items: [{ n: 1 }] })).toEqual({ id: "a", items: [{ n: 1 }] });
  expect(schema.safeParse({ id: 1, items: [] }).success).toBe(false);
});
