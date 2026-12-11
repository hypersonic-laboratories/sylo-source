// The browser half of the Mepedia date scan (README in run.ts). Drives the sample-data web build through every Mepedia screen at the clocks
// it is given, and writes what each screen shows (its visible text and its labels) to scan-<size>-<theme>-<clocks>.json; detect.ts judges the dates.
//
// Two ways in, one walk:
//   fleet   node scripts/hf-browser.mjs --out <dir> collect.mjs <base> <size> <theme> <clock,clock,...>   (default export, run on a worker)
//   local   node collect.mjs --local <base> <size> <theme> <clocks> <outDir>   (Playwright from PLAYWRIGHT_MODULE, a headless Chromium)
// <size> is mobile (390x844) or desktop (1280x800); <theme> light or dark; a clock is a day and time, as `?at=` takes it.
//
// Plain JavaScript with no imports, so a fleet worker can run it alone.

const SIZES = { mobile: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };

/** Every Mepedia screen the sample-data build has, by the route that opens it: the live-dates world (a signed-in build's pages) and the sample pages. */
export const WORLDS = {
  // the pages, facts and sources a signed-in build has, over notes that carry every style of date
  dates: "live-dates",
  // the sample encyclopedia: history, export, a line's source
  sample: "off",
};

const settle = async (page, ms = 600) => {
  await page.waitForTimeout(ms);
  let last = -1;
  for (let i = 0; i < 6; i++) {
    const now = await page.evaluate(() => document.body.innerText.length);
    if (now === last) {
      break;
    }
    last = now;
    await page.waitForTimeout(250);
  }
};

/** What the screen shows: the text a reader sees (NBSP read as a space), and the labels read aloud and the tooltips. */
const read = (page) =>
  page.evaluate(() => {
    const text = document.body.innerText.replaceAll("\u00A0", " ");
    const labels = [];
    for (const el of document.querySelectorAll("[aria-label],[title],img[alt],[placeholder]")) {
      for (const name of ["aria-label", "title", "alt", "placeholder"]) {
        const v = el.getAttribute(name);
        if (v && (!el.checkVisibility || el.checkVisibility())) {
          labels.push(v.replaceAll("\u00A0", " "));
        }
      }
    }
    return { text, labels: [...new Set(labels)] };
  });

