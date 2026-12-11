// A tab whose renderer is killed (the browser-box spec, rule 32), against Chrome in a real box: the renderer process is ended with SIGKILL, as the
// kernel's out-of-memory killer ends it, Chrome shows its "Aw, Snap!" page, and the box loads the tab again at its address and says so in the
// next observation. The task then carries on in the page: a click works, and a call that was cut off by the crash is the only one that fails. It
// starts one box in local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, node, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "btabcrash-e2e";
const STEP_MS = 180_000;

const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const page = (title, extra = "") => \`<!doctype html><title>\${title}</title><body><h1>\${title}</h1>\${extra}\`;
const pages = {
  "/fares": page("Fares", '<a href="/done">Search flights</a>'),
  "/done": page("Searched"),
};
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const body = pages[new URL(req.url, "https://shop.example.com").pathname];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
}).listen(8443);
`;

describe.skipIf(!ENABLED)("a tab whose renderer was killed", () => {
  let test: TestBox;
  let sylo: Sylo;

  // Every renderer process in the box gets SIGKILL, as the kernel's out-of-memory killer ends one (Chrome's "Aw, Snap!" error code 9); the pattern's bracket keeps the shell that runs it from matching itself.
  async function killRenderers(): Promise<number> {
    const out = await docker([
      "exec",
      "-u",
      "root",
      NAME,
      "sh",
      "-c",
      "n=0; for p in /proc/[0-9]*; do if tr '\\0' ' ' < $p/cmdline 2>/dev/null | grep -q -e '--type=rendere[r]'; then kill -KILL $(basename $p) && n=$((n+1)); fi; done; echo $n",
    ]);
    return Number(out.trim());
  }

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 18, port: 20_253, udpPort: 20_255, brokerPort: 20_254, pages: PAGES_SERVER, trusted: true });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    await sylo.hello;
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "is loaded again, said once, and the task carries on in it without asking for a person",
    async () => {
      await sylo.done("open", { url: `${SHOP}/fares` });
      await settle(1000);
      expect((await sylo.done("observe")).split("\n")[0]).toBe('Page: "Fares"');

      expect(await killRenderers()).toBeGreaterThan(0);
      // Chrome says a renderer died as soon as the kernel has ended it; the observation that follows says what the box did about it.
      let after = "";
      for (let tries = 0; tries < 20 && !after.startsWith("The page of t1 crashed"); tries++) {
        await settle(500);
        after = await sylo.done("observe").catch(() => "");
      }
      expect(after.split("\n")[0]).toBe("The page of t1 crashed and was loaded again.");
      expect(after).toContain('Page: "Fares"');
      expect(after).toContain('link "Search flights"');

      const clicked = await sylo.done("click", node(after, "link", "Search flights"));
      expect(clicked.split("\n")[0]).toMatch(/^Clicked e\d+\. Outcome: navigated to "[^"]+"\.$/);
      expect(clicked).toContain('Page: "Searched"');
      expect((await sylo.done("observe")).split("\n")[0]).toBe('Page: "Searched"');
    },
    STEP_MS,
  );
});
