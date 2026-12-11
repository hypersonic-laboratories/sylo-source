// A window's still (the browser-box spec, rules 157 and 158) against Chrome in a real box: a window behind the front one is pictured with its
// live content and without Chrome's focus or front window changing; the picture is a JPEG within the limits at the width asked; a page with a
// secret-class field is not pictured until the tab is on another document; a window the person holds is theirs. It starts one box in local
// Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1.
import { BOX_MAX_THUMB_BYTES, readBoxWindowThumb } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, node, Person, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "bshare-thumb-e2e";
const STEP_MS = 120_000;

// /alpha is the front window's static page; /busy counts up in the page; /login holds a password field.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const page = (title, colour, extra = "") => \`<!doctype html><title>\${title}</title><body style="background:\${colour};font:48px sans-serif"><h1>\${title}</h1>\${extra}\`;
const pages = {
  "/alpha": page("Alpha", "#d33"),
  "/busy": page("Busy", "#33d", '<p id="n">0</p><script>let n = 0; setInterval(() => { document.getElementById("n").textContent = String(++n); document.body.style.background = "hsl(" + ((n * 37) % 360) + " 70% 50%)"; }, 100);</script>'),
  "/login": page("Login", "#eee", '<label>Password <input type="password" id="pw" name="password"></label>'),
};
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const body = pages[new URL(req.url, "https://shop.example.com").pathname];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
}).listen(8443);
`;

describe.skipIf(!ENABLED)("a window's still in a box", () => {
  let test: TestBox;
  let sylo: Sylo;

  // The title of the Chrome window that has the X display's focus.
  async function frontWindow(): Promise<string> {
    return (await docker(["exec", "-u", "neko", "-e", "DISPLAY=:99.0", NAME, "sh", "-c", "xdotool getactivewindow getwindowname"]).catch(() => "")).trim();
  }

  async function still(args: Record<string, string | number>): Promise<NonNullable<ReturnType<typeof readBoxWindowThumb>>> {
    const read = readBoxWindowThumb(await sylo.done("window_thumb", args));
    if (read === undefined) {
      throw new Error("the box answered a still that rule 157 doesn't give");
    }
    return read;
  }

  beforeAll(async () => {
    test = await startTestBox({ name: NAME, slot: 14, port: 20_500, udpPort: 20_501, brokerPort: 20_502, pages: PAGES_SERVER, trusted: true });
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
    "pictures a window behind the front one, live, at the width asked, with the front window and the focus where they were",
    async () => {
      await sylo.done("open", { url: `${SHOP}/alpha` });
      await sylo.done("window_new", { url: `${SHOP}/busy` });
      await settle(1500);
      const front = await frontWindow();
      const pictures: Uint8Array[] = [];
      for (let take = 0; take < 6; take++) {
        const read = await still({ window: "w2" });
        expect(read).toMatchObject({ window: "w2", w: 128 });
        expect(read.h).toBeGreaterThan(0);
        expect(read.data.length).toBeLessThanOrEqual(BOX_MAX_THUMB_BYTES);
        expect([...read.data.slice(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
        pictures.push(read.data);
        await settle(300);
      }
      // The page counts and changes colour: its pictures are not all the same, so what is pictured is live, though the window is behind.
      expect(new Set(pictures.map((bytes) => Buffer.from(bytes).toString("base64"))).size).toBeGreaterThan(1);
      // Nothing was raised, focused or switched: the front window is the first's still, and its page is the one a call without a window reads.
      expect(await frontWindow()).toBe(front);
      expect(await sylo.done("observe", {})).toContain("Alpha");
      for (const width of [64, 256]) {
        expect(await still({ window: "w2", width })).toMatchObject({ w: width });
      }
      // The first window, by no window, is pictured the same.
      expect(await still({})).toMatchObject({ window: "w1", w: 128 });
    },
    STEP_MS,
  );

  it(
    "refuses a window that isn't there, a width out of the limits, and a page with a secret-class field until the tab is on another document",
    async () => {
      expect(await sylo.call("window_thumb", { window: "w9" })).toMatchObject({ outcome: "refused", code: "not_found" });
      expect(await sylo.call("window_thumb", { window: "w2", width: 63 })).toMatchObject({ outcome: "refused", code: "invalid_args" });
      expect(await sylo.call("window_thumb", { window: "w2", width: 257 })).toMatchObject({ outcome: "refused", code: "invalid_args" });
      await sylo.done("open", { window: "w1", url: `${SHOP}/login` });
      const page = await sylo.done("observe", { window: "w1" });
      expect(node(page, "password", "Password")).toBeDefined();
      expect(await sylo.call("window_thumb", { window: "w1" })).toMatchObject({ outcome: "refused", code: "secret_field" });
      expect(await sylo.call("window_thumb", {})).toMatchObject({ outcome: "refused", code: "secret_field" });
      // The other window is pictured meanwhile, and the first again once its tab is on another document.
      expect(await still({ window: "w2" })).toMatchObject({ window: "w2" });
      await sylo.done("open", { window: "w1", url: `${SHOP}/alpha` });
      expect(await still({ window: "w1" })).toMatchObject({ window: "w1" });
    },
    STEP_MS,
  );

  it(
    "leaves a window the person holds to the person, and pictures the other",
    async () => {
      const person = await Person.join(sylo, test.box, "p1");
      try {
        await sylo.done("view_control", { view: "p1", control: "person" });
        expect(await sylo.call("window_thumb", { window: "w1" })).toMatchObject({ outcome: "refused", code: "person_active" });
        expect(await sylo.call("window_thumb", {})).toMatchObject({ outcome: "refused", code: "person_active" });
        await sylo.done("view_control", { view: "p1", control: "sylo" });
        expect(await still({ window: "w1" })).toMatchObject({ window: "w1" });
      } finally {
        await person.leave();
      }
    },
    STEP_MS,
  );
});
