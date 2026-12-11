// How a closed browser reads in the thread: each way a task ends has one mark and the words that agree with it, and no failure says "Used the browser".
import { describe, expect, it, vi } from "vitest";

import type { BrowserTask } from "@/core/browser/tasks";

vi.mock("expo-router", () => ({ router: {} }));
vi.mock("../../store", () => ({ useChat: () => undefined }));

const { browserEndReceipt, closedRecord } = await import("../session");
const { browserTaskRows } = await import("./items");

const AT = Date.UTC(2026, 9, 27, 12, 0, 0);
const log = [{ action: "Opened github.com", url: "https://github.com/login" }];

describe("a closed browser's receipt", () => {
  it("is a check by 'Used the browser' for a task that finished on a page, a dash for one that reached none", () => {
    expect(browserEndReceipt("github.com", log, "done")).toEqual({ mark: "done", text: "Used the browser on github.com · 1 page" });
    expect(browserEndReceipt("", [], "done")).toEqual({ mark: "neutral", text: "Didn’t open a page" });
  });

  it("is a dash by its own wording for a task called off", () => {
    expect(browserEndReceipt("github.com", log, "stopped")).toEqual({ mark: "neutral", text: "Stopped on github.com" });
    expect(browserEndReceipt("", [], "stopped")).toEqual({ mark: "neutral", text: "Stopped before a page opened" });
  });

  it("is the red mark by what failed for a task that did not finish, never a check and never 'Used the browser'", () => {
    expect(browserEndReceipt("github.com", log, "failed")).toEqual({ mark: "failed", text: "Couldn’t finish on github.com" });
    expect(browserEndReceipt("", [], "failed")).toEqual({ mark: "failed", text: "Couldn’t open the browser" });
    expect(closedRecord("github.com", "failed")).toBe("Couldn’t finish on github.com");
    expect(closedRecord("", "failed")).toBe("Couldn’t finish in the browser");
  });
});

describe("a browser task's row", () => {
  const task = (change: Partial<BrowserTask>): BrowserTask => ({
    runId: "run-1",
    title: "Sign in",
    startedAt: AT,
    state: "running",
    visits: [],
    labels: [],
    asks: [],
    ...change,
  });

  it("marks a task that ended without finishing as failed, and no other", () => {
    const failed = browserTaskRows([task({ visits: [{ site: "github.com", at: AT + 1 }], ended: { outcome: "failed", at: AT + 5 } })], null);
    expect(failed.at(-1)?.browser?.failed).toBe(true);
    const done = browserTaskRows([task({ visits: [{ site: "github.com", at: AT + 1 }], ended: { outcome: "done", at: AT + 5 } })], null);
    expect(done.at(-1)?.browser?.failed).toBeUndefined();
  });
});
