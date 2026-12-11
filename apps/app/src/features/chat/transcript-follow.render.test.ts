/**
 * The web chat follows a new reply at the bottom, in a real browser (headless Chrome): the real web transcript (./Transcript.web) with its real list, follow and pin, in a page of its own
 * (test-support/transcript-follow, bundled for the browser by vite). Three things are held:
 * - at the bottom, a reply that grows word by word, and the cards that come after it, are followed to the end, and the jump-to-latest circle stays away;
 * - at the bottom, one scroll event can carry two things together: the browser clamping the offset to a content that is 48 pt shorter (the composer shortening as the reply's first lines
 *   land) and the content growing. Read as numbers that is an offset that fell while the end moved away, the shape of a scroll up, and it took the pin: the reply then sat below the
 *   fold with the circle showing. With no hand near, such an event is no scroll up (./end-follow.ts scrollStep `person`, ./hand-on-list.ts handNear);
 * - read further up, the list stays where the person put it, a wheel or not, whatever arrives below.
 *
 * Needs a Chrome (ui/headlessChrome.ts); a machine with none says so and stands down (SYLO_REQUIRE_CHROME=1 makes it fail instead).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { chrome, join, measureLive, node, REQUIRE, readFileSync } from "../../ui/headlessChrome.ts";

const fs = node.getBuiltinModule("node:fs") as { mkdtempSync(prefix: string): string; rmSync(path: string, o: { recursive: boolean; force: boolean }): void };
const os = node.getBuiltinModule("node:os") as { tmpdir(): string };
const childProcess = node.getBuiltinModule("node:child_process") as {
  spawnSync(
    command: string,
    args: string[],
    options: { encoding: "utf8"; timeout: number; env: Record<string, string | undefined> },
  ): { status: number | null; stderr: string };
};

const APP = filePathOf(new URL("../../../", import.meta.url));

type Probe = { gap: number; jump: string | undefined; top: number; steps?: number[] };

let bundle = "";
beforeAll(() => {
  if (!chrome) return;
  const dir = fs.mkdtempSync(join(os.tmpdir(), "transcript-follow-"));
  try {
    const built = childProcess.spawnSync(
      join(APP, "node_modules/.bin/vite"),
      ["build", "-c", join(APP, "test-support/transcript-follow/vite.config.mjs"), "--outDir", dir],
      {
        encoding: "utf8",
        timeout: 120_000,
        // the test runner's NODE_ENV is "test", which makes the build's JSX the development one while the page defines production
        env: { ...node.env, NODE_ENV: "production" },
      },
    );
    expect(built.status, built.stderr).toBe(0);
    bundle = readFileSync(join(dir, "page.js"), "utf8");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 150_000);

// what every scenario's script has: the list's scroller, how far its end is below what shows, and the circle
const HELPERS = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const T = () => globalThis.__transcript;
const scroller = () => [...document.querySelectorAll("div")].find((e) => e.scrollHeight > e.clientHeight + 5 && /auto|scroll/.test(getComputedStyle(e).overflowY));
const gap = () => { const s = scroller(); return Math.round(s.scrollHeight - s.clientHeight - s.scrollTop); };
const jump = () => document.getElementById("jump")?.dataset.visible;
const probe = () => ({ gap: gap(), jump: jump(), top: Math.round(scroller().scrollTop) });
const BASE = Array.from({ length: 30 }, (_, i) => ({ id: "m" + i, lines: 2 + (i % 5) }));
const out = (v) => { document.getElementById("out").textContent = JSON.stringify(v); };
`;

function run(script: string): Probe[] | null {
  if (!chrome) {
    expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
    console.warn("transcript-follow.render: no browser; the render was skipped");
    return null;
  }
  const html = `<!doctype html><meta charset=utf-8><style>html,body,#root{margin:0;height:100%}</style><div id="root"></div><pre id="out"></pre>
<script>window.process={env:{NODE_ENV:"production"}};window.onerror=(m)=>{document.getElementById("out").textContent="ERR "+m}</script>
<script>${bundle.replaceAll("</script", "<\\/script")}</script>
<script>${HELPERS}(async () => { await sleep(1500); ${script} })();</script>`;
  if (node.env.DUMP) (node.getBuiltinModule("node:fs") as { writeFileSync(p: string, d: string): void }).writeFileSync(node.env.DUMP, html);
  const got = measureLive(chrome, html, 20_000, 420, 700) as Probe[] | null;
  if (got === null) {
    expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
    console.warn("transcript-follow.render: the browser did not draw the page; the render was skipped");
  }
  return got;
}

describe("the web transcript, drawn in a real browser", () => {
  it("follows a reply that grows and the cards after it while the person is at the bottom", () => {
    const got = run(`
      const seen = [probe()];
      const user = { id: "u", lines: 3 };
      T().send(); T().setRows([...BASE, user]); await sleep(700); seen.push(probe());
      T().setLive(true);
      for (let lines = 1; lines <= 14; lines++) { T().setRows([...BASE, user, { id: "r", lines }]); await sleep(120); }
      await sleep(700); seen.push(probe());
      T().setLive(false);
      T().setRows([...BASE, user, { id: "r", lines: 14 }, { id: "card", lines: 8 }]); await sleep(900); seen.push(probe());
      T().setRows([...BASE, user, { id: "r", lines: 14 }, { id: "card", lines: 8 }, { id: "next", lines: 5 }]); await sleep(900); seen.push(probe());
      out(seen);
    `);
    if (got === null) return;
    expect(got).toHaveLength(5);
    for (const at of got) {
      expect(at.gap).toBeLessThanOrEqual(1);
      expect(at.jump).toBe("false");
    }
  }, 60_000);

  it("keeps following when the composer shortens and the reply grows in the same scroll event", () => {
    // the browser clamps the offset when the content gets shorter, then the reply's room appears, and ONE scroll event reports both: the offset fell 48 and the end is 148 away
    const got = run(`
      const s = scroller();
      const box = s.firstElementChild;
      const pad = parseFloat(getComputedStyle(box).paddingBottom);
      const last = [...s.querySelectorAll("div")].filter((e) => e.textContent === "m29" && e.children.length === 1).at(-1);
      const height = last.getBoundingClientRect().height;
      const events = [];
      s.addEventListener("scroll", () => events.push(gap()));
      box.style.paddingBottom = pad - 48 + "px"; void box.offsetHeight;
      last.style.height = height + 148 + "px"; void box.offsetHeight;
      await sleep(1500);
      out([{ ...probe(), steps: events }]);
    `);
    if (got === null) return;
    // the event that carried both reported the end 148 away; the list was still pinned and brought itself there
    expect(got[0]?.steps?.[0]).toBe(148);
    expect(got[0]?.gap).toBeLessThanOrEqual(1);
    expect(got[0]?.jump).toBe("false");
  }, 60_000);

  it("stays where the person put it when they read further up, with a wheel or without, whatever arrives below", () => {
    const got = run(`
      const s = scroller();
      const seen = [];
      // a wheel toward the top, then the list moves
      s.dispatchEvent(new WheelEvent("wheel", { deltaY: -400, bubbles: true, cancelable: true }));
      s.scrollTop -= 400; await sleep(500);
      const at = probe(); seen.push(at);
      T().setLive(true);
      const user = { id: "u", lines: 3 };
      T().setRows([...BASE, user]); await sleep(500);
      for (let lines = 1; lines <= 10; lines++) { T().setRows([...BASE, user, { id: "r", lines }]); await sleep(120); }
      await sleep(900); seen.push(probe());
      // a scroll with no wheel (a scroll bar's keyboard, a screen reader): the content is as it was, so the end is as far as the offset fell
      s.scrollTop -= 500; await sleep(500);
      const second = probe(); seen.push(second);
      T().setRows([...BASE, user, { id: "r", lines: 10 }, { id: "card", lines: 8 }]); await sleep(900); seen.push(probe());
      out(seen);
    `);
    if (got === null) return;
    const [first, afterReply, second, afterCard] = got;
    expect(first?.jump).toBe("true");
    expect(afterReply?.top).toBeCloseTo(first?.top ?? 0, -1);
    expect(afterReply?.jump).toBe("true");
    expect(afterCard?.top).toBeCloseTo(second?.top ?? 0, -1);
    expect(afterCard?.jump).toBe("true");
  }, 60_000);
});
