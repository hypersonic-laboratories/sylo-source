// A real browser task's record line, as its card and full view write it from the task's row: the site it was sent to (its first page), or no site at all.
import { describe, expect, it, vi } from "vitest";

import type { BrowserTask } from "@/core/browser/tasks";

vi.mock("expo-router", () => ({ router: {} }));
vi.mock("../../store", () => ({ useChat: () => undefined }));

const { browserRecord, noPageYet } = await import("../session");
const { splitUrl } = await import("../pages");
const { browserTaskRows } = await import("./items");

const AT = Date.UTC(2026, 9, 17, 12, 0, 0);

function record(change: Partial<BrowserTask>): string {
  const [row] = browserTaskRows(
    [{ runId: "run-1", title: "Buying a backpack", startedAt: AT, state: "running", visits: [], labels: [], asks: [], ...change }],
    null,
  );
  const browser = row?.browser;
  if (browser === undefined) throw new Error("a browser task's row carries its browser");
  return browserRecord(splitUrl(browser.session.url).domain, browser.log ?? [], row?.phase === "stopped");
}

describe("a browser task's record line", () => {
  it("names the site of the task's first page, not where it ended", () => {
    const visits = [
      { site: "example.com", at: AT + 1 },
      { site: "saucedemo.com", at: AT + 2 },
    ];
    expect(record({ visits, ended: { outcome: "done", at: AT + 3 } })).toBe("Used the browser on example.com · 2 pages");
    expect(record({ visits, ended: { outcome: "stopped", at: AT + 3 } })).toBe("Stopped on example.com");
  });

  it("says no page opened when the task ended without reaching one, never that it used the browser", () => {
    expect(record({ ended: { outcome: "done", at: AT + 3 } })).toBe("Didn’t open a page");
    expect(record({ ended: { outcome: "failed", at: AT + 3 } })).toBe("Didn’t open a page");
    expect(record({ ended: { outcome: "stopped", at: AT + 3 } })).toBe("Stopped before a page opened");
  });

  it("has reached no page until a site is named or a page is in its log", () => {
    expect(noPageYet("", [])).toBe(true);
    expect(noPageYet("example.com", [])).toBe(false);
    expect(noPageYet("", [{ action: "Opened example.com" }])).toBe(false);
  });
});
