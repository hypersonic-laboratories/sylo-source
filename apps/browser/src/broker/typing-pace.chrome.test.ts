// The time between the keys a page sees from `type`, against a real Chrome (the browser-box spec, rule 38): a page records the time of each key
// down and key up it gets while a call types a text, and the gaps and holds must be a person's, within the bounds and not the same twice. It
// runs only when asked, with SYLO_CHROME the path of a Chrome for Testing (or Chromium) binary: it starts one headless Chrome of its own, with a
// profile in a temporary directory. SYLO_TYPING_OUT, when set, is a file the intervals are written to as JSON.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BrowserDriver } from "./browser.ts";
import { Cdp } from "./cdp.ts";
import { KEY_GAP_MAX_MS, KEY_GAP_MIN_MS, KEY_HOLD_MIN_MS } from "./typing-pace.ts";

// biome-ignore lint/style/noProcessEnv: the switch that runs this test, and the Chrome it starts.
const CHROME = process.env.SYLO_CHROME;
// biome-ignore lint/style/noProcessEnv: where the measured intervals go, when asked.
const OUT = process.env.SYLO_TYPING_OUT;

const PAGE = `<!doctype html><title>typing</title><label>Email <input id=email></label><script>
window.__keys = [];
for (const type of ['keydown', 'keyup']) {
  document.getElementById('email').addEventListener(type, (event) => { window.__keys.push([type, event.key, event.timeStamp, event.isTrusted]); });
}
</script>`;

type Seen = Array<[type: string, key: string, at: number, trusted: boolean]>;

/** Types `text` into the page's field with the real driver, and returns what the page saw of the keys, and how long the call took. */
async function typedAndSeen(text: string): Promise<{ seen: Seen; ms: number }> {
  const dir = mkdtempSync(join(tmpdir(), "typing-pace-"));
  const file = join(dir, "page.html");
  writeFileSync(file, PAGE);
  const chrome = spawn(
    CHROME ?? "",
    [
      "--headless=new",
      `--user-data-dir=${dir}/profile`,
      "--use-mock-keychain",
      "--password-store=basic",
      "--no-first-run",
      "--remote-debugging-pipe",
      `file://${file}`,
    ],
    { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] },
  );
  try {
    const cdp = Cdp.overPipe(chrome.stdio[3] as never, chrome.stdio[4] as never);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const driver = await BrowserDriver.attach(cdp);
    const seen = String(await driver.observe({ minor: 2 } as never));
    const ref = seen.match(/(e\d+) textbox "Email"/)?.[1];
    const started = Date.now();
    await driver.act({
      callId: "c1",
      op: "type",
      args: { ref, role: "textbox", name: "Email", text },
      deadline: Date.now() + 15_000,
      cancelled: new AbortController().signal,
      connection: 1,
      minor: 2,
    } as never);
    const ms = Date.now() - started;
    const evaluated = (await cdp.send("Target.getTargets")) as { targetInfos: Array<{ targetId: string; type: string }> };
    const target = evaluated.targetInfos.find((each) => each.type === "page")?.targetId ?? "";
    const { sessionId } = (await cdp.send("Target.attachToTarget", { targetId: target, flatten: true })) as { sessionId: string };
    const result = (await cdp.send("Runtime.evaluate", { expression: "JSON.stringify(window.__keys)", returnByValue: true }, { sessionId })) as {
      result: { value: string };
    };
    return { seen: JSON.parse(result.result.value) as Seen, ms };
  } finally {
    const exited = new Promise((resolve) => chrome.once("exit", resolve));
    chrome.kill();
    await exited;
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

/** The middle of the values: one spike of a loaded runner moves it no more than any other one value. */
export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] ?? 0) : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/** The times from each key up to the next key down (the gaps), and from each key down to its key up (the holds). */
export function intervals(seen: Seen): { gaps: number[]; holds: number[]; downs: number[] } {
  const gaps: number[] = [];
  const holds: number[] = [];
  const downs: number[] = [];
  let down: number | undefined;
  let up: number | undefined;
  for (const [type, , at] of seen) {
    if (type === "keydown") {
      if (up !== undefined) {
        gaps.push(at - up);
      }
      if (down !== undefined) {
        downs.push(at - down);
      }
      down = at;
    } else if (down !== undefined) {
      holds.push(at - down);
      up = at;
    }
  }
  return { gaps, holds, downs };
}

describe.skipIf(CHROME === undefined)("the keys a page sees from type, in a real Chrome", () => {
  it("come a person's time apart, held a person's time, and never evenly", async () => {
    const { seen, ms } = await typedAndSeen("ana.perez.example");
    const { gaps, holds, downs } = intervals(seen);
    if (OUT !== undefined) {
      writeFileSync(OUT, JSON.stringify({ gaps, holds, downs, ms, trusted: seen.every((each) => each[3]) }));
    }
    expect(seen.every((each) => each[3])).toBe(true);
    expect(gaps).toHaveLength(16);
    expect(holds).toHaveLength(17);
    // The least the pace draws from: a timer never ends early, so the keys are never nearer than that. The most it draws to is not asserted on any
    // one gap of a real Chrome, which a loaded runner stretches (the pace's own bounds are exact in typing-pace.test.ts). What is kept of the
    // cadence is the median gap, which a spike on a few keys does not move: no more than the middle of the range a gap is drawn from, and a generous
    // 40 ms for the round trip of each key to the page.
    for (const gap of gaps) {
      expect(gap).toBeGreaterThanOrEqual(KEY_GAP_MIN_MS);
    }
    for (const hold of holds) {
      expect(hold).toBeGreaterThanOrEqual(KEY_HOLD_MIN_MS);
    }
    expect(median(gaps)).toBeLessThanOrEqual((KEY_GAP_MIN_MS + KEY_GAP_MAX_MS) / 2 + 40);
    expect(new Set(gaps.map((each) => Math.round(each))).size).toBeGreaterThan(8);
  }, 30_000);
});
