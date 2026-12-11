// The command line where phone calls are coming soon (the commands spec, "Calls coming soon"): no `call`, and a line naming it says calls are coming.
import { describe, expect, test } from "vitest";
import { abilityOffered, abilitySay, canSay, limitsSay, tellValuesOffered } from "../about.ts";
import { CALLS_SOON } from "../context.ts";
import { syloCommandLine } from "./catalog.ts";
import { session } from "./session.fixture.ts";

const names = (options: Parameters<typeof syloCommandLine>[0]): string[] => syloCommandLine(options).catalog.namespaces.map((namespace) => namespace.name);
const BASE = { testActions: false } as const;

describe("a command line with calls coming soon", () => {
  test("has no call, and every other namespace the full one has", () => {
    const full = names(BASE);
    expect(full).toContain("call");
    expect(names({ ...BASE, callsSoon: true })).toEqual(full.filter((name) => name !== "call"));
    expect(syloCommandLine({ ...BASE, callsSoon: true }).index()).not.toContain("call:");
  });

  test("leaves the full command line as it was without it", () => {
    expect(syloCommandLine({ ...BASE, callsSoon: false }).index()).toBe(syloCommandLine(BASE).index());
    expect(syloCommandLine(BASE).offered().soon).toBeUndefined();
  });

  test("answers a call, and its help page, with coming soon and dials nothing", async () => {
    const there = session({ commandLine: syloCommandLine({ ...BASE, callsSoon: true }) });
    const soon = `error unavailable: ${CALLS_SOON.message}\nhint: ${CALLS_SOON.hint}`;
    expect(await there.run('sylo call start --to "the dentist" --name "Example Dental" --topic "Book a cleaning"')).toBe(soon);
    expect(await there.run("sylo help call")).toBe(soon);
    expect(CALLS_SOON.message).toContain("coming soon");
  });

  test("keeps saying so on a line held or narrowed from it", async () => {
    const line = syloCommandLine({ ...BASE, callsSoon: true });
    expect(line.offered().soon).toEqual(new Set(["call"]));
    expect(line.narrowedTo(["about", "chat"]).offered().soon).toEqual(new Set(["call"]));
    const held = session({ commandLine: line.heldTo(["about"]) });
    expect(await held.run("sylo call start")).toMatch(/^error unavailable: Phone calls are coming soon/);
  });

  test("the guide says calls are coming, and never that it calls", () => {
    const offered = syloCommandLine({ ...BASE, callsSoon: true }).offered();
    expect(canSay(offered)).toContain("Phone calls are coming soon.");
    expect(canSay(offered)).not.toMatch(/call businesses/);
    expect(limitsSay(offered)).toContain("Phone calls are coming soon.");
    expect(limitsSay(offered)).not.toContain("My calls go to");
    expect(abilityOffered("calls", offered)).toBe(true);
    expect(tellValuesOffered(offered)).toContain("calls");
    expect(abilitySay("calls", offered)).toMatch(/^Phone calls are coming soon\. For now I can find the number/);
    expect(Array.from(abilitySay("calls", offered)).length).toBeLessThanOrEqual(260);
    const full = syloCommandLine(BASE).offered();
    expect(canSay(full)).not.toContain("coming soon");
    expect(abilitySay("calls", full)).toMatch(/^Yes, I phone businesses/);
  });
});
