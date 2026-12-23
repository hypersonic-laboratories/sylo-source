// What an update from the Hub says it asks for, in plain lines, and the capabilities Update allows.
import { describe, expect, it } from "vitest";

import { addLine, capabilitiesAfter } from "./update";

describe("the lines of an update's adds", () => {
  it("say each kind of add in plain words", () => {
    expect(addLine({ kind: "reach", what: "https://example.org" })).toBe("Reach example.org");
    expect(addLine({ kind: "key", what: "Page key", to: "https://example.org" })).toBe("Send your Page key key to example.org");
    expect(addLine({ kind: "keyin", what: "Page key", to: "body" })).toBe("Put your Page key key in the body of what it sends");
    expect(addLine({ kind: "keyin", what: "Page key", to: "json" })).toBe("Put your Page key key in the data it sends");
    expect(addLine({ kind: "run", what: "read", to: "every 6h" })).toBe("Run read every 6h");
    expect(addLine({ kind: "run", what: "read", to: "at 08:00, 20:30" })).toBe("Run read at 08:00, 20:30");
    expect(addLine({ kind: "run", what: "read", to: "at 08:00, 20:30 on Mon, Sun" })).toBe("Run read at 08:00, 20:30 on Mon, Sun");
    expect(addLine({ kind: "run", what: "read", to: "at 08:00 on Mon, Tue, Wed, Thu, Fri" })).toBe("Run read at 08:00 on weekdays");
    expect(addLine({ kind: "use", what: "web.search" })).toBe("Use: Search the web");
  });
});

describe("the capabilities Update allows", () => {
  it("are those held and those the update adds, none twice, and nothing the person did not have or the update does not name", () => {
    expect(
      capabilitiesAfter({ app: "x", version: 1, capabilities: ["net", "files"] }, [
        { kind: "use", what: "notify" },
        { kind: "use", what: "net" },
        { kind: "reach", what: "https://a.example" },
      ]),
    ).toEqual(["net", "files", "notify"]);
    expect(capabilitiesAfter(undefined, [{ kind: "reach", what: "https://a.example" }])).toEqual([]);
  });
});
