// An instance can't be made at a Worker's global scope, where every object of a class would share it: workerd refuses randomness there, and
// making an instance draws some, so it throws when the Worker starts. `global-scope.ts` is that Worker; vitest.config.ts runs it.

import { env } from "cloudflare:workers";
import { expect, test } from "vitest";

test("an instance made at a Worker's global scope throws as the Worker starts, and one made in its handler works", async () => {
  const made = await (await env.GLOBAL_SCOPE.fetch("https://example.com/")).json();
  expect(made).toEqual({
    atGlobalScope: {
      made: false,
      error: "SyloCryptoError: a call failed inside the instance: it wiped its memory and refuses every later call",
      cause: expect.stringContaining("global scope") as string,
    },
    inHandler: { made: true },
  });
});
