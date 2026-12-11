// Where leaving the live view goes: the task sheet it was opened from, and nowhere new from the chat or a link.
import { describe, expect, it, vi } from "vitest";

vi.mock("expo-router", () => ({ router: {} }));
vi.mock("../store", () => ({ useChat: () => undefined }));

const { browserHref, browserRunHref, taskToReturnTo } = await import("./session");

describe("a finished task's last page, opened by its run", () => {
  it("is addressed by the run alone, and returns to the sheet it was opened from, and no other", () => {
    expect(browserRunHref("run-1")).toBe("/browser?run=run-1");
    expect(browserRunHref("run-1", { back: "run-1" })).toBe("/browser?run=run-1&back=run-1");
    expect(taskToReturnTo({ run: "run-1", back: "run-1" })).toBe("run-1");
    expect(taskToReturnTo({ run: "run-1", back: "run-2" })).toBeUndefined();
    expect(taskToReturnTo({ back: "run-1" })).toBeUndefined();
  });
});

describe("the live view's address", () => {
  it("names the task whose sheet opened it, to Watch or to take control", () => {
    expect(browserHref("browser-task:r1", { control: true, back: "t 1" })).toBe("/browser?turn=browser-task%3Ar1&control=1&back=t%201");
    expect(browserHref("browser-task:r1", { back: "t1" })).toBe("/browser?turn=browser-task%3Ar1&back=t1");
    expect(browserHref("browser-task:r1", { control: true })).toBe("/browser?turn=browser-task%3Ar1&control=1");
    expect(browserHref("a")).toBe("/browser?turn=a");
  });
});

describe("where leaving the view returns to", () => {
  it("the task sheet, from Watch or from taking control", () => {
    expect(taskToReturnTo({ turn: "browser-task:t1", back: "t1" })).toBe("t1");
    expect(taskToReturnTo({ turn: "browser-task:t1", control: "1", back: "t1" })).toBe("t1");
  });

  it("nowhere else: from the chat or a link (no sheet), it leaves to the screen under it", () => {
    // a back that names another task than the view's own goes nowhere
    expect(taskToReturnTo({ turn: "browser-task:t1", back: "t2" })).toBeUndefined();
    expect(taskToReturnTo({ control: "1" })).toBeUndefined();
    expect(taskToReturnTo({ back: "" })).toBeUndefined();
    expect(taskToReturnTo({})).toBeUndefined();
  });
});
