/** Remote hands the sidebar its own search to open from the Search field, drawn over the same frame as the app's one search. */

import { describe, expect, it } from "vitest";
import { readFileSync } from "@/ui/headlessChrome";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("Remote's search", () => {
  it("is provided in Remote's sidebar slot", () => {
    expect(read("./CodeApp.tsx")).toMatch(/search:\s*{\s*Screen:\s*CodeSearch/);
  });

  it("is the app's one search's frame over Remote's data, not a screen of its own", () => {
    const own = read("./CodeSearch.tsx");
    expect(own).toContain("SearchFrame");
    expect(own).not.toMatch(/useMessages|readSearch|useMepediaSource|useThingsSource/);
  });
});
