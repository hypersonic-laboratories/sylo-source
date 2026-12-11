// A pop-up that Chrome puts in another task's Chrome window (the browser-box spec, rules 120 and 121) against Chrome in a real box: a link of
// task A's pop-up window is opened by Chrome in the tabbed window it last had active, which is task B's; A's next tab is still opened in A's own
// Chrome window and B's in B's, so closing B's window leaves nothing of A's and nothing of B's is left in A's. It starts one box in local Docker
// from the built image, so it runs only when asked: SYLO_BOX_TEST=1.
import { readBoxWindowOpened } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, node, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "bshare-popup-e2e";
const STEP_MS = 120_000;

// Pages with a title each; /popper opens a pop-up window of /beta, whose link opens a new tab.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const page = (title, colour, extra = "") => \`<!doctype html><title>\${title}</title><body style="background:\${colour}"><h1>\${title}</h1>\${extra}\`;
const pages = {
  "/alpha": page("Alpha", "#d33"),
  "/beta": page("Beta", "#33d", '<a href="/gamma" target="_blank">Open gamma</a>'),
  "/gamma": page("Gamma", "#3a3"),
  "/echo": page("Echo", "#eee"),
  "/popper": page("Popper", "#ccc", '<button onclick="window.open(\\'/beta\\', \\'_blank\\', \\'popup,width=400,height=300\\')">Pop out</button>'),
};
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const body = pages[new URL(req.url, "https://shop.example.com").pathname];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
}).listen(8443);
`;

describe.skipIf(!ENABLED)("a pop-up in another window's Chrome window", () => {
  let test: TestBox;
  let sylo: Sylo;

  // The titles of the Chrome windows the X display has, one each: a window shows its selected tab's title.
  async function chromeWindows(): Promise<string[]> {
    const out = await docker([
      "exec",
      "-u",
      "neko",
      "-e",
      "DISPLAY=:99.0",
      NAME,
      "sh",
      "-c",
      "for w in $(xdotool search --onlyvisible --class google-chrome); do xdotool getwindowname $w; done",
    ]).catch(() => "");
    return out
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "");
  }

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 9, port: 20_243, udpPort: 20_245, brokerPort: 20_244, pages: PAGES_SERVER, trusted: true });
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
    "opens each window's next tab in its own Chrome window after a pop-up link of one landed in the other's",
    async () => {
      await sylo.done("open", { window: "w1", url: `${SHOP}/alpha` });
      const w2 = readBoxWindowOpened(await sylo.done("window_new", { url: `${SHOP}/popper` }))?.window ?? "";
      expect(w2).toBe("w2");
      expect(await chromeWindows()).toEqual(expect.arrayContaining(["Popper - Google Chrome", "Alpha - Google Chrome"]));

      // w2's page opens a pop-up window, which joins w2 as a tab; a link of the pop-up opens a tab that Chrome puts in the tabbed window it
      // last had active, which is w1's (the display's): the tab is w2's, and w2's current tab, but it is in w1's Chrome window.
      const popper = await sylo.done("observe", { window: w2 });
      await sylo.done("click", { window: w2, ...node(popper, "button", "Pop out") });
      await settle(1000);
      const pop = (await sylo.done("tabs_list", { window: w2 })).split("\n").find((line) => line.includes('"Beta"'));
      await sylo.done("tabs_switch", { window: w2, tab: String(pop?.trim().split(" ")[0]) });
      const beta = await sylo.done("observe", { window: w2 });
      await sylo.done("click", { window: w2, ...node(beta, "link", "Open gamma") });
      await settle(1000);
      expect(await sylo.done("tabs_list", { window: w2 })).toContain('"Gamma"');
      expect(await sylo.done("tabs_list", { window: "w1" })).not.toContain("Gamma");

      // w2's next tab is opened in w2's own Chrome window, where it is the selected tab: the window that showed Popper shows it. Opened by the
      // pop-up link's page it would be in w1's, whose selected tab the box puts back, and no window would show it.
      await sylo.done("tabs_new", { window: w2, url: `${SHOP}/echo` });
      await settle(1000);
      const shown = await chromeWindows();
      expect(shown).toContain("Echo - Google Chrome");
      expect(shown).not.toContain("Popper - Google Chrome");
      expect(shown).toContain("Alpha - Google Chrome");
      expect(await sylo.done("tabs_list", { window: "w1" })).toBe(`Tabs:\n  t1 (this one) "Alpha" ${SHOP}/alpha`);

      // w1's next tab is opened in w1's own Chrome window, and w2's stays as it was.
      await sylo.done("tabs_new", { window: "w1", url: `${SHOP}/gamma` });
      await settle(1000);
      const after = await chromeWindows();
      expect(after).toContain("Gamma - Google Chrome");
      expect(after).toContain("Echo - Google Chrome");
      expect(after).not.toContain("Alpha - Google Chrome");
      expect(await sylo.done("tabs_list", { window: "w1" })).toContain('"Gamma"');
      expect(await sylo.done("tabs_list", { window: w2 })).not.toContain("Alpha");
    },
    STEP_MS,
  );
});
