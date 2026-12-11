import ts from "typescript";
import { describe, expect, it } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { SIDEBAR_LATE_MS, sidebarDrawn } from "./sidebar-late.ts";

describe("the phone's sidebar under a shut drawer", () => {
  it("is not drawn with the app's first frame", () => {
    expect(sidebarDrawn(false, false, false)).toBe(false);
    expect(SIDEBAR_LATE_MS).toBeGreaterThanOrEqual(1000);
  });

  it("is drawn at once when the drawer opens or a drag begins, and stays", () => {
    expect(sidebarDrawn(false, true, false)).toBe(true);
    expect(sidebarDrawn(false, false, true)).toBe(true);
    expect(sidebarDrawn(true, false, false)).toBe(true);
  });

  it("is what the drawer mounts its sidebar by, with a drag's start asking for it", () => {
    const drawer = ts.sys.readFile(filePathOf(new URL("./SideDrawer.tsx", import.meta.url))) ?? "";
    expect(drawer).toContain("{late.drawn ? <SidebarHere width={width} /> : null}");
    expect(drawer).toContain("scheduleOnRN(drawNow)");
  });
});
