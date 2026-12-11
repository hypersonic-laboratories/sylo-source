import { describe, expect, it } from "vitest";

import { showsTabs, tabName } from "./tabs";

const tab = (id: string, title: string, host: string, current = false) => ({ id, title, host, current });

describe("the tab strip of a Chrome shown as pictures", () => {
  it("names a tab by its title, else by where it is, else as new", () => {
    expect(tabName(tab("t1", "  Sign in ", "login.example.com"))).toBe("Sign in");
    expect(tabName(tab("t1", "", "login.example.com"))).toBe("login.example.com");
    expect(tabName(tab("t1", "   ", ""))).toBe("New tab");
  });

  it("is drawn only for a window with more than one tab: with one there is nothing to choose", () => {
    expect(showsTabs(undefined)).toBe(false);
    expect(showsTabs([])).toBe(false);
    expect(showsTabs([tab("t1", "a", "a.example", true)])).toBe(false);
    expect(showsTabs([tab("t1", "a", "a.example", true), tab("t2", "b", "b.example")])).toBe(true);
  });
});
