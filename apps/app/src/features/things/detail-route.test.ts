// Which page a Things link opens: a reminder's link always opens the sheet, so one cancelled on its own page closes instead of landing on the task page.
import { describe, expect, test } from "vitest";

import { detailPage } from "./detail-route";

const REMINDER = "m-abcdefghij";
const gone = { run: false, found: false, loading: false, listed: 4 };

describe("which page a link opens", () => {
  test("a reminder that is no longer listed (cancelled on its page, or fired) opens the sheet, not the task page's can't-find", () => {
    expect(detailPage(REMINDER, gone)).toBe("sheet");
  });

  test("a task the list does not hold opens the task page, as a run does", () => {
    expect(detailPage("t-unknown", gone)).toBe("task");
    expect(detailPage("run-1", { run: true, found: true, loading: false, listed: 4 })).toBe("task");
  });

  test("a to-do that is listed, or while the list is still being read, or when it cannot be read, keeps the sheet", () => {
    expect(detailPage("t-known", { run: false, found: true, loading: false, listed: 4 })).toBe("sheet");
    expect(detailPage("t-unknown", { run: false, found: false, loading: true, listed: 4 })).toBe("sheet");
    expect(detailPage("t-unknown", { run: false, found: false, loading: false, listed: 0 })).toBe("sheet");
  });
});
