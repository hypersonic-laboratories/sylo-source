/** The bar's words follow the language: a tab made for the build keeps its getters, so a label read after a language change is in the new language. */
import { afterEach, describe, expect, it } from "vitest";

import { i18n, setLocale } from "@/i18n";
import { ALL_TABS, buildTabs, withFields } from "./tab-table";

afterEach(() => setLocale("en"));

describe("the tab bar's labels", () => {
  it("are read when drawn, never frozen in the language they were made in", () => {
    const spec = {
      get label() {
        return i18n.locale;
      },
      shortcut: "",
    };
    const copy = withFields(spec, { shortcut: "2" });
    expect(copy.shortcut).toBe("2");
    setLocale("ko");
    expect(copy.label).toBe("ko");
  });

  it("are Korean and Spanish for a built tab, not the English it was made in", () => {
    const table = buildTabs(ALL_TABS, { tabs: Object.fromEntries(ALL_TABS.map((tab) => [tab.id, true])) as never, accessory: true });
    const english = table.byId.library.label;
    setLocale("ko");
    const korean = table.byId.library.label;
    setLocale("es");
    const spanish = table.byId.library.label;
    expect(english).toBe("Drive");
    expect(korean).not.toBe(english);
    expect(spanish).toBe("Drive");
    expect(table.byId.things.label).toBe("Tareas");
  });
});
