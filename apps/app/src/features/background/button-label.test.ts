import { describe, expect, it } from "vitest";

import { buttonLabel, buttonName } from "./button-label";

describe("the background tasks button's name", () => {
  it("is Background tasks, never Helpers, with nothing going on", () => {
    expect(buttonName()).toBe("Background tasks");
    expect(buttonLabel({ working: 0, asking: 0, finished: 0 })).toBe("Background tasks");
  });

  it("says how many are running, that one needs you, or that all are done", () => {
    expect(buttonLabel({ working: 3, asking: 0, finished: 1 })).toBe("Background tasks, 3 running");
    expect(buttonLabel({ working: 2, asking: 1, finished: 0 })).toBe("Background tasks, one needs you");
    expect(buttonLabel({ working: 0, asking: 2, finished: 0 })).toBe("Background tasks, 2 need you");
    expect(buttonLabel({ working: 0, asking: 0, finished: 2 })).toBe("Background tasks, all done");
  });
});
