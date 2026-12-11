// The box's screen against Chrome in a real box: a desktop by default, so a page lays out as it does in a desktop's window; a phone's shape only
// while a view of a phone's shape holds control (the browser-box spec, rule 126); the desktop again once control is your Sylo's. It starts one box in
// local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1 (and `pnpm --filter @sylo/browser box build` first).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ENABLED, Person, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-screen-e2e";
const STEP_MS = 120_000;

// One page that says which layout its media queries chose and how wide its window is in CSS pixels, redrawn when the window changes.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const page = \`<!doctype html><title>Layout</title>
<style>#nav { display: none } @media (min-width: 1024px) { #nav { display: block } }</style>
<nav id="nav">Desktop menu</nav><p id="said">Layout: loading</p>
<script>
const say = () => { document.getElementById("said").textContent = "Layout: " + (innerWidth >= 1024 ? "desktop" : "phone") + " " + innerWidth + " wide"; };
addEventListener("resize", say); say();
</script>\`;
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page);
}).listen(8443);
`;

describe.skipIf(!ENABLED)("the box's screen", () => {
  let test: TestBox;
  let sylo: Sylo;

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 17, port: 20_580, udpPort: 20_581, brokerPort: 20_582, pages: PAGES_SERVER, trusted: true });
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

  const layout = async (): Promise<string> => {
    const seen = await sylo.done("observe", {});
    const at = seen.indexOf("Layout:");
    // the observation quotes the page's words, so the line ends with the quote that closes them
    return at < 0 ? "no layout" : (seen.slice(at).split(/["\n]/)[0] ?? "").trim();
  };
  // the page redraws on a resize, which follows the screen by a moment
  const layoutBecomes = async (want: RegExp): Promise<string> => {
    let seen = "";
    for (let tries = 0; tries < 40 && !want.test(seen); tries++) {
      seen = await layout();
      await settle(250);
    }
    return seen;
  };

  it(
    "is a desktop, 1280 CSS pixels wide, for a view that only watches; a phone's shape while a phone holds control; the desktop again after",
    async () => {
      await sylo.done("open", { url: `${SHOP}/` });
      expect(await layoutBecomes(/desktop/)).toBe("Layout: desktop 1280 wide");

      const person = await Person.join(sylo, test.box, "p1");
      expect(person.screens).toEqual(["1920x1200"]);

      // a view that is not the one with control is not heard: watching never changes the box
      person.viewport(390, 760);
      await settle(1500);
      expect(person.screens).toEqual(["1920x1200"]);
      expect(await layout()).toBe("Layout: desktop 1280 wide");

      await sylo.done("view_control", { view: person.view, control: "person" });
      try {
        person.viewport(390, 760);
        await person.screenBecomes("768x1536");
        expect(await layoutBecomes(/phone/)).toBe("Layout: phone 512 wide");

        // a window of a desktop's shape takes a desktop's
        person.viewport(1440, 900);
        await person.screenBecomes("1920x1200");
        expect(await layoutBecomes(/desktop/)).toBe("Layout: desktop 1280 wide");
        person.viewport(390, 760);
        await person.screenBecomes("768x1536");
      } finally {
        await sylo.done("view_control", { view: person.view, control: "sylo" });
      }
      expect(person.screen).toBe("1920x1200");
      expect(await layoutBecomes(/desktop/)).toBe("Layout: desktop 1280 wide");
      await person.leave();
    },
    STEP_MS,
  );

  it(
    "goes back to the desktop when the view that held control closes",
    async () => {
      const person = await Person.join(sylo, test.box, "p2");
      await sylo.done("view_control", { view: person.view, control: "person" });
      person.viewport(390, 760);
      await person.screenBecomes("768x1536");
      await person.leave();
      expect(await layoutBecomes(/desktop/)).toBe("Layout: desktop 1280 wide");
    },
    STEP_MS,
  );
});
