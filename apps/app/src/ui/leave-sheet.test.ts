import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../test-support/file-path";
import { leaveSheet, ownWay } from "./leave-sheet";

const nav = (canGoBack: boolean) => ({ canGoBack: () => canGoBack, back: vi.fn(), replace: vi.fn() });

describe("how a sheet that is a route leaves", () => {
  it("goes back when there is a page under it", () => {
    const n = nav(true);
    expect(leaveSheet(n, "/chat")).toBe("back");
    expect(n.back).toHaveBeenCalledOnce();
    expect(n.replace).not.toHaveBeenCalled();
  });

  it("goes to its fallback when a link or a reload brought it up alone", () => {
    const n = nav(false);
    expect(leaveSheet(n, "/chat")).toBe("fallback");
    expect(n.replace).toHaveBeenCalledWith("/chat");
    expect(n.back).not.toHaveBeenCalled();
  });

  it("has nowhere to go with neither", () => {
    const n = nav(false);
    expect(leaveSheet(n)).toBe("stayed");
    expect(n.back).not.toHaveBeenCalled();
    expect(n.replace).not.toHaveBeenCalled();
  });
});

describe("the way back a sheet takes", () => {
  // Staging build 11: Answer in Chat took Chat's tab forward under a task's sheet; the sheet's close then went back on Chat's navigator, and the
  // sheet's route stayed up, faded to nothing, over the whole app, taking every touch.
  it("is its own screen's, not the router's, so its route goes even when another tab is in front", () => {
    const own = { canGoBack: vi.fn(() => true), goBack: vi.fn() };
    const replace = vi.fn();
    expect(leaveSheet(ownWay(own, replace), "/things")).toBe("back");
    expect(own.goBack).toHaveBeenCalledOnce();
    expect(replace).not.toHaveBeenCalled();
  });

  it("still goes to its fallback when its screen has nothing to go back to", () => {
    const own = { canGoBack: () => false, goBack: vi.fn() };
    const replace = vi.fn();
    expect(leaveSheet(ownWay(own, replace), "/things")).toBe("fallback");
    expect(replace).toHaveBeenCalledWith("/things");
    expect(own.goBack).not.toHaveBeenCalled();
  });

  it("is what every sheet's close goes by", () => {
    const hook = ts.sys.readFile(filePathOf(new URL("./useSheetClose.ts", import.meta.url))) ?? "";
    expect(hook).toContain("const navigation = useNavigation();");
    expect(hook).toContain("ownWay(navigation,");
    expect(hook).not.toContain("leaveSheet(router");
  });
});