/** A client-side move to a route (the pretend session, the clock and the world are kept: a reload would drop them). */
const go = async (page, path) => {
  await page.evaluate((to) => {
    window.history.pushState(null, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);
  await settle(page);
};

/** Opens everything on the screen that is folded (References, a page's sections): clicked until none is left. */
const unfold = async (page) => {
  for (let round = 0; round < 3; round++) {
    const did = await page.evaluate(() => {
      const closed = [...document.querySelectorAll('[aria-expanded="false"]')].filter((el) => !el.checkVisibility || el.checkVisibility());
      for (const el of closed.slice(0, 12)) {
        el.click();
      }
      return closed.length;
    });
    if (did === 0) {
      return;
    }
    await page.waitForTimeout(300);
  }
};

export async function walk({ page, base, clock, size, theme, log = () => {} }) {
  const out = [];
  const started = Date.now();
  const at = `at=${encodeURIComponent(clock)}`;
  const shot = async (screen, { expand = true } = {}) => {
    const seen = await read(page);
    out.push({ clock, size, theme, screen, ...seen });
    if (expand) {
      await unfold(page);
      const after = await read(page);
      if (after.text !== seen.text) {
        out.push({ clock, size, theme, screen: `${screen} (unfolded)`, ...after });
      }
    }
    log(`${((Date.now() - started) / 1000).toFixed(0)}s ${clock} ${size} ${theme} ${screen}`);
  };
  const segment = async (name) => {
    const tab = page.getByRole("tab", { name, exact: true }).first();
    // a real press, and where something sits over the row (the phone's tab bar), the element's own click
    await tab.click({ timeout: 3000 }).catch(() => tab.dispatchEvent("click", {}, { timeout: 3000 }));
    await settle(page, 700);
    const selected = await tab.getAttribute("aria-selected", { timeout: 2000 }).catch(() => null);
    if (selected !== "true") {
      throw new Error(`the ${name} segment did not open`);
    }
  };

  // ── a build with a backend's Mepedia: the pretend session over notes in every style of date
  await page.goto(`${base}/mepedia?world=${WORLDS.dates}&front=new&${at}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await page.waitForFunction(() => window.__syloDatesScan !== undefined, null, { timeout: 120000 });
  await settle(page, 2500);
  const hook = await page.evaluate(() => ({
    pages: window.__syloDatesScan.pages(),
    sources: window.__syloDatesScan.sources,
    fixtures: window.__syloDatesScan.fixtures,
  }));
  await shot("Home (New)");
  for (const name of ["Pages", "Facts", "Sources", "Globe"]) {
    await segment(name).then(
      () => shot(`Home: ${name}`),
      (e) => out.push({ clock, size, theme, screen: `Home: ${name}`, error: `no ${name} segment: ${String(e).slice(0, 120)}`, text: "", labels: [] }),
    );
  }
  for (const each of hook.pages) {
    await go(page, `/mepedia/${each.id}?${at}`);
    await shot(`Page ${each.id === "you" ? "(you)" : each.name}`);
  }
  for (const id of hook.sources) {
    await go(page, `/mepedia/sources/${id}?${at}`);
    await shot(`Source ${id.slice(-2)}`);
  }
  await go(page, `/notes?${at}`);
  await shot("All notes");
  await go(page, `/memory?${at}`);
  await shot("Memory (import, export)");

  // ── the sample encyclopedia: a page's history, an earlier version of it, a line's source, export
  await go(page, `/mepedia?world=${WORLDS.sample}&${at}`);
  await shot("Sample: Home");
  for (const route of ["you", "maya", "sam"]) {
    await go(page, `/mepedia/${route}?${at}`);
    await shot(`Sample page ${route}`);
  }
  for (const route of ["maya/birthday", "maya/cello", "you/penicillin", "maya/history"]) {
    await go(page, `/mepedia/${route}?${at}`);
    await shot(`Sample ${route}`);
  }
  await go(page, `/memory?${at}`);
  await shot("Sample: Memory (export)");
  return { screens: out, fixtures: hook.fixtures };
}

// biome-ignore lint/style/noDefaultExport: hf-browser runs a script's default export
export default async function fleet({ launch, outDir, args }) {
  const [base, size = "desktop", theme = "light", clocks = ""] = args;
  if (!base || clocks === "") {
    throw new Error("usage: collect.mjs <base> <mobile|desktop> <light|dark> <clock,clock,...>");
  }
  const fs = await import("node:fs");
  const ctx = await launch();
  const screens = [];
  let fixtures = [];
  for (const clock of clocks.split(",")) {
    const page = await ctx.newPage();
    await page.setViewportSize(SIZES[size]);
    await page.emulateMedia({ colorScheme: theme });
    page.on("pageerror", (e) => console.log("pageerror", String(e).slice(0, 200)));
    const done = await walk({ page, base: base.replace(/\/$/, ""), clock, size, theme, log: (m) => console.log(m) });
    screens.push(...done.screens);
    fixtures = done.fixtures;
    await page.close();
  }
  fs.writeFileSync(`${outDir}/scan-${size}-${theme}-${clocks.replace(/\D/g, "")}.json`, JSON.stringify({ screens, fixtures }));
  await ctx.close?.();
}

// local: the same walk on a headless Chromium of this machine
// (only when asked for with --local: a fleet worker runs this file under its own harness)
if (process.argv[2] === "--local") {
  const [base, size, theme, clocks, outDir] = process.argv.slice(3);
  const { createRequire } = await import("node:module");
  const mod = process.env.PLAYWRIGHT_MODULE;
  if (!mod) {
    throw new Error("local runs need PLAYWRIGHT_MODULE, the path of a playwright package (its directory)");
  }
  const { chromium } = createRequire(`${mod}/`)(mod);
  const browser = await chromium.launch({ headless: true });
  await fleet({
    args: [base, size, theme, clocks],
    outDir,
    launch: async () => ({ newPage: async () => (await browser.newContext()).newPage(), close: () => browser.close() }),
  });
}
